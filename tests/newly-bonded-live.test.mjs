import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const hook = registerHooks({ resolve(specifier, context, next) {
  return next(specifier.endsWith('/newly-bonded') ? specifier + '.ts' : specifier, context);
} });
const { applyLaunchAvoid, liveSetupFeed, liveSetupRows } = await import('../components/newly-bonded-model.ts');
hook.deregister();
const at = 1_790_000_000;
const token = { mint: 'So11111111111111111111111111111111111111112',
  pool: '8uUuAqEQa39zDpRyx3JxAusAQEboFf1CnAHfxJuCrbGG', migratedAt: at - 600,
  market: { fdv: 100_000, marketCap: 80_000, liquidity: 25_000, volume: 15_000, priceChange: 5, buys: 12, sells: 5 },
  rank: { score: 99, liquidity: 30, activity: 25, momentum: 25, buyShare: 19 } };
const feed = tokens => ({ checkedAt: at, sourceAsOf: at - 5, tokens, marketFailures: 0, marketLimit: 120, truncated: false });

test('a previously qualifying token immediately leaves rankings when current liquidity becomes zero or unknown', () => {
  const original = feed([token]);
  assert.equal(liveSetupRows(original, false, true, at).length, 1);
  for (const liquidity of [0, null, undefined, NaN, Infinity, -1, 9999]) {
    const latest = feed([{ ...token, market: { ...token.market, liquidity } }]);
    const state = { data: latest, lastRanked: { checkedAt: at - 60, tokens: [token] } };
    assert.deepEqual(liveSetupRows(state.data, false, true, at), [], String(liquidity));
  }
  assert.deepEqual(liveSetupRows(feed([]), false, true, at), [], 'fresh empty scan never falls back');
});

test('stale, failed, future, missing or unavailable watermarks hide all live rows', () => {
  for (const data of [undefined, { ...feed([token]), checkedAt: at - 121 },
    { ...feed([token]), checkedAt: at + 100 }, { ...feed([token]), sourceAsOf: 0 },
    { ...feed([token]), sourceAsOf: at - 121 }, { ...feed([token]), sourceAsOf: at + 100 }]) {
    assert.equal(liveSetupFeed(data, false, at), false);
    assert.deepEqual(liveSetupRows(data, false, true, at), []);
    assert.deepEqual(liveSetupRows(data, false, false, at), []);
  }
  assert.deepEqual(liveSetupRows(feed([token]), true, true, at), []);
  assert.deepEqual(liveSetupRows(feed([token]), true, false, at), []);
});

test('launch-event research can include unqualified records while rankings require actual current metrics', () => {
  const unqualified = [{ mint: token.mint, bondedAt: at - 10 }, { ...token, market: undefined },
    { ...token, market: { ...token.market, volume: null } },
    { ...token, market: { ...token.market, buys: 0, sells: 0 } }];
  const sample = feed(unqualified);
  assert.equal(liveSetupRows(sample, false, false, at).length, unqualified.length);
  assert.deepEqual(liveSetupRows(sample, false, true, at), []);
  const ranked = liveSetupRows(feed([token]), false, true, at);
  assert.notEqual(ranked[0].rank.score, token.rank.score, 'rank is recomputed from current metrics');
});

test('production NewlyBonded never restores or renders a persisted last-ranked fallback', async () => {
  const source = await readFile(new URL('../components/newly-bonded.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /lastRanked|pot-bonded-rankings|snapshotKeyFor/);
  assert.match(source, /liveSetupRows\(feed, current\?\.failed, true, now\)/);
  assert.match(source, /requestSetupRisk\(chain, bond, controller\.signal\)/);
  assert.match(source, /Opening concentration/);
});

test('ranked launches need recent volume and both buys and sells even when an old rank exists', () => {
  for (const change of [{ volume: 0 }, { volume: 999 }, { buys: 100, sells: 0 }, { buys: 0, sells: 100 }]) {
    const current = feed([{ ...token, market: { ...token.market, ...change } }]);
    assert.deepEqual(liveSetupRows(current, false, true, at), []);
    assert.equal(liveSetupRows(current, false, false, at).length, 1, 'launch research is not a qualified ranking');
  }
  assert.equal(liveSetupRows(feed([{ ...token, market: { ...token.market, volume: 1000 } }]), false, true, at).length, 1);
});

test('latest indexed events preserve order and recompute only eligible exact-pool scores', () => {
  const noPool = { ...token, pool: undefined };
  const youngPool = { ...token, migratedAt: at - 60 };
  const rows = liveSetupRows(feed([noPool, youngPool, token]), false, false, at);
  assert.equal(rows[0].rank, undefined);
  assert.equal(rows[0].noScoreReason, 'No exact pool observed');
  assert.equal(rows[1].rank, undefined);
  assert.equal(rows[1].noScoreReason, 'Pool under 5m old');
  assert.equal(rows[2].rank.score, liveSetupRows(feed([token]), false, true, at)[0].rank.score);
  assert.notEqual(rows[2].rank.score, token.rank.score);
});

test('Hide Avoid removes precisely the flagged pool and restores it without touching unknowns', () => {
  const rows = [{ mint: 'a', pool: '1', level: 'avoid' }, { mint: 'a', pool: '2', level: 'unknown' },
    { mint: 'b', pool: '3', level: 'watch' }];
  assert.deepEqual(applyLaunchAvoid(rows, true, row => row.level), { shown: rows.slice(1), flagged: 1 });
  assert.deepEqual(applyLaunchAvoid(rows, false, row => row.level), { shown: rows, flagged: 1 });
});
