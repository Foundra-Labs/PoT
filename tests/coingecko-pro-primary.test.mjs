import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeckoTransport } from '../lib/proof/gecko-transport.mjs';
import { buildHealth, publicHealthBody } from '../lib/proof/health-check.mjs';
import { fetchMintMarket, storedMarketSummary } from '../lib/proof/mint-market-snapshot.mjs';
import { resolveSolanaPool } from '../lib/proof/pool-lookup.mjs';
import { readTrendingExample } from '../lib/proof/trending-example.mjs';

const key = 'fixture-not-a-real-key';
const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const pool = 'SysvarRent111111111111111111111111111111111';
const at = Date.UTC(2026, 11, 12);
const trendingBody = {
  data: [{
    relationships: { base_token: { data: { id: 'solana_' + mint } } },
    attributes: {
      address: pool, reserve_in_usd: '82000', pool_created_at: new Date(at - 3_600_000).toISOString(),
      volume_usd: { h1: '15000' }, price_change_percentage: { h1: '4.2' }, base_token_price_usd: '0.85',
    },
  }],
  included: [{ type: 'token', id: 'solana_' + mint, attributes: { address: mint, name: 'Jupiter', symbol: 'JUP' } }],
};
const marketRow = {
  relationships: {
    base_token: { data: { id: 'solana_' + mint } },
    quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } },
  },
  attributes: {
    address: pool, reserve_in_usd: '82000', base_token_price_usd: '0.85',
    volume_usd: { h24: '120000' }, price_change_percentage: { h24: '3' },
  },
};

test('trending stays on CoinGecko Pro when public GeckoTerminal and DEX Screener return 429', async () => {
  const calls = [];
  const result = await readTrendingExample({
    proKey: key,
    now: () => at,
    get: async (url, init) => {
      const href = String(url);
      calls.push(href);
      assert.equal(init.redirect, 'manual');
      if (href.startsWith('https://pro-api.coingecko.com/')) {
        assert.equal(href, 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools?include=base_token&duration=1h&page=1');
        assert.equal(init.headers.get('x-cg-pro-api-key'), key);
        return Response.json(trendingBody);
      }
      return new Response(null, { status: 429 });
    },
  });
  assert.equal(result.kind, 'featured');
  assert.equal(result.source, 'CoinGecko');
  assert.equal(result.picks[0].mint, mint);
  assert.equal(result.picks[0].symbol, 'JUP');
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(result).includes(key), false);
});

test('a JUP market read completes from CoinGecko Pro when the public backups return 429', async () => {
  const calls = [];
  const result = await fetchMintMarket(mint, async (url, init) => {
    const href = String(url);
    calls.push(href);
    assert.equal(init.redirect, 'manual');
    if (href.includes('pro-api.coingecko.com')) {
      assert.equal(init.headers.get('x-cg-pro-api-key'), key);
      if (!href.includes('/pools')) return Response.json({ data: { attributes: { volume_usd: { h24: '42' } } } });
      return Response.json({ data: [marketRow] });
    }
    return new Response(null, { status: 429 });
  }, () => at, { proKey: key, reservePro: async () => {} });
  assert.equal(result.kind, 'market');
  assert.equal(result.source, 'CoinGecko');
  assert.equal(result.mint, mint);
  assert.equal(result.priceUsd, 0.85);
  assert.equal(result.volume24hUsd, 120000);
  assert.notEqual(storedMarketSummary(result)?.unread, true);
  assert.equal(calls.some(href => href.includes('api.geckoterminal.com') || href.includes('api.dexscreener.com')), false);
  assert.equal(JSON.stringify(result).includes(key), false);
  assert.equal(JSON.stringify(result).includes('Not checked'), false);
  assert.equal(JSON.stringify(result).includes('Not enough evidence'), false);
});

