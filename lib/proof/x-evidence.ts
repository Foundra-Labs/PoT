import { matchingTrade } from './buyer-evidence.mjs';
import { guardModelClaims } from './cited-claim.mjs';
import type { TokenPostSearch } from './x-search';

export const CASHTAG_COLLISION = 'cashtag collision — may refer to a different token';
export const X_EVIDENCE_FORMAT = 'proof-of-touch-x-evidence/1';
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,88}$/;
const STATUS_URL = /^https:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{13,20})$/;

export type XMatchType = 'exact-mint' | 'cashtag-only' | 'both';
export type ObservedChainEvent = {
  signature: string;
  wallet?: string | null;
  side?: string | null;
  mint?: string | null;
  status?: string | null;
};
export type XEvidenceLink =
  | { state: 'unverified'; text: 'unverified'; detail: 'no on-chain link'; signature: null }
  | { state: 'linked'; text: string; signature: string; basis: 'post-text' | 'observed-event' | 'matched-trade'; evidence: 'observed' | 'unknown' };
export type XCollision = {
  flag: typeof CASHTAG_COLLISION;
  reason: 'shared-ticker' | 'untied' | 'check-unavailable';
  otherMints: string[];
} | null;
export type XEvidenceRow = {
  id: string;
  url: string;
  handle: string | null;
  createdAt: string;
  matchType: XMatchType;
  establishes: { status: 'observed' | 'inferred' | 'unknown'; text: string };
  link: XEvidenceLink;
  collision: XCollision;
};
export type XEvidenceCoverage = {
  xStatus: TokenPostSearch['status'];
  tickerStatus: TokenPostSearch['status'] | null;
  retrieved: number;
  exactMint: number;
  both: number;
  cashtagOnly: number;
  window: { from: string | null; to: string | null };
  tickerWindow: { from: string | null; to: string | null };
  truncated: boolean;
  partial: boolean;
  exactCoverage: string;
  tickerCoverage: string;
  providerError: string | null;
  tickerError: string | null;
  rateLimited: boolean;
  tickerRateLimited: boolean;
  stale: boolean;
  tickerStale: boolean;
  cashtag: string | null;
  collisionCheck: 'skipped' | 'unavailable' | 'none' | 'shared';
  otherMints: string[];
  statement: string;
};
export type XEvidenceTable = {
  rows: XEvidenceRow[];
  exactRows: XEvidenceRow[];
  cashtagRows: XEvidenceRow[];
  coverage: XEvidenceCoverage;
};
export type GrokEvidenceSummary =
  | { status: 'unconfigured' }
  | { status: 'skipped'; reason: string }
  | { status: 'unavailable'; error: string }
  | { status: 'available'; summary: string; citations: string[]; model: string; at: string };

type EvidencePost = {
  id: string;
  url?: string;
  createdAt: string;
  handle?: string | null;
  excerpt?: string | null;
  match?: string;
  cashtagMatch?: boolean;
  tradeClaim?: { signature: string; wallet: string; side: string } | null;
  references?: { signatures: string[]; wallets: string[] };
};

const unverified = (): XEvidenceLink => ({ state: 'unverified', text: 'unverified', detail: 'no on-chain link', signature: null });

export function utcStamp(value: string | null | undefined) {
  if (!value) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString().replace(/\.\d{3}Z$/, ' UTC').replace('T', ' ');
}

export function classifyMatch(post: { match?: string | null; cashtagMatch?: boolean | null }): XMatchType | null {
  if (post.match === 'address') return post.cashtagMatch ? 'both' : 'exact-mint';
  if (post.match === 'cashtag') return 'cashtag-only';
  return null;
}

function signaturesIn(text: string) {
  const found: string[] = [];
  for (const match of text.matchAll(/(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{80,88})(?![1-9A-HJ-NP-Za-km-z])/g)) found.push(match[1]);
  return [...new Set(found)];
}

