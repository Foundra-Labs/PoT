import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';

const wallet = '7ufmve7ZSFCzuNcKRunYrGtyb2Ka1MXzkWwf7jZhVsmL';
const mint = 'CSocnzcRpgSCr1naKcNTieWZUxb6rABe45j844m7pump';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
export const state = { previous: null, writes: [], snapshots: {}, status: 'available', collectedAt: null, records: [] };
export async function directory() { return { status: state.status, collectedAt: state.collectedAt ?? new Date().toISOString(),
  records: state.records, leaders: [{ address: '${wallet}', name: 'Test', sourceUrl: 'https://kolscan.io/account/${wallet}' }] }; }
export function getStore() { return { async getState(key) { return key.startsWith('desk-kols:v1:') ? state.previous : state.snapshots[key]; },
  async putState(key, value) { state.writes.push({key,value}); if (key.startsWith('desk-kols:v1:')) state.previous = value; else state.snapshots[key] = value; } }; }
`);
const { state } = await import(fixtureUrl);
let revision = 0;
async function route() {
  state.snapshots = {}; state.status = 'available'; state.collectedAt = null; state.records = [];
  const resolver = registerHooks({ resolve(specifier, context, next) {
    if (['@/lib/proof/identity-live', '@/lib/proof/runtime'].includes(specifier)) return { url: fixtureUrl, shortCircuit: true };
    if (specifier === '@/lib/proof/scanner-intel') return next(new URL('../lib/proof/scanner-intel.ts', import.meta.url).href, context);
    if (specifier === '@/lib/proof/token-row-evidence') return next(new URL('../lib/proof/token-row-evidence.ts', import.meta.url).href, context);
    return next(specifier, context);
  } });
  try { return (await import('../app/api/scanner-intel/route.ts?test=' + revision++)).GET; }
  finally { resolver.deregister(); }
}
const request = () => new Request('https://example.test/api/scanner-intel');
function launches(withToken = false) {
  const now = Math.floor(Date.now() / 1000);
  return { columns: ['mint', 'created', 'creator', 'deployer_launches_before', 'source'],
    launches: withToken ? [[mint, now - 100, wallet, 2, 'live']] : [], count: withToken ? 1 : 0, more: false,
    since: now - 600, to: new Date(now * 1000).toISOString(), check_columns: ['graduated'], checks: withToken ? [[false]] : [] };
}
function trades(url, options = {}) {
  const parsed = new URL(url), now = Math.floor(Date.now() / 1000);
  return { wallets: parsed.searchParams.get('wallets').split(','), since: Number(parsed.searchParams.get('since')),
    as_of: new Date(now * 1000).toISOString(), min_sol: 0, kept_since: new Date((now - 10000) * 1000).toISOString(),
    more: false, count: 1, trades: [{ wallet, mint, ts: now - 10, slot: 123456, idx: 0, venue: 'pumpswap', side: 'buy', sol: 1 }], ...options };
}

test('invalid or future cached trading timestamps cannot keep stale records fresh indefinitely', async t => {
  const GET = await route();
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/launches/')) return Response.json(launches());
    if (String(url).includes('/trades/')) return Response.json(trades(url));
    reads++;
    return Response.json({ [wallet]: { pnl_sol: 2, coins: 3 } });
  });
  for (const at of ['invalid', new Date(Date.now() + 86400000).toISOString()]) {
    state.previous = { at, records: { [wallet]: { pnl_sol: 999 } } };
    const response = await GET(request());
    const body = await response.json();
    assert.equal(body.kols[0].flow, 2);
    assert.ok(Number.isFinite(Date.parse(body.recordTime)));
    assert.equal(body.recordsError, false);
  }
  assert.equal(reads, 2);
});

test('a failed trading-record refresh retains only valid prior evidence and its original date', async t => {
  const GET = await route();
  const at = new Date(Date.now() - 7200000).toISOString();
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/launches/') ? Response.json(launches()) : new Response(null, { status: 503 }));
  state.previous = { at, records: { [wallet]: { pnl_sol: 7 } } };
  const retained = await (await GET(request())).json();
  assert.equal(retained.kols[0].flow, 7);
  assert.equal(retained.recordTime, at);
  assert.equal(retained.recordsError, true);
  assert.equal(retained.kolActivity.coverage.status, 'unavailable');
  assert.equal(retained.kolActivity.coverage.sourceAsOf, null);
  assert.deepEqual(retained.kolActivity.items, [], 'failed current activity never inherits historical trading records');
  state.previous = { at: 'invalid', records: { [wallet]: { pnl_sol: 999 } } };
  const invalid = await (await GET(request())).json();
  assert.equal(invalid.kols[0].flow, null);
  assert.equal(invalid.recordTime, null);
  assert.equal(invalid.recordsError, true);
});

test('invalid Solana mint is rejected before requesting external evidence', async t => {
  const GET = await route();
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No external request expected'); });
  const response = await GET(new Request('https://example.test/api/scanner-intel?mint=' + 'A'.repeat(32)));
  assert.equal(response.status, 400);
});

test('one exact-mint request returns deployer and dated opening evidence from the same provider check', async t => {
  const GET = await route(), now = Math.floor(Date.now() / 1000), urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(String(url));
    return Response.json({ mint, checked_at: new Date((now - 60) * 1000).toISOString(), data_as_of: new Date((now - 3600) * 1000).toISOString(),
      launch: { mint, created: new Date((now - 86400) * 1000).toISOString(),
        deployer: { address: wallet, launches: 3, graduations: 1 }, bundle_at_creation: { buyers_first_10s: 4, supply_share: 0.16 } } });
  });
  const body = await (await GET(new Request('https://example.test/api/scanner-intel?mint=' + mint))).json();
  assert.deepEqual(urls, ['https://pumpdata.fun/check/' + mint + '.json']);
  assert.equal(body.row.wallet, wallet);
  assert.equal(body.opening.mint, mint);
  assert.equal(body.opening.buyersFirst10s, 4);
  assert.equal(body.opening.supplyShareAt10s, 0.16);
  assert.equal(body.opening.sourceAsOf, now - 3600, 'retrieval never makes historical data current');
  assert.equal(body.openingCoverage.status, 'available');
  assert.equal(body.openingCoverage.reportAt, now - 60);
});

test('single-token provider refusals expose truthful opening coverage without paying or retrying', async t => {
  const GET = await route(); let status = 404, calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response(null, { status }); });
  for (const [code, reason] of [[404, 'not-found'], [401, 'key-required'], [403, 'key-required'], [402, 'payment-required'], [429, 'rate-limited'], [503, 'unavailable']]) {
    status = code;
    const body = await (await GET(new Request('https://example.test/api/scanner-intel?mint=' + mint))).json();
    assert.equal(body.row, null);
    assert.equal(body.opening, null);
    assert.equal(body.openingCoverage.status, reason);
    assert.equal(body.openingCoverage.sourceAsOf, null);
  }
  assert.equal(calls, 6);
});

test('board joins one launch page and one cohort page, preserving original cached dates and existing fields', async t => {
  const GET = await route(); state.previous = null;
  state.collectedAt = new Date().toISOString();
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(String(url));
    if (String(url).includes('/launches/')) return Response.json(launches(true));
    if (String(url).includes('/trades/')) return Response.json(trades(url));
    return Response.json({ [wallet]: { pnl_sol: 2, coins: 3 } });
  });
  const firstResponse = await GET(request()), first = await firstResponse.json();
  const second = await (await GET(request())).json();
  assert.equal(firstResponse.headers.get('cache-control'), 'private, no-store');
  assert.equal(first.kols[0].flow, 2);
  assert.equal(first.deployers[0].mint, mint);
  assert.equal(first.tokenEvidence[mint].launchpad.basis, 'launch-record');
  assert.equal(first.tokenEvidence[mint].kols.count, 1);
  assert.equal(first.tokenEvidenceCoverage.kols.cohortSize, 1);
  assert.equal(first.tokenEvidenceCoverage.kols.status, 'available');
  assert.equal(first.tokenEvidenceCoverage.launches.status, 'partial');
  assert.equal(first.tokenEvidence[mint].launch.sourceAsOf, null, 'a query end is not a provider watermark');
  assert.equal(first.kolActivity.coverage.status, 'available');
  assert.equal(first.kolActivity.coverage.returned, 1);
  assert.equal(first.kolActivity.items[0].mint, mint);
  assert.equal(first.kolActivity.items[0].wallet, wallet);
  assert.equal(first.kolActivity.items[0].kolName, 'Test');
  assert.equal(first.kolActivity.items[0].slot, 123456);
  assert.equal(first.kolActivity.items[0].transactionIndex, 0);
  assert.equal(first.kolActivity.items[0].signature, null);
  assert.equal(first.kolActivity.items[0].transactionUrl, null);
  assert.equal(first.kolActivity.items[0].sourceAsOf, first.tokenEvidenceCoverage.kols.sourceAsOf);
  assert.equal(first.kolActivity.items[0].checkedAt, first.tokenEvidenceCoverage.kols.checkedAt);
  assert.deepEqual(first.kolActivity, second.kolActivity);
  assert.deepEqual(first.tokenEvidence, second.tokenEvidence);
  assert.equal(first.launchTime, second.launchTime);
  assert.equal(urls.filter(url => url.includes('/launches/')).length, 1);
  assert.equal(urls.filter(url => url.includes('/trades/')).length, 1);
  assert.equal(urls.filter(url => url.includes('/free/wallets')).length, 1);
  assert.ok(urls.some(url => url.includes('check=1')));
  assert.ok(urls.some(url => url.includes('/trades/') && new URL(url).searchParams.get('limit') === '2000'));
  assert.ok(urls.every(url => !url.includes('/check/') && !url.includes('/now')));
});

test('current activity widens to fifty published labels without expanding historical wallet lookups', async t => {
  const GET = await route(); state.previous = null; state.collectedAt = new Date().toISOString();
  state.records = Array.from({ length: 55 }, (_, index) => {
    const address = encode58(new Uint8Array(32).fill(40 + index));
    return { address, name: 'Current ' + index, source: 'Kolscan', sourceUrl: 'https://kolscan.io/account/' + address,
      directoryUrl: 'https://kolscan.io/leaderboard', collectedAt: state.collectedAt };
  });
  const urls = [];
  const observed = state.records[40];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(String(url));
    if (String(url).includes('/launches/')) return Response.json(launches());
    if (String(url).includes('/trades/')) return Response.json(trades(url, { trades: [{ wallet: observed.address, mint,
      ts: Math.floor(Date.now() / 1000) - 10, slot: 123456, idx: 0, venue: 'pumpswap', side: 'buy', sol: 1 }] }));
    return Response.json({ [wallet]: { pnl_sol: 2 } });
  });
  const body = await (await GET(request())).json();
  const tradeUrl = new URL(urls.find(url => url.includes('/trades/')));
  const walletUrl = new URL(urls.find(url => url.includes('/free/wallets')));
  assert.equal(tradeUrl.searchParams.get('wallets').split(',').length, 50);
  assert.equal(tradeUrl.searchParams.get('limit'), '2000');
  assert.equal(walletUrl.searchParams.get('addresses'), wallet);
  assert.equal(urls.filter(url => url.includes('/trades/')).length, 1, 'one bounded public trade request; no automatic pagination');
  assert.equal(body.kolActivity.coverage.cohortSize, 50);
  assert.equal(body.kolActivity.items[0].kolName, observed.name);
  assert.equal(body.tokenEvidence[mint].kols.count, 1);
  assert.equal(body.kols.length, 1, 'leaderboard display and lifetime lookups retain their existing bounded list');
});

test('stale cohort source data stays unknown even after a successful fresh fetch', async t => {
  const GET = await route(); state.previous = null;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/launches/')) return Response.json(launches());
    if (String(url).includes('/trades/')) return Response.json(trades(url, { as_of: new Date(Date.now() - 600_000).toISOString() }));
    return Response.json({ [wallet]: { pnl_sol: 2 } });
  });
  const body = await (await GET(request())).json();
  assert.equal(body.tokenEvidenceCoverage.kols.status, 'stale');
  assert.deepEqual(body.tokenEvidence, {});
  assert.equal(body.kolActivity.coverage.status, 'stale');
  assert.deepEqual(body.kolActivity.items, []);
});

test('an unavailable or future-dated label directory never starts a cohort scan', async t => {
  for (const invalid of [{ status: 'cached-source-unavailable' }, { collectedAt: new Date(Date.now() + 86400000).toISOString() }]) {
    const GET = await route(); Object.assign(state, invalid); state.previous = null;
    let cohortCalls = 0;
    t.mock.method(globalThis, 'fetch', async url => {
      if (String(url).includes('/trades/')) { cohortCalls++; throw Error('Unexpected cohort request'); }
      if (String(url).includes('/launches/')) return Response.json(launches());
      return Response.json({ [wallet]: { pnl_sol: 2 } });
    });
    const body = await (await GET(request())).json();
    assert.equal(body.kolError, true);
    assert.equal(body.tokenEvidenceCoverage.kols.status, 'unavailable');
    assert.equal(body.kolActivity.coverage.status, 'unavailable');
    assert.deepEqual(body.kolActivity.items, []);
    assert.equal(cohortCalls, 0);
  }
});
