import assert from 'node:assert/strict';
import test from 'node:test';
import { discoveryExclusion, eligibleDiscoveryTokens, filterScannerTokens, scannerFocusMatches, SCANNER_DEFAULT_LIQUIDITY, SCANNER_MAX_AGE_SECONDS } from '../lib/proof/token-scanner.ts';

const NOW = 2_000_000_000;
const token = (overrides = {}) => ({
  network: 'solana', mint: 'test-mint', pool: 'test-pool', checkedAt: NOW, createdAt: NOW - 30 * 86400,
  priceUsd: 0.01, marketCap: 750000, fdv: 900000, liquidity: 50000,
  volume: { m5: 2200, h1: 24000, h24: 240000 }, change: { m5: 2, h1: 12, h24: 30 },
  txns: { m5: { buys: 15, sells: 10 }, h1: { buys: 120, sells: 110 } },
  sources: ['trending-1'], sourceUrl: 'https://example.com/pool', ...overrides,
});

test('discovery removes zero, missing, invalid and thin liquidity without manufacturing zeros', () => {
  assert.equal(discoveryExclusion(token({ liquidity: 0 }), NOW), 'zero-liquidity');
  for (const liquidity of [null, NaN, Infinity, -1]) assert.equal(discoveryExclusion(token({ liquidity }), NOW), 'unknown-liquidity');
  assert.equal(discoveryExclusion(token({ liquidity: 9999 }), NOW), 'thin-liquidity');
  assert.equal(discoveryExclusion(token({ liquidity: 10000 }), NOW), null);
  assert.equal(SCANNER_DEFAULT_LIQUIDITY, 25000);
});

test('a former leader disappears immediately when its current snapshot reports drained liquidity', () => {
  const prior = token();
  assert.deepEqual(eligibleDiscoveryTokens([prior], NOW), [prior]);
  const latest = token({ checkedAt: NOW + 60, liquidity: 0, change: { m5: 300, h1: 1000, h24: 2000 } });
  assert.deepEqual(eligibleDiscoveryTokens([latest], NOW + 60), []);
  assert.equal(latest.liquidity, 0);
});

test('future and stale snapshots are never ranked; the two-minute boundary is explicit', () => {
  assert.equal(SCANNER_MAX_AGE_SECONDS, 120);
  assert.equal(discoveryExclusion(token({ checkedAt: NOW - 120 }), NOW), null);
  assert.equal(discoveryExclusion(token(), NOW + 120), null);
  for (const checkedAt of [NOW - 121, NOW + 1, 0, NaN]) assert.equal(discoveryExclusion(token({ checkedAt }), NOW), 'stale');
  assert.deepEqual(eligibleDiscoveryTokens([token()], NOW + 121), []);
});

test('real two-sided recent activity and a usable price are required', () => {
  for (const priceUsd of [0, null, NaN]) assert.equal(discoveryExclusion(token({ priceUsd }), NOW), 'no-price');
  assert.equal(discoveryExclusion(token({ volume: { m5: null, h1: 24000, h24: 240000 } }), NOW), 'unknown-activity');
  assert.equal(discoveryExclusion(token({ volume: { m5: 999, h1: 24000, h24: 240000 } }), NOW), 'inactive');
  assert.equal(discoveryExclusion(token({ txns: { m5: { buys: 6, sells: 3 }, h1: { buys: 120, sells: 110 } } }), NOW), 'inactive');
  assert.equal(discoveryExclusion(token({ txns: { m5: { buys: 100, sells: 0 }, h1: { buys: 120, sells: 110 } } }), NOW), 'one-sided');
  assert.equal(discoveryExclusion(token({ txns: { m5: { buys: null, sells: 10 }, h1: { buys: 120, sells: 110 } } }), NOW), 'unknown-activity');
});

test('current discovery eligibility preserves large, small, unknown-cap and older token coverage', () => {
  const rows = [10000, 750000, 100000000, null].map((marketCap, i) => token({ mint: 'mint-' + i, marketCap }));
  assert.equal(eligibleDiscoveryTokens(rows, NOW).length, 4);
  assert.equal(filterScannerTokens(eligibleDiscoveryTokens(rows, NOW), { capBand: 'unknown' }).length, 1);
});

test('sustained activity requires hourly and five-minute follow-through rather than a single burst', () => {
  assert.equal(scannerFocusMatches(token(), 'sustained'), true);
  const burst = token({ volume: { m5: 18000, h1: 24000, h24: 240000 } });
  assert.equal(scannerFocusMatches(burst, 'sustained'), false);
  for (const overrides of [
    { createdAt: NOW - 86399 }, { liquidity: 0 }, { volume: { m5: 2200, h1: 24000, h24: null } },
    { change: { m5: -2, h1: 12, h24: 30 } }, { change: { m5: 2, h1: -12, h24: 30 } },
    { volume: { m5: 1000, h1: 24000, h24: 240000 } },
  ]) assert.equal(scannerFocusMatches(token(overrides), 'sustained'), false);
});