function walletsIn(text: string, mint: string) {
  const found: string[] = [];
  for (const match of text.matchAll(/(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/g)) {
    if (match[1] !== mint) found.push(match[1]);
  }
  return [...new Set(found)];
}

function postUrl(post: EvidencePost) {
  if (post.url && STATUS_URL.test(post.url)) return post.url;
  return /^\d{13,20}$/.test(post.id) ? 'https://x.com/i/web/status/' + post.id : null;
}

function collisionFor(matchType: XMatchType, cashtag: string | null, collisions: string[] | null | undefined): XCollision {
  if (matchType !== 'cashtag-only' || !cashtag) return null;
  if (collisions == null) return { flag: CASHTAG_COLLISION, reason: 'check-unavailable', otherMints: [] };
  if (collisions.length) return { flag: CASHTAG_COLLISION, reason: 'shared-ticker', otherMints: collisions.slice(0, 8) };
  return { flag: CASHTAG_COLLISION, reason: 'untied', otherMints: [] };
}

function linkFor(post: EvidencePost, mint: string, matchType: XMatchType, observed: ObservedChainEvent[]): XEvidenceLink {
  const sample = observed.filter(event => event.status === 'observed' && event.mint === mint && SIGNATURE.test(event.signature));
  const claim = post.tradeClaim;
  const references = post.references;
  const sigs = [...new Set([
    ...signaturesIn(post.excerpt || ''),
    ...(references?.signatures ?? []).filter(signature => SIGNATURE.test(signature)),
    ...(claim && SIGNATURE.test(claim.signature) ? [claim.signature] : []),
  ])];
  const confirmed = sigs.filter(signature => sample.some(event => event.signature === signature));
  if (confirmed.length === 1) {
    const signature = confirmed[0];
    if (claim?.signature === signature && matchingTrade(sample, mint, claim)) {
      return { state: 'linked', signature, basis: 'matched-trade', evidence: 'observed',
        text: 'Observed finalized event matches the mint, wallet, and direction named in the post.' };
    }
    return { state: 'linked', signature, basis: 'observed-event', evidence: 'observed',
      text: 'Observed: this signature is in the post and in the finalized sample for this mint.' };
  }
  if (confirmed.length > 1 || sigs.length > 1) return unverified();
  if (sigs.length === 1) {
    return { state: 'linked', signature: sigs[0], basis: 'post-text', evidence: 'unknown',
      text: 'The post contains this signature. An on-chain match for this mint was not verified in the sample.' };
  }
  if (matchType === 'cashtag-only') return unverified();
  const named = [...new Set([
    ...walletsIn(post.excerpt || '', mint),
    ...(references?.wallets ?? []).filter(wallet => wallet !== mint),
    ...(claim?.wallet && claim.wallet !== mint ? [claim.wallet] : []),
  ])];
  if (named.length !== 1) return unverified();
  const trades = [...new Map(sample.filter(event => event.wallet === named[0] && (event.side === 'buy' || event.side === 'sell')).map(event => [event.signature, event])).values()];
  if (trades.length !== 1) return unverified();
  return { state: 'linked', signature: trades[0].signature, basis: 'observed-event', evidence: 'observed',
    text: 'Observed: the post names a wallet with one finalized trade of this mint in the sample. The signature comes from that event, not from the post.' };
}

function establishes(matchType: XMatchType, link: XEvidenceLink): XEvidenceRow['establishes'] {
  if (link.state === 'linked' && link.basis === 'matched-trade') {
    return { status: 'observed', text: 'Observed: the post names one wallet, one direction, and one signature, and a finalized event in this sample matches that mint, wallet, and direction. This does not establish intent or control.' };
  }
  if (matchType === 'cashtag-only') {
    if (link.state === 'linked' && link.evidence === 'observed') {
      return { status: 'observed', text: 'Observed: the post contains a signature that is also in the finalized sample for this mint. The cashtag does not identify the token by itself, and the post may still refer to a different token.' };
    }
    return { status: 'unknown', text: 'Unknown: the post contains the cashtag and does not contain this mint. It does not establish that the post refers to this token.' };
  }
  const identified = matchType === 'both'
    ? 'Observed: the post text contains this mint address and the cashtag. The mint reference identifies the token. The cashtag does not.'
    : 'Observed: the post text contains this mint address. That is a public reference to this mint.';
  const chain = link.state === 'linked' && link.basis === 'observed-event'
    ? ' A finalized event in this sample matches a signature or named wallet in the post.'
    : link.state === 'linked'
      ? ' The post also contains a transaction signature whose mint was not verified in this sample.'
      : '';
  return { status: 'observed', text: identified + chain + ' It does not establish who controls an account or why the post was written.' };
}

function clause(label: string, from: string | undefined, to: string | undefined, coverage: string | undefined, capped: boolean | undefined, stale: boolean | undefined, error: string | null | undefined, rateLimited: boolean | undefined) {
  const start = utcStamp(from), end = utcStamp(to);
  const window = start && end ? `${start} to ${end}` : 'window unknown';
  const state = coverage === 'complete' ? 'complete' : coverage === 'limited' ? 'partial' : coverage === 'unavailable' ? 'unavailable' : coverage === 'skipped' ? 'skipped' : 'unknown';
  const notes = [capped ? 'truncated' : '', stale ? 'last saved search' : '', rateLimited ? 'rate limited' : '', !rateLimited && error ? error : ''].filter(Boolean);
  return `${label}: ${window}; coverage ${state}${notes.length ? '; ' + notes.join('; ') : ''}.`;
}

export function buildXEvidence({ mint, search, cashtag, collisions, observed = [] }: {
  mint: string;
  search: TokenPostSearch;
  cashtag: string | null;
  collisions?: string[] | null;
  observed?: ObservedChainEvent[];
}): XEvidenceTable {
  const rows: XEvidenceRow[] = [];
  for (const post of search.posts) {
    const matchType = classifyMatch(post);
    const url = postUrl(post);
    if (!matchType || !url || !Number.isFinite(Date.parse(post.createdAt))) continue;
    const link = linkFor(post, mint, matchType, observed);
    rows.push({
      id: post.id, url, handle: /^[A-Za-z0-9_]{1,15}$/.test(post.handle ?? '') ? post.handle! : null, createdAt: new Date(post.createdAt).toISOString(), matchType, link,
      collision: collisionFor(matchType, cashtag, collisions),
      establishes: establishes(matchType, link),
    });
  }
  rows.sort((a, b) => Number(a.matchType === 'cashtag-only') - Number(b.matchType === 'cashtag-only') || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const otherMints = (collisions ?? []).filter(address => address !== mint).slice(0, 8);
  const collisionCheck = !cashtag ? 'skipped' : collisions == null ? 'unavailable' : otherMints.length ? 'shared' : 'none';
  const truncated = Boolean(search.capped || search.tickerCapped);
  const partial = search.status === 'partial' || search.tickerStatus === 'partial' || search.exactCoverage === 'limited' || search.tickerCoverage === 'limited';
  const parts: string[] = [];
  if (search.status === 'unconfigured') parts.push('X API is not connected. No posts were retrieved.');
  else parts.push(clause('Exact-mint search', search.from, search.to, search.exactCoverage ?? 'unavailable', search.capped, search.stale, search.providerError, search.rateLimited));
  if (search.status === 'unconfigured') parts.push('Cashtag search was not run.');
  else if (!cashtag) parts.push('Cashtag search was skipped because no ticker symbol is available for this mint.');
  else if (search.tickerCoverage === 'skipped' && !search.tickerStatus) parts.push('Cashtag search was not run.');
  else parts.push(clause('Cashtag search', search.tickerFrom, search.tickerTo, search.tickerCoverage, search.tickerCapped, search.tickerStale, search.tickerError, search.tickerRateLimited));
  parts.push(`Posts retrieved: ${rows.length}. Each query requests at most 10 recent posts and excludes reposts.`);
  if (truncated) parts.push('Results were truncated: the provider indicated more posts exist beyond this page.');
  if (partial) parts.push('Results are partial.');
  if (search.rateLimited || search.tickerRateLimited) parts.push('Provider rate limit: X API rate limit or daily search allowance reached.');
  for (const error of [...new Set([search.rateLimited ? null : search.providerError, search.tickerRateLimited ? null : search.tickerError].filter((value): value is string => Boolean(value)))]) {
    parts.push('Provider error: ' + error);
  }
  if (collisionCheck === 'unavailable') parts.push('Other mints sharing this ticker could not be checked.');
  else if (collisionCheck === 'shared') parts.push(`Market search returned ${otherMints.length} other Solana mint${otherMints.length === 1 ? '' : 's'} with this ticker.`);
  else if (collisionCheck === 'none') parts.push('Market search returned no other Solana mint with this exact ticker. That does not prove the ticker is unique.');
  parts.push('This is a bounded recent-search sample, not a complete history of posts.');
  const coverage: XEvidenceCoverage = {
    xStatus: search.status, tickerStatus: search.tickerStatus ?? null, retrieved: rows.length,
    exactMint: rows.filter(row => row.matchType === 'exact-mint').length,
    both: rows.filter(row => row.matchType === 'both').length,
    cashtagOnly: rows.filter(row => row.matchType === 'cashtag-only').length,
    window: { from: search.from ?? null, to: search.to ?? null },
    tickerWindow: { from: search.tickerFrom ?? null, to: search.tickerTo ?? null },
    truncated, partial, exactCoverage: search.exactCoverage ?? 'unavailable', tickerCoverage: search.tickerCoverage ?? 'unavailable',
    providerError: search.providerError ?? null, tickerError: search.tickerError ?? null,
    rateLimited: Boolean(search.rateLimited), tickerRateLimited: Boolean(search.tickerRateLimited),
    stale: Boolean(search.stale), tickerStale: Boolean(search.tickerStale), cashtag, collisionCheck, otherMints,
    statement: parts.join(' '),
  };
  return { rows, exactRows: rows.filter(row => row.matchType !== 'cashtag-only'), cashtagRows: rows.filter(row => row.matchType === 'cashtag-only'), coverage };
}

export function observedMintEvents(report: { address?: string; events?: unknown }): ObservedChainEvent[] {
  if (!Array.isArray(report?.events)) return [];
  return report.events.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const event = value as Record<string, unknown>;
    if (event.status !== 'observed' || event.mint !== report.address || typeof event.signature !== 'string' || !SIGNATURE.test(event.signature)) return [];
    return [{ signature: event.signature, wallet: typeof event.wallet === 'string' ? event.wallet : null, side: typeof event.side === 'string' ? event.side : null, mint: report.address, status: 'observed' as const }];
  }).slice(0, 80);
}

