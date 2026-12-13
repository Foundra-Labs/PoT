import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { addMarkets, collectBonds, collectPoolSetups, hasPoolMetrics, loadBondEvents, rankSetup } from '../lib/proof/newly-bonded.ts';

const key = n => encode58(new Uint8Array(32).fill(n));
const mint = key(7), pool = key(8), other = key(9);
const NOW = 1_794_888_000;
const market = { marketCap: 60000, fdv: 80000, liquidity: 20000, volume: 3000, priceChange: 3, buys: 12, sells: 8 };
const pair = { chainId: 'solana', dexId: 'pumpswap', pairAddress: pool, baseToken: { address: mint },
  marketCap: market.marketCap, fdv: market.fdv, liquidity: { usd: market.liquidity }, volume: { m5: market.volume },
  priceChange: { m5: market.priceChange }, txns: { m5: { buys: market.buys, sells: market.sells } } };

test('launch events skip malformed rows, impossible timestamps and keys without discarding valid launches', () => {
  const events = [null, false, [], {}, { mint, kind: 'graduation', ts: NOW - 600 },
    { mint, pool, kind: 'migration', ts: NOW - 590 },
    { mint: other, kind: 'graduation', ts: NOW + 600 },
    { mint: 'A'.repeat(32), kind: 'graduation', ts: NOW - 600 }];
  const rows = collectBonds(events, NOW - 3600, NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mint, mint);
  assert.equal(rows[0].pool, pool);
  const [invalidPool] = collectBonds([{ mint, kind: 'graduation', ts: NOW - 600 },
    { mint, pool: mint, kind: 'migration', ts: NOW - 590 }], NOW - 3600, NOW);
  assert.equal(invalidPool.pool, undefined);
});

test('launch markets discard malformed records and quarantine contradictory pool identities', () => {
  const bond = { mint, pool, migratedAt: NOW - 600 };
  const [valid] = addMarkets([bond], [null, {}, pair], NOW);
  assert.deepEqual(valid.market, market);
  assert.ok(valid.rank);
  const unrelated = { ...pair, baseToken: { address: other } };
  for (const pairs of [[pair, unrelated], [unrelated, pair], [pair, unrelated, pair]]) {
    assert.equal(addMarkets([bond], pairs, NOW)[0].market, undefined);
  }
  assert.equal(addMarkets([bond], [{ ...pair, txns: { m5: { buys: 12.5, sells: 8 } } }], NOW)[0].rank, undefined);
});

test('ranking requires finite nonnegative metrics, integer trade counts and a valid observation baseline', () => {
  assert.equal(hasPoolMetrics(market), true);
  assert.ok(rankSetup(market, NOW - 600, NOW));
  for (const bad of [{ volume: -1 }, { fdv: NaN }, { liquidity: Infinity }, { buys: -10 }, { buys: 12.5 }, { sells: null }]) {
    assert.equal(hasPoolMetrics({ ...market, ...bad }), false);
    assert.equal(rankSetup({ ...market, ...bad }, NOW - 600, NOW), undefined);
  }
  for (const openedAt of [undefined, 0, -1, NaN, Infinity, NOW + 1]) assert.equal(rankSetup(market, openedAt, NOW), undefined);
});

test('pool feed rejects mismatched pool or metadata identities and safely ignores null included records', () => {
  const token = '0x' + 'a'.repeat(40), selected = '0x' + 'b'.repeat(40);
  const row = { type: 'pool', id: 'bsc_' + selected,
    attributes: { address: selected, pool_created_at: new Date((NOW - 600) * 1000).toISOString(),
      market_cap_usd: '60000', fdv_usd: '80000', reserve_in_usd: '20000', volume_usd: { m5: '3000' },
      price_change_percentage: { m5: '3' }, transactions: { m5: { buys: 12, sells: 8 } } },
    relationships: { base_token: { data: { id: 'bsc_' + token } } } };
  assert.equal(collectPoolSetups('bsc', [{ data: [null, row], included: [null] }], NOW).tokens.length, 1);
  for (const id of ['solana_' + selected, 'bsc_' + token]) {
    assert.equal(collectPoolSetups('bsc', [{ data: [{ ...row, id }] }], NOW).tokens.length, 0);
  }
  assert.equal(collectPoolSetups('bsc', [{ data: [row], included: [{ type: 'token', id: 'bsc_' + token,
    attributes: { address: selected } }] }], NOW).tokens.length, 0);
});

test('launch pagination refuses redirects and invalid future cursors or source watermarks', async t => {
  t.mock.method(Date, 'now', () => NOW * 1000);
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push(String(url));
    assert.equal(init.redirect, 'manual');
    return Response.json({ events: [null, { mint, kind: 'graduation', ts: NOW - 600 }], more: true,
      next_since: NOW + 100, as_of: new Date((NOW + 3600) * 1000).toISOString() });
  });
  const feed = await loadBondEvents();
  assert.equal(feed.tokens.length, 1);
  assert.equal(feed.sourceAsOf, 0);
  assert.equal(feed.truncated, true);
  assert.equal(requested.length, 1);
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 302 }));
  await assert.rejects(loadBondEvents(), /HTTP 302/);
});

test('PumpData event ingestion preserves exact-token launch origin and each event page watermark', async t => {
  t.mock.method(Date, 'now', () => NOW * 1000);
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++reads === 1) return Response.json({
      events: [{ mint, kind: 'graduation', ts: NOW - 600 }, { mint: 'A'.repeat(32), kind: 'graduation', ts: NOW - 600 }],
      more: true, next_since: NOW - 500, as_of: new Date((NOW - 100) * 1000).toISOString(),
    });
    return Response.json({
      events: [{ mint: other, pool, kind: 'migration', ts: NOW - 400 },
        { mint: key(11), pool: key(11), kind: 'migration', ts: NOW - 400 },
        { mint: key(12), kind: 'graduation', ts: NOW + 100 }],
      more: false, as_of: new Date(NOW * 1000).toISOString(),
    });
  });
  const feed = await loadBondEvents();
  assert.equal(reads, 2, 'provenance needs no additional provider requests');
  assert.equal(feed.tokens.length, 2);
  const graduation = feed.tokens.find(token => token.mint === mint);
  assert.deepEqual(graduation.eventOrigin, {
    network: 'solana', mint, launchpad: 'Pump.fun', provider: 'PumpData', kind: 'graduation',
    eventAt: NOW - 600, checkedAt: NOW, sourceAsOf: NOW - 100,
    sourceUrl: 'https://pumpdata.fun/events/since.json?kinds=graduation,migration&since=' + (NOW - 3600),
  });
  const migration = feed.tokens.find(token => token.mint === other);
  assert.equal(migration.eventOrigin.kind, 'migration');
  assert.equal(migration.eventOrigin.eventAt, migration.migratedAt);
  assert.equal(migration.eventOrigin.mint, other);
  assert.equal(migration.eventOrigin.sourceAsOf, NOW);
  assert.equal(feed.sourceAsOf, NOW);
  assert.equal(addMarkets([graduation], [pair], NOW)[0].eventOrigin, graduation.eventOrigin);
  assert.equal(collectBonds([{ mint, kind: 'graduation', ts: NOW - 600 }], NOW - 3600, NOW)[0].eventOrigin, undefined,
    'unattributed events alone must not acquire provider provenance');
});
