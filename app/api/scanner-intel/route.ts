import { directory } from '@/lib/proof/identity-live';
import { currentKolCohort, exactDeployer, kolRecord, launchRows, walletId } from '@/lib/proof/scanner-intel';
import { combineTokenEvidence, createPublicEvidenceReader, exactOpeningEvidence, kolTokenEvidence, launchTokenEvidence } from '@/lib/proof/token-row-evidence';
import { getStore } from '@/lib/proof/runtime';
export const dynamic = 'force-dynamic';
const origin = 'https://pumpdata.fun';
const readPublicEvidence = createPublicEvidenceReader({
  readState: key => getStore().getState(key),
  writeState: (key, snapshot) => getStore().putState(key, snapshot),
});
async function read<T = Record<string, unknown>>(path: string) {
  const res = await fetch(origin + path, {redirect:'manual', headers:{accept:'application/json'}, signal:AbortSignal.timeout(5500)});
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw Error(String(res.status)); }
  return res.json() as Promise<T>;
}
const headers = {'Cache-Control':'private, no-store'};
async function walletRecords(addresses: string) {
  let records: Record<string, unknown> = {}, recordTime: string | null = null, recordsError = false;
  if (addresses) {
    const key = 'desk-kols:v1:' + addresses;
    let previous;
    try { previous = await getStore().getState(key); } catch {}
    const savedAt = typeof previous?.at === 'string' ? Date.parse(previous.at) : NaN;
    if (Number.isFinite(savedAt) && savedAt > 0 && savedAt <= Date.now() && previous?.records &&
      typeof previous.records === 'object' && !Array.isArray(previous.records)) {
      recordTime = previous.at; records = previous.records;
    }
    if (!recordTime || Date.now() - Date.parse(recordTime) > 3600000) {
      try {
        const data = await read('/free/wallets?addresses=' + encodeURIComponent(addresses));
        if (!data || typeof data !== 'object' || Array.isArray(data) ||
          !addresses.split(',').some(id => typeof data[id] === 'object' && data[id] && !Array.isArray(data[id]))) throw Error('Missing wallet records');
        records = data; recordTime = new Date().toISOString();
        try { await getStore().putState(key,{at:recordTime,records}); } catch {}
      } catch { recordsError = true; }
    }
  }
  return { records, recordTime, recordsError };
}

export async function GET(request: Request) {
  const mint = new URL(request.url).searchParams.get('mint');
  if (mint !== null) {
    if (!walletId(mint)) return Response.json({error:'Invalid Solana mint'}, {status:400,headers});
    const path = '/check/' + mint + '.json';
    try {
      // Deployer history and opening concentration share this single on-demand read.
      const data = await read(path), checkedAt = Math.floor(Date.now() / 1000);
      return Response.json({ row: exactDeployer(mint, data), ...exactOpeningEvidence(mint, { path, checkedAt, data }) }, { headers });
    } catch (e) {
      const status = e instanceof Error ? e.message : '', evidence = exactOpeningEvidence(mint, null);
      const failures = {
        '404': ['not-found', 'No indexed Pump.fun launch report was returned for this exact mint.'],
        '401': ['key-required', 'The provider’s check allowance is unavailable. Opening holdings remain unknown.'],
        '403': ['key-required', 'The provider did not permit this check. Opening holdings remain unknown.'],
        '402': ['payment-required', 'The provider requires paid access for this check. No payment was made.'],
        '429': ['rate-limited', 'The provider is rate limited. Try this opening check again later.'],
      } as const;
      const failure = failures[status as keyof typeof failures];
      if (failure) { evidence.openingCoverage.status = failure[0]; evidence.openingCoverage.detail = failure[1]; }
      return Response.json({ row: null, ...evidence, error: status === '404' ? undefined : 'Source unavailable' }, { headers });
    }
  }
  // One shared public launch page. The query end is kept separate from actual source watermarks.
  const launchTask = readPublicEvidence('desk-launch-evidence:v1', '/launches/since.json?limit=500&check=1')
    .then(snapshot => ({ snapshot, rows: launchRows(snapshot.data as Parameters<typeof launchRows>[0]) }));
  const [launch, leaderResult] = await Promise.allSettled([launchTask, directory()]);
  const labels = leaderResult.status === 'fulfilled' ? leaderResult.value : null;
  const seen = new Set<string>();
  const leaders = (labels?.leaders || []).filter(row => {
    if (!walletId(row.address) || seen.has(row.address)) return false;
    seen.add(row.address); return true;
  }).slice(0, 20);
  const cohortLabels = currentKolCohort(labels);
  const cohort = cohortLabels.map(row => row.address).sort(), addresses = cohort.join(',');
  const labelsAt = labels?.collectedAt ? Date.parse(labels.collectedAt) : NaN;
  const currentLabels = labels?.status === 'available' && Number.isFinite(labelsAt) && labelsAt > 0 &&
    labelsAt <= Date.now() + 30_000 && Date.now() - labelsAt <= 6 * 3600_000;
  // Widen current activity without multiplying requests or paid wallet-record lookups.
  // PumpData returns trades oldest first; use its documented 2,000-row limit and retain
  // partial coverage if it still truncates. No pagination can silently imply a complete hour.
  const tradesTask = addresses && currentLabels ? readPublicEvidence('desk-kol-evidence:v2:' + addresses,
    '/trades/since.json?wallets=' + encodeURIComponent(addresses) + '&since=' + (Math.floor(Date.now() / 1000) - 3600) + '&min_sol=0&limit=2000')
    .catch(() => null) : Promise.resolve(null);
  const [{ records, recordTime, recordsError }, trades] = await Promise.all([walletRecords(leaders.slice(0,12).map(row => row.address).sort().join(',')), tradesTask]);
  const now = Date.now() / 1000;
  const launches = launchTokenEvidence(launch.status === 'fulfilled' ? launch.value.snapshot : null, now);
  const tokenRows = combineTokenEvidence(launches, kolTokenEvidence(trades, cohort, labels?.collectedAt ?? null, now, cohortLabels));
  const launchError = ['unavailable', 'stale'].includes(launches.coverage.status);
  return Response.json({
    deployers: launch.status === 'fulfilled' && !launchError ? launch.value.rows.filter(row => tokenRows.tokenEvidence[row.mint]?.launch) : [],
    launchTime: launch.status === 'fulfilled' ? new Date(launch.value.snapshot.checkedAt * 1000).toISOString() : null,
    launchError, kolTime: labels?.collectedAt || null, kolError: !currentLabels,
    kols: leaders.map((leader, index) => kolRecord(leader, index + 1, records[leader.address])), recordTime, recordsError,
    ...tokenRows,
  }, {headers});
}
