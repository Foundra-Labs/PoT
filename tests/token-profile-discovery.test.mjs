import assert from 'node:assert/strict';
import test from 'node:test';
import { createScannerLoader, momentumChecks } from '../lib/proof/token-scanner.ts';

const checked = 1_900_000_000;
const mint = '0x' + 'a'.repeat(40), other = '0x' + 'b'.repeat(40);
const pool = '0x' + '1'.repeat(40);
const pair = { chainId: 'bsc', pairAddress: pool, baseToken: { address: mint, name: 'Token' },
  dexId: 'pancakeswap', liquidity: { usd: 100000 }, volume: { m5: 6000, h1: 25000 },
  pairCreatedAt: (checked - 10000) * 1000, priceChange: { m5: 4, h1: 2 }, txns: { m5: { buys: 48, sells: 26 } } };

test('profile discovery requires matching base assets on the chosen network and ranks by pool metrics', async () => {
  const calls = [];
  const load = createScannerLoader(async url => {
    calls.push(url);
    if (url.includes('geckoterminal')) return Response.json({}, { status: 503 });
    if (url.includes('token-profiles')) return Response.json([{ chainId: 'bsc', tokenAddress: mint },
      { chainId: 'base', tokenAddress: other }, { chainId: 'bsc', tokenAddress: mint }]);
    assert.equal(url, 'https://api.dexscreener.com/tokens/v1/bsc/' + mint);
    return Response.json([pair, { ...pair, pairAddress: '0x' + '2'.repeat(40), baseToken: { address: other } },
      { ...pair, chainId: 'base' }, { ...pair, pairAddress: '0x' + '3'.repeat(40), liquidity: { usd: 5 } }]);
  }, () => checked * 1000);
  const feed = await load('bsc');
  assert.equal(calls.length, 6);
  assert.equal(calls.filter(url=>url.includes('geckoterminal')).length,4);
  assert.equal(feed.partial, true);
  assert.equal(feed.tokens.length, 1);
  assert.equal(feed.tokens[0].pool, pool);
  assert.equal(feed.tokens[0].marketCap, null);
  assert.equal(momentumChecks(feed.tokens[0]), 4);
  assert.equal(momentumChecks({ ...feed.tokens[0], liquidity: null }), null);
  assert.match(feed.sources.at(-1).label, /limited profile sample/);
  assert.equal(feed.tokens[0].sourceUrl, 'https://dexscreener.com/bsc/' + pool);
  assert.equal(feed.checkedAt, checked);
  await load('bsc');
  assert.equal(calls.length, 6);
});

test('a failed GeckoTerminal page is retried once, and a 429 is not retried before DexScreener', async () => {
  const tries = new Map();
  const recovered = createScannerLoader(async url => {
    if (url.includes('geckoterminal')) {
      const count = (tries.get(url) ?? 0) + 1;
      tries.set(url, count);
      if (url.includes('trending_pools') && count === 1) return Response.json({}, { status: 503 });
      return Response.json({ data: [] });
    }
    if (url.includes('token-profiles')) return Response.json([{ chainId: 'bsc', tokenAddress: mint }]);
    return Response.json([pair]);
  }, () => checked * 1000);
  const feed = await recovered('bsc');
  assert.equal([...tries.values()].reduce((sum, count) => sum + count, 0), 3);
  assert.equal(feed.tokens.length, 1);
  assert.equal(feed.partial, false);
  let limited = 0;
  const cooling = createScannerLoader(async url => {
    if (url.includes('geckoterminal')) { limited++; return Response.json({}, { status: 429, headers: { 'Retry-After': '30' } }); }
    return Response.json([], { status: 503 });
  }, () => checked * 1000);
  await assert.rejects(cooling('bsc'), /cooling down/);
  assert.equal(limited, 2);
});

test('empty valid discovery triggers fallback and failed profile requests respect Retry-After across networks', async () => {
  let attempts = 0, now = checked * 1000;
  const load = createScannerLoader(async url => {
    if (url.includes('geckoterminal')) return Response.json({ data: [] });
    attempts++;
    return Response.json({}, { status: 429, headers: { 'Retry-After': '180' } });
  }, () => now);
  for (const network of ['solana', 'bsc']) {
    const feed = await load(network);
    assert.equal(feed.partial, true);
    assert.equal(feed.sources.at(-1).status, 'failed');
    assert.deepEqual(feed.tokens, []);
  }
  assert.equal(attempts, 1);
  now += 181000;
  await load('bsc');
  assert.equal(attempts, 2);
});