test('public GeckoTerminal and DEX Screener are used only when CoinGecko Pro is absent or fails', async () => {
  const absent = [];
  const withoutKey = await readTrendingExample({
    now: () => at,
    get: async (url, init) => {
      const href = String(url);
      absent.push(href);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.headers.get('x-cg-pro-api-key'), null);
      if (href.includes('geckoterminal')) return Response.json(trendingBody);
      return new Response(null, { status: 429 });
    },
  });
  assert.equal(withoutKey.source, 'GeckoTerminal');
  assert.equal(absent.some(href => href.includes('pro-api.coingecko.com')), false);

  const failed = [];
  const missed = await readTrendingExample({
    proKey: key,
    now: () => at,
    get: async (url, init) => {
      const href = String(url);
      failed.push(href);
      assert.equal(init.redirect, 'manual');
      assert.equal(href.includes('token-boosts'), false);
      assert.equal(href.includes('dexscreener'), false);
      if (href.includes('pro-api')) assert.equal(init.headers.get('x-cg-pro-api-key'), key);
      return new Response(null, { status: 429 });
    },
  });
  assert.equal(missed.kind, 'unavailable');
  assert.match(failed[0], /pro-api\.coingecko\.com/);
  assert.match(failed[1], /api\.geckoterminal\.com/);
  assert.equal(failed.length, 2);
});

