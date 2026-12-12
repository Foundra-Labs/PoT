import { publicWalletSnapshot } from './wallet-profile-privacy.mjs';
import { getStore } from './runtime';
import { identityQuery, IDENTITY_SOURCE, parsePublicDirectory, rankedIdentityMatches } from './identity.mjs';
import { referenceWallets } from './identity-reference';
import { parsePumpProfile, pumpCanonicalSlug, pumpProfileSlug } from './pump-identities.mjs';

type Label = Omit<typeof referenceWallets[number], 'requiresConfirmation' | 'attributionNote'> & { requiresConfirmation?: boolean; attributionNote?: string };
type Snapshot = { records: Label[]; collectedAt: string };
type Directory = {
  leaders: {address:string;name:string;sourceUrl:string}[];
  records: Label[]; collectedAt: string | null; source: string; expires: number;
  status: 'available' | 'cached-source-unavailable' | 'reference-only';
};
const snapshotKey = 'identity-directory:v1';
const sixHours = 6 * 60 * 60_000;
export const kolDirectoryRefreshMs = 30 * 60 * 1000;
let memory: Directory | null = null;
const profiles = new Map<string, { record: Label | null; expires: number; status: string }>();

async function publicProfile(input: string) {
  const slug = pumpProfileSlug(input);
  if (!slug) return { record: null, status: 'unsupported' };
  const key = 'identity-pump:v1:' + identityQuery(input)!.type + ':' + slug;
  const cached = profiles.get(key);
  if (cached && cached.expires > Date.now()) return cached;
  try {
    const saved = await getStore().getState(key);
    if (saved?.expires > Date.now()) { profiles.set(key, saved); return saved; }
  } catch {}
  try {
    const signal = AbortSignal.timeout(5000);
    let url = 'https://pump.fun/profile/' + encodeURIComponent(slug);
    let record = null;
    for (let step = 0; step < 2; step++) {
      const response = await fetch(url, { headers: { accept: 'text/html' }, redirect: 'manual', signal });
      if (response.status === 404) break;
      if ([301, 302, 307, 308].includes(response.status)) {
        const next = new URL(response.headers.get('location') || '', url);
        if (next.origin !== 'https://pump.fun' || next.search || next.hash || next.username || next.password) throw new Error('Unexpected profile redirect');
        const part = /^\/profile\/([A-Za-z0-9_-]{2,40})$/.exec(next.pathname)?.[1];
        if (part?.toLowerCase() !== slug) throw new Error('Profile redirect changed username');
        url = next.href; continue;
      }
      if (!response.ok) throw new Error('Public profile unavailable');
      const html = await response.text();
      if (html.length > 3_000_000) throw new Error('Profile response too large');
      record = parsePumpProfile(html, input);
      if (record) break;
      const canonical = pumpCanonicalSlug(html, input);
      if (!canonical) break;
      url = 'https://pump.fun/profile/' + encodeURIComponent(canonical);
    }
    const result = { record, status: record ? 'available' : 'not-found', expires: Date.now() + (record ? sixHours : 5 * 60_000) };
    profiles.set(key, result);
    if (profiles.size > 100) profiles.delete(profiles.keys().next().value!);
    try { await getStore().putState(key, result); } catch {}
    return result;
  } catch {
    // A cancelled request must not leave an in-flight promise in shared memory.
    return { record: null, status: 'unavailable' };
  }
}

function withReferenceLabels(snapshot: Snapshot | null, status: Directory['status']): Directory {
  const labels = new Map<string, Label>(referenceWallets.map(row => [row.address, row]));
  for (const row of snapshot?.records ?? []) {
    if (row.socialUrl || !labels.has(row.address)) labels.set(row.address, row);
  }
  return {
    records: [...labels.values()], collectedAt: snapshot?.collectedAt ?? null,
    leaders: (snapshot?.records || []).slice(0,20).map(({address,name,sourceUrl})=>({address,name,sourceUrl})),
    source: IDENTITY_SOURCE, status, expires: Date.now() + 60_000,
  };
}

export async function directory() {
  if (memory && memory.expires > Date.now()) return memory;
  // Workers bind pending I/O to its originating request. Cache completed values only.
  let saved: Snapshot | null = null;
  try {
    const value = await getStore().getState(snapshotKey);
    if (value && Array.isArray(value.records) && value.records.length > 0) saved = value;
  } catch {}
  if (saved && Date.now() - Date.parse(saved.collectedAt) < kolDirectoryRefreshMs) {
    return memory = withReferenceLabels(saved, 'available');
  }
  try {
    const response = await fetch(IDENTITY_SOURCE, {
      headers: { accept: 'text/html' }, signal: AbortSignal.timeout(8000), redirect: 'manual',
    });
    if (!response.ok) throw new Error('The live directory is unavailable.');
    const html = await response.text();
    if (html.length > 3_000_000) throw new Error('Directory response too large.');
    const collectedAt = new Date().toISOString();
    const records = parsePublicDirectory(html, collectedAt);
    if (records.length < 10) throw new Error('The live directory response is incomplete.');
    const data = { records, collectedAt };
    try { await getStore().putState(snapshotKey, data); } catch {}
    return memory = withReferenceLabels(data, 'available');
  } catch {
    if (memory && memory.expires > Date.now()) return memory;
    return memory = withReferenceLabels(saved, saved ? 'cached-source-unavailable' : 'reference-only');
  }
}

export async function labelReport(report: any) {
  const labels = await directory();
  const addresses = new Set([report.address, ...(report.flows || []).map((flow: any) => flow.wallet),
    ...(report.associations || []).map((association: any) => association.wallet)]);
  const identities = Object.fromEntries(labels.records.filter(row => addresses.has(row.address)).map(row => [row.address, row]));
  return { ...publicWalletSnapshot(report), identities, identityCoverage: {
    status: labels.status, directoryWallets: labels.records.length, matched: Object.keys(identities).length,
    collectedAt: labels.collectedAt, source: labels.source, note: 'Wallet labels come from published listings.',
  }};
}

export async function lookupNames(input: string, options: { publicProfiles?: boolean } = {}) {
  const query = identityQuery(input);
  const labels = await directory();
  const matches: { row: Label; score: number }[] = query ? rankedIdentityMatches(labels.records, query) : [];
  let publicProfileStatus: string | undefined;
  if (options.publicProfiles && query && query.type !== 'address' && !matches.some(match => match.score === 0)) {
    const found = await publicProfile(input); publicProfileStatus = found.status;
    if (found.record && !matches.some(match => match.row.address === found.record.address)) matches.unshift({ row: found.record, score: 0 });
  }
  return {
    records: matches.slice(0, 12).map(match => match.row), exact: matches.filter(match => match.score === 0).map(match => match.row),
    total: labels.records.length, collectedAt: labels.collectedAt, status: labels.status, source: labels.source, publicProfileStatus,
  };
}
