import assert from 'node:assert/strict';
import test from 'node:test';
import { rankedAnomaly } from '../lib/proof/ranked-anomaly.mjs';

const now = 1_790_000_000;
const row = { pool: 'exact', checkedAt: now - 20, liquidity: 202_690,
  volume: { m5: 200_000, h1: 5_600_000, h24: 5_600_000 },
  txns: { h1: { buys: 360, sells: 350 } } };

test('extreme turnover with sufficiently large balanced counts is an avoid heuristic only', () => {
  const report = rankedAnomaly(row, 'h1', now);
  assert.equal(report.level, 'avoid');
  assert.match(report.reason, /27\.6×.*710 trades.*does not identify who traded or prove manipulation/);
  assert.equal(rankedAnomaly(row, 'm5', now), null);
  assert.equal(rankedAnomaly(row, 'h24', now), null);
});

test('volume alone, incomplete counts, skewed flow and too few trades do not auto-hide', () => {
  for (const txns of [undefined, { h1: { buys: 600, sells: 100 } }, { h1: { buys: 49, sells: 51 } },
    { h1: { buys: '360', sells: 350 } }, { h1: { buys: -1, sells: 350 } }]) {
    assert.equal(rankedAnomaly({ ...row, txns }, 'h1', now).level, 'review');
  }
  assert.equal(rankedAnomaly({ ...row, volume: { h1: row.liquidity * 24.99 } }, 'h1', now).level, 'review');
});

test('unknown, stale, malformed and below-floor inputs never make an avoid claim', () => {
  for (const sample of [{ pool: null }, { checkedAt: now - 121 }, { checkedAt: now + 6 },
    { liquidity: null }, { liquidity: 24_999 }, { volume: { h1: Infinity } }, { volume: {} }]) {
    assert.equal(rankedAnomaly({ ...row, ...sample }, 'h1', now), null);
  }
  assert.equal(rankedAnomaly(row, 'toString', now), null);
});