test('scanner-style Gecko reads stay on Pro and fall back to the public host only after Pro fails', async () => {
  const primary = [];
  const kept = createGeckoTransport({
    credentials: () => ({ pro: key }),
    fetch: async (url, init) => {
      primary.push(String(url));
      assert.equal(init.redirect, 'manual');
      assert.equal(new Headers(init.headers).get('x-cg-pro-api-key'), key);
      return Response.json({ data: [{ ok: true }] });
    },
  });
  const keptResponse = await kept('https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?duration=1h&page=1');
  assert.equal(keptResponse.status, 200);
  assert.match(primary[0], /^https:\/\/pro-api\.coingecko\.com\/api\/v3\/onchain\/networks\/solana\/trending_pools/);
  assert.equal(primary.length, 1);

  const backup = [];
  const fallen = createGeckoTransport({
    credentials: () => ({ pro: key }),
    fetch: async (url, init) => {
      const href = String(url);
      backup.push(href);
      assert.equal(init.redirect, 'manual');
      if (href.includes('pro-api')) {
        assert.equal(new Headers(init.headers).get('x-cg-pro-api-key'), key);
        return new Response(null, { status: 503 });
      }
      assert.equal(new Headers(init.headers).get('x-cg-pro-api-key'), null);
      return Response.json(trendingBody);
    },
  });
  const fallenResponse = await fallen('https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1');
  assert.equal(fallenResponse.status, 200);
  assert.match(backup[0], /pro-api\.coingecko\.com/);
  assert.match(backup[1], /^https:\/\/api\.geckoterminal\.com\//);
});

test('a CoinGecko Pro network error falls back to public GeckoTerminal', async () => {
  const calls = [];
  const get = createGeckoTransport({
    credentials: () => ({ pro: key }),
    fetch: async url => {
      const href = String(url);
      calls.push(href);
      if (href.includes('pro-api')) throw new Error('network down');
      return Response.json({ data: [{ ok: true }] });
    },
  });
  const response = await get('https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: [{ ok: true }] });
  assert.match(calls[0], /pro-api\.coingecko\.com/);
  assert.match(calls[1], /^https:\/\/api\.geckoterminal\.com\//);
});

test('a public GeckoTerminal 429 cooldown does not skip the next CoinGecko Pro read', async () => {
  let now = 2_000_000_000_000;
  let proOpen = false;
  const calls = [];
  const get = createGeckoTransport({
    clock: () => now,
    credentials: () => ({ pro: key }),
    fetch: async (url, init) => {
      calls.push(String(url));
      assert.equal(init.redirect, 'manual');
      if (String(url).includes('pro-api')) {
        assert.equal(new Headers(init.headers).get('x-cg-pro-api-key'), key);
        if (!proOpen) return new Response(null, { status: 503 });
        return Response.json({ ok: true });
      }
      assert.equal(new Headers(init.headers).get('x-cg-pro-api-key'), null);
      return new Response(null, { status: 429, headers: { 'Retry-After': '90' } });
    },
  });
  const limited = await get('https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1');
  assert.equal(limited.status, 429);
  proOpen = true;
  now += 1_000;
  const again = await get('https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1');
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ok: true });
  assert.equal(calls.filter(href => href.includes('pro-api.coingecko.com')).length, 2);
  assert.equal(calls.filter(href => href.includes('api.geckoterminal.com')).length, 1);
});

test('pool lookup tries GeckoTerminal before DEX Screener', async () => {
  const lookupPool = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const lookupMint = 'So11111111111111111111111111111111111111112';
  const resource = {
    type: 'pool', id: 'solana_' + lookupPool, attributes: { address: lookupPool },
    relationships: { base_token: { data: { type: 'token', id: 'solana_' + lookupMint } } },
  };
  const primary = [];
  const found = await resolveSolanaPool(lookupPool, async url => {
    primary.push(String(url));
    if (String(url).includes('geckoterminal')) return Response.json({ data: resource });
    throw new Error('DEX Screener was called before GeckoTerminal answered');
  });
  assert.deepEqual(found, { address: lookupMint, pool: lookupPool });
  assert.match(primary[0], /^https:\/\/api\.geckoterminal\.com\/api\/v2\/networks\/solana\/pools\//);
  assert.equal(primary.length, 1);

  const order = [];
  const recovered = await resolveSolanaPool(lookupPool, async url => {
    const href = String(url);
    order.push(href);
    if (href.includes('geckoterminal')) return new Response(null, { status: 404 });
    return Response.json({ pairs: [{ chainId: 'solana', pairAddress: lookupPool, baseToken: { address: lookupMint } }] });
  });
  assert.deepEqual(recovered, { address: lookupMint, pool: lookupPool });
  assert.match(order[0], /api\.geckoterminal\.com/);
  assert.match(order[1], /api\.dexscreener\.com\/latest\/dex\/pairs\/solana\//);
});

test('health stays ok on primary CoinGecko, RPC, and D1 when the backup hosts return 429', async () => {
  const body = await buildHealth({
    env: { POT_COINGECKO_PRO_KEY: key, POT_RPC_URL: 'https://rpc.example/v1', POT_RATE_SALT: 'rate-salt-value-16' },
    store: { async first() { return { ok: 1 }; }, async getState() { return null; } },
    fetchImpl: async url => {
      const href = String(url);
      assert.equal(href.includes(key), false);
      if (href.includes('geckoterminal') || href.includes('dexscreener')) return { ok: false, status: 429 };
      return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
    },
    now: () => Date.parse('2026-12-12T00:00:00Z'),
    timeoutMs: 50,
  });
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.degradedBy, []);
  assert.equal(body.upstreams.coingecko.ok, true);
  assert.equal(body.upstreams.coingecko.via, 'primary');
  assert.equal(body.upstreams.rpc.ok, true);
  assert.equal(body.upstreams.rpc.via, 'primary');
  assert.equal(body.upstreams.d1.ok, true);
  assert.equal(body.upstreams.geckoterminal.ok, false);
  assert.equal(body.upstreams.geckoterminal.via, 'backup');
  assert.equal(body.upstreams.geckoterminal.lastError, 'status 429');
  assert.equal(body.upstreams.dexscreener.lastError, 'status 429');
  const pub = publicHealthBody(body);
  assert.equal(pub.status, 'ok');
  assert.deepEqual(pub.degradedBy, []);
  assert.equal(pub.checks.geckoterminal.via, 'backup');
  assert.equal(pub.checks.dexscreener.via, 'backup');
  assert.equal(pub.checks.dexscreener.lastError, 'status 429');
  assert.equal(JSON.stringify(pub).includes(key), false);
});