const trimUrl = (value: string) => value.replace(/[.,;:]+$/, '');
const statusId = (value: string) => STATUS_URL.exec(trimUrl(value))?.[1] ?? null;

export function guardTableSummary(summary: string, rows: XEvidenceRow[]) {
  const citationTimes: Record<string, string> = {};
  for (const row of rows) {
    citationTimes[row.url] = row.createdAt;
    if (row.link.signature) citationTimes[row.link.signature] = row.createdAt;
  }
  return guardModelClaims(summary, {
    allowedPosts: rows.map(row => row.url),
    allowedSignatures: rows.flatMap(row => row.link.signature ? [row.link.signature] : []),
    citationTimes,
  });
}

export function acceptEvidenceSummary(summary: unknown, citations: unknown, rows: XEvidenceRow[]): { ok: true; summary: string; citations: string[] } | { ok: false; reason: string } {
  if (typeof summary !== 'string' || !summary.trim() || summary.trim().length > 1200) return { ok: false, reason: 'Summary was empty or too long.' };
  const text = summary.trim();
  const allowedSigs = new Set(rows.flatMap(row => row.link.signature ? [row.link.signature] : []));
  const cited = new Set<string>();
  const mention = (value: string) => {
    const id = statusId(value);
    const row = id ? rows.find(item => item.id === id) : undefined;
    if (!row) return false;
    cited.add(row.url);
    return true;
  };
  for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    const url = trimUrl(match[0]);
    if (mention(url)) continue;
    const signature = /https:\/\/solscan\.io\/tx\/([1-9A-HJ-NP-Za-km-z]{80,88})/.exec(url)?.[1];
    if (signature && allowedSigs.has(signature)) continue;
    return { ok: false, reason: 'Summary cited a source outside this table.' };
  }
  for (const match of text.matchAll(/(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{80,88})(?![1-9A-HJ-NP-Za-km-z])/g)) {
    if (!allowedSigs.has(match[1])) return { ok: false, reason: 'Summary cited a transaction that is not linked in this table.' };
  }
  const listed = citations === undefined ? [] : citations;
  if (!Array.isArray(listed) || listed.some(value => typeof value !== 'string' || !mention(value))) return { ok: false, reason: 'Citation list included a post outside this table.' };
  if (rows.length && cited.size === 0) return { ok: false, reason: 'Summary did not cite a post from this table.' };
  const guarded = guardTableSummary(text, rows);
  if (!guarded.text) return { ok: false, reason: 'Summary had no citable claim.' };
  return { ok: true, summary: guarded.text, citations: [...cited] };
}

export function xEvidenceReceipt(table: XEvidenceTable, summary: GrokEvidenceSummary | null) {
  const clean = summary?.status === 'available'
    ? { ...summary, summary: guardTableSummary(summary.summary, table.rows).text }
    : summary;
  return {
    format: X_EVIDENCE_FORMAT,
    note: 'Public posts and finalized sample events only. A linked signature is included when the post contains that signature or the signature is one finalized event already observed for this mint. Otherwise the row is unverified and has no on-chain link. Cashtag collisions are not identity claims. Model text omits trading and social sentences that do not cite a post or transaction in this table.',
    table, summary: clean,
  };
}
