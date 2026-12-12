import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRunnerRecord, appendRunnerObservation, restoreRunnerRecords, runnerSummary,
  refreshRunnerRecords, MAX_RUNNERS, MAX_RUNNER_OBSERVATIONS, RUNNER_STALE_SECONDS,
} from '../lib/proof/runner-watch.ts';

const NOW = 2_000_000_000;
const mint = 'A'.repeat(32), pool = 'B'.repeat(32);
const market = (overrides = {}) => ({ marketCap: 100000, fdv: 120000, liquidity: 30000,
  volume: 12000, priceChange: 4, buys: 30, sells: 20, ...overrides });
const bond = (overrides = {}) => ({ mint, pool, name: 'Watched token', symbol: 'WATCH',
  migratedAt: NOW - 7200, market: market(), ...overrides });
const watch = (overrides = {}) => createRunnerRecord(bond(overrides), NOW, NOW);
const quote = (at, overrides = {}) => ({ observedAt: at, source: 'DEX Screener', market: market(overrides) });
const pair = (overrides = {}) => ({ chainId: 'solana', pairAddress: pool,
  baseToken: { address: mint, name: 'Watched token', symbol: 'WATCH' },
  marketCap: 150000, fdv: 170000, liquidity: { usd: 32000 }, volume: { m5: 18000 },
  priceChange: { m5: 12 }, txns: { m5: { buys: 40, sells: 20 } }, ...overrides });
const response = (pairs) => new Response(JSON.stringify({ pairs }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const controller = () => new AbortController();

test('cached discovery does not manufacture a fresh baseline', () => {
  const pending = createRunnerRecord(bond(), NOW);
  assert.equal(pending.initial, undefined);
  assert.equal(pending.observations.length, 0);
  assert.equal(runnerSummary(pending, NOW).fresh, false);
  const stale = createRunnerRecord(bond(), NOW, NOW - RUNNER_STALE_SECONDS - 1);
  assert.equal(stale.initial, undefined);
  assert.equal(createRunnerRecord(bond({ pool: mint }), NOW), null);
  assert.equal(createRunnerRecord(bond({ pool: 'https://example.com/pool' }), NOW), null);
});

test('FDV cannot become a market-cap milestone or implied return', () => {
  const record = watch({ market: market({ marketCap: null, fdv: 2000000 }) });
  const first = record.initial;
  assert.deepEqual(record.milestones, {});
  assert.equal(record.high, undefined);
  assert.equal(record.capBaseline, undefined);
  assert.equal(runnerSummary(record, NOW).targetMultiple, null);
  const later = appendRunnerObservation(record, quote(NOW + 30, { marketCap: 300000 }), NOW + 30);
  assert.equal(later.initial, first);
  assert.equal(later.milestones[250000], NOW + 30);
  assert.equal(later.milestones[1000000], undefined);
  assert.equal(later.capBaseline.observedAt, NOW + 30);
  assert.equal(runnerSummary(later, NOW + 30).capChangePct, 0);
});

test('the first known market-cap quote remains separate from an incomplete initial snapshot after trimming and restore', () => {
  let record = watch({ marketSource: 'GeckoTerminal', market: market({ marketCap: null }) });
  const initial = record.initial;
  record = appendRunnerObservation(record, quote(NOW + 30, { marketCap: 200000, liquidity: 40000, volume: 20000 }), NOW + 30);
  const capBaseline = record.capBaseline;
  assert.equal(capBaseline.observedAt, NOW + 30);
  assert.equal(capBaseline.source, 'DEX Screener');
  const legacy = { ...record, capBaseline: undefined };
  const [migrated] = restoreRunnerRecords([legacy], NOW + 30);
  assert.deepEqual(migrated.capBaseline, capBaseline);
  for (let i = 1; i <= MAX_RUNNER_OBSERVATIONS + 2; i++) {
    const at = NOW + 30 + i * 30;
    record = appendRunnerObservation(record, quote(at, { marketCap: 400000, liquidity: 60000, volume: 24000 }), at);
  }
  assert.equal(record.initial, initial);
  assert.equal(record.initial.market.marketCap, null);
  assert.equal(record.capBaseline, capBaseline);
  assert.ok(record.observations[0].observedAt > capBaseline.observedAt);
  assert.notEqual(record.high.observedAt, capBaseline.observedAt);
  const [restored] = restoreRunnerRecords(JSON.stringify([record]), NOW + 10000);
  const summary = runnerSummary(restored, NOW + 10000);
  assert.deepEqual(restored.initial, initial);
  assert.deepEqual(summary.capBaseline, capBaseline);
  assert.equal(summary.capChangePct, 100);
  assert.equal(summary.liquidityChangePct, 100);
  assert.equal(summary.volumeChangePct, 100);
});

test('a stored first market-cap quote cannot contradict history or skip an earlier known cap quote', () => {
  let record = watch({ market: market({ marketCap: null }) });
  record = appendRunnerObservation(record, quote(NOW + 30, { marketCap: 200000 }), NOW + 30);
  record = appendRunnerObservation(record, quote(NOW + 60, { marketCap: 400000 }), NOW + 60);
  const contradictions = [
    quote(NOW, { marketCap: 100000 }),
    quote(NOW + 30, { marketCap: 300000 }),
    record.observations.at(-1),
    quote(NOW + 31, { marketCap: 200000 }),
    quote(NOW + 30, { marketCap: null }),
    quote(NOW + 61, { marketCap: 200000 }),
  ];
  for (const capBaseline of contradictions) {
    assert.throws(() => restoreRunnerRecords([{ ...record, capBaseline }], NOW + 60), /market-cap observation/);
  }
});

test('appending to a legacy in-memory watch recovers its earliest known cap quote before restore', () => {
  for (const initialCap of [null, 0, 100000]) {
    const initial = watch({ market: market({ marketCap: initialCap }) });
    const known = appendRunnerObservation(initial, quote(NOW + 30, { marketCap: 200000 }), NOW + 30);
    const expectedBaseline = known.capBaseline;
    const legacy = { ...known, capBaseline: undefined };
    const next = appendRunnerObservation(legacy, quote(NOW + 60, { marketCap: 400000 }), NOW + 60);
    assert.equal(next.capBaseline, expectedBaseline);
    assert.equal(next.initial, initial.initial);
    const [restored] = restoreRunnerRecords(JSON.stringify([next]), NOW + 60);
    assert.deepEqual(restored.capBaseline, expectedBaseline);
  }
});

test('duplicate, out-of-order, future and stale quotes cannot change established evidence', () => {
  const record = appendRunnerObservation(watch(), quote(NOW + 30, { marketCap: 300000 }), NOW + 30);
  const attempts = [
    [NOW + 30, NOW + 30], [NOW + 29, NOW + 30], [NOW + 31, NOW + 30], [NOW + 31, NOW + 212],
  ];
  for (const [at, clock] of attempts) {
    const unchanged = appendRunnerObservation(record, quote(at, { marketCap: 2000000 }), clock);
    assert.equal(unchanged, record);
    assert.equal(unchanged.high.market.marketCap, 300000);
    assert.equal(unchanged.milestones[1000000], undefined);
  }
});

test('recorded highs, milestones and gaps survive bounded-history trimming and restoration', () => {
  let record = appendRunnerObservation(watch(), quote(NOW + 600, { marketCap: 1200000 }), NOW + 600);
  for (let i = 1; i <= MAX_RUNNER_OBSERVATIONS + 20; i++) {
    const at = NOW + 600 + i * 30;
    record = appendRunnerObservation(record, quote(at, { marketCap: 200000 + i }), at);
  }
  assert.equal(record.observations.length, MAX_RUNNER_OBSERVATIONS);
  assert.equal(record.initial.observedAt, NOW);
  assert.equal(record.high.market.marketCap, 1200000);
  assert.equal(record.high.observedAt, NOW + 600);
  assert.equal(record.milestones[1000000], NOW + 600);
  const [restored] = restoreRunnerRecords(JSON.stringify([record]), NOW + 10000);
  assert.equal(restored.high.market.marketCap, 1200000);
  assert.equal(restored.milestones[1000000], NOW + 600);
  assert.equal(runnerSummary(restored, NOW + 10000).hasGap, true);
  assert.equal(runnerSummary(restored, NOW + 10000).gapSeconds, 600);
});

test('missing fields remain unknown while reported zero remains zero', () => {
  const original = watch();
  const missing = appendRunnerObservation(original, quote(NOW + 30,
    { marketCap: null, liquidity: null, volume: null, buys: null, sells: null }), NOW + 30);
  const unknown = runnerSummary(missing, NOW + 30);
  assert.equal(unknown.capChangePct, null);
  assert.equal(unknown.liquidityChangePct, null);
  assert.equal(unknown.buySharePct, null);
  const zero = appendRunnerObservation(missing, quote(NOW + 60,
    { marketCap: 0, liquidity: 0, volume: 0, buys: 0, sells: 0 }), NOW + 60);
  const summary = runnerSummary(zero, NOW + 60);
  assert.equal(summary.latest.market.marketCap, 0);
  assert.equal(summary.capChangePct, -100);
  assert.equal(summary.liquidityChangePct, -100);
  assert.equal(summary.targetMultiple, null);
  assert.equal(summary.buySharePct, null);
  const zeroBaseline = appendRunnerObservation(watch({ market: market({ marketCap: 0 }) }), quote(NOW + 30), NOW + 30);
  const [restored] = restoreRunnerRecords([zeroBaseline], NOW + 30);
  assert.equal(restored.capBaseline.market.marketCap, 0);
  assert.equal(runnerSummary(restored, NOW + 30).capChangePct, null);
});

test('review conditions need fresh known data and do not pretend to execute trades', () => {
  const record = { ...watch(), reviewBelowMarketCap: 150000, reviewBelowLiquidity: 35000, thesis: 'Monitor activity' };
  assert.equal(runnerSummary(record, NOW).reviewConditions.length, 2);
  assert.equal(runnerSummary(record, NOW + 181).reviewConditions.length, 0);
  assert.equal(runnerSummary({ ...record, refreshError: 'Refresh failed' }, NOW).reviewConditions.length, 0);
  const noCap = appendRunnerObservation(record, quote(NOW + 30, { marketCap: null, liquidity: null }), NOW + 30);
  assert.equal(runnerSummary(noCap, NOW + 30).reviewConditions.length, 0);
  assert.equal('trade' in runnerSummary(record, NOW), false);
});

test('malformed imports are rejected without coercing identity or discarding valid state', () => {
  const valid = watch();
  for (const input of ['{', {}, { records: [valid] }, [null], [{ ...valid, id: 'wrong' }],
    [{ ...valid, addedAt: NOW + 1 }], [{ ...valid, reviewBelowLiquidity: -1 }],
    [{ ...valid, observations: [quote(NOW + 1)] }], [{ ...valid, initial: undefined }], [valid, valid]]) {
    assert.throws(() => restoreRunnerRecords(input, NOW));
  }
  assert.throws(() => restoreRunnerRecords(Array(MAX_RUNNERS + 1).fill(valid), NOW), /at most/);
  const [restored] = restoreRunnerRecords([ { ...valid, extraUnsafeField: 'discard me' } ], NOW);
  assert.equal(restored.id, valid.id);
  assert.equal('extraUnsafeField' in restored, false);
  assert.equal(valid.observations.length, 1);
});

test('a saved baseline or high cannot contradict an observation at the same timestamp', () => {
  const valid = watch();
  const forged = { ...valid.initial, market: market({ marketCap: 5000000 }) };
  assert.throws(() => restoreRunnerRecords([{ ...valid, initial: forged }], NOW), /conflicts/);
  assert.throws(() => restoreRunnerRecords([{ ...valid, high: forged }], NOW), /conflicts/);
});

test('a saved milestone cannot point to a known lower or unavailable market-cap observation', () => {
  for (const marketCap of [100000, null]) {
    const initial = watch({ market: market({ marketCap }) });
    const valid = appendRunnerObservation(initial, quote(NOW + 30, { marketCap: 600000 }), NOW + 30);
    const forged = { ...valid, milestones: { ...valid.milestones, 500000: NOW } };
    assert.throws(() => restoreRunnerRecords([forged], NOW + 30), /milestone conflicts/);
  }
});

test('restoration preserves saved risk provenance without manufacturing a fresh check', () => {
  const risk = { checkedAt: NOW - 600, saved: true,
    checks: [{ title: 'Concentration', detail: 'Previous finding', level: 'avoid' }] };
  const [restored] = restoreRunnerRecords(JSON.stringify([{ ...watch(), risk }]), NOW);
  assert.equal(restored.risk.saved, true);
  assert.equal(restored.risk.checkedAt, NOW - 600);
  assert.equal(restored.risk.checks[0].level, 'avoid');
  const { saved, ...freshRisk } = risk;
  const [fresh] = restoreRunnerRecords([{ ...watch(), risk: freshRisk }], NOW);
  assert.equal(fresh.risk.saved, undefined);
  assert.throws(() => restoreRunnerRecords([{ ...watch(), risk: { ...risk, saved: 'true' } }], NOW), /risk evidence/);
});

test('independent exact-pool refresh follows old tokens beyond the FDV and discovery cutoffs', async () => {
  const record = watch({ market: market({ fdv: 2000000, marketCap: 900000 }) });
  let called = 0;
  const [next] = await refreshRunnerRecords([record], controller().signal, { now: () => NOW + 30,
    fetcher: async (url, init) => {
      called++;
      assert.equal(url, 'https://api.dexscreener.com/latest/dex/pairs/solana/' + pool);
      assert.equal(init.credentials, 'omit');
      assert.equal(init.referrerPolicy, 'no-referrer');
      return response([pair({ marketCap: 1100000, fdv: 2500000 })]);
    } });
  assert.equal(called, 1);
  assert.equal(next.initial.market.marketCap, 900000);
  assert.equal(next.observations.length, 2);
  assert.equal(next.milestones[1000000], NOW + 30);
  assert.equal(next.id, record.id);
});

test('chain, pool, mint and ambiguous-pair mismatches cannot alter a watched token', async () => {
  const record = watch();
  const mismatches = [
    [pair({ chainId: 'bsc' })], [pair({ pairAddress: 'C'.repeat(32) })],
    [pair({ baseToken: { address: 'D'.repeat(32) } })], [pair(), pair()],
  ];
  for (const pairs of mismatches) {
    const [next] = await refreshRunnerRecords([record], controller().signal,
      { now: () => NOW + 30, fetcher: async () => response(pairs) });
    assert.ok(next.refreshError);
    assert.deepEqual(next.initial, record.initial);
    assert.deepEqual(next.observations, record.observations);
    assert.deepEqual(next.milestones, record.milestones);
  }
});

test('partial and total failures preserve prior observations, thesis, thresholds and known risks', async () => {
  const record = { ...watch(), thesis: 'Keep checking the reserve', reviewBelowLiquidity: 20000,
    risk: { checkedAt: NOW, checks: [{ title: 'Concentration', detail: 'Previous finding', level: 'avoid' }] } };
  const other = watch({ mint: 'C'.repeat(32), pool: 'D'.repeat(32) });
  const results = await refreshRunnerRecords([record, other], controller().signal,
    { now: () => NOW + 30, fetcher: async () => response([pair()]) });
  assert.equal(results[0].observations.length, 2);
  assert.ok(results[1].refreshError);
  assert.equal(results[1].observations, other.observations);
  const [failed] = await refreshRunnerRecords([results[0]], controller().signal,
    { now: () => NOW + 60, fetcher: async () => { throw new Error('offline'); } });
  assert.equal(failed.observations, results[0].observations);
  assert.equal(failed.high, results[0].high);
  assert.equal(failed.initial, record.initial);
  assert.equal(failed.thesis, record.thesis);
  assert.equal(failed.reviewBelowLiquidity, 20000);
  assert.deepEqual(failed.risk, record.risk);
  assert.equal(runnerSummary(failed, NOW + 60).fresh, false);
});

test('a cancelled refresh does not fetch or manufacture an unsuccessful observation', async () => {
  const abort = controller(); abort.abort();
  let called = false;
  await assert.rejects(refreshRunnerRecords([watch()], abort.signal,
    { fetcher: async () => { called = true; return response([]); } }));
  assert.equal(called, false);
});
