import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';

const hook = registerHooks({ resolve(specifier, context, next) {
  return next(['./token-metadata', './market-chart', './dex-token-details'].includes(specifier) ? specifier + '.ts' : specifier, context);
} });
const { chartHref, chartTargetFromSearch, chartReturnHref, loadTokenMarket } = await import('../lib/proof/market-chart.ts');
const { resolvableMarketMint, tokenMarketCandidate, createTokenMarketLoader } = await import('../lib/proof/token-market.ts');
hook.deregister();

const mint = encode58(new Uint8Array(32).fill(31));
const other = encode58(new Uint8Array(32).fill(32));
const pool = encode58(new Uint8Array(32).fill(33));
const secondPool = encode58(new Uint8Array(32).fill(34));
const target = { network: 'solana', mint, name: 'Exact token', restrictBuying: true };
const dex = (address = pool, liquidity = 14000, volume = 1400) => ({ chainId: 'solana', pairAddress: address,
  baseToken: { address: mint, name: 'Exact token', symbol: 'EXACT' }, quoteToken: { address: other, symbol: 'QUOTE' },
  liquidity: { usd: liquidity }, volume: { h1: volume, h24: volume * 10 } });
const gecko = (address = pool, liquidity = 14000, volume = 1400) => ({ type: 'pool', id: 'solana_' + address,
  attributes: { address, reserve_in_usd: String(liquidity), volume_usd: { h1: String(volume) } },
  relationships: { base_token: { data: { id: 'solana_' + mint } }, quote_token: { data: { id: 'solana_' + other } } } });

test('mint-only and known-pool links retain exact identity and only local return destinations', () => {
  const source = '/?view=kols&activity=buys#recent-kol-activity';
  const href = chartHref(target, source);
  const url = new URL(href, 'https://example.test');
  assert.deepEqual(chartTargetFromSearch(url.search), target);
  assert.equal(url.searchParams.has('pool'), false);
  assert.equal(url.searchParams.get('returnTo'), source);
  assert.deepEqual(chartTargetFromSearch(new URL(chartHref({ ...target, pool }), url).search), { ...target, pool });
  assert.equal(chartHref({ ...target, pool: 'not-a-pool' }), undefined);
  assert.equal(chartTargetFromSearch('?network=solana&mint=' + mint + '&pool=not-a-pool'), null);
  assert.equal(chartTargetFromSearch('?network=solana&mint=' + 'A'.repeat(32)), null);
  for (const value of ['https://example.org', '//example.org', '/\\example.org', '/?view=chart', '/admin', '/\n?view=tokens']) {
    assert.equal(chartReturnHref(value), undefined);
    assert.equal(new URL(chartHref(target, value), url).searchParams.has('returnTo'), false);
  }
});

test('market resolution rejects native sentinels but permits exact real wrapped contracts', () => {
  assert.equal(resolvableMarketMint('solana', '11111111111111111111111111111111'), undefined);
  assert.equal(resolvableMarketMint('bsc', '0x' + '0'.repeat(40)), undefined);
  assert.equal(resolvableMarketMint('bsc', '0x' + 'e'.repeat(40)), undefined);
  assert.equal(resolvableMarketMint('solana', 'A'.repeat(32)), undefined);
  assert.equal(resolvableMarketMint('solana', 'So11111111111111111111111111111111111111112'), 'So11111111111111111111111111111111111111112');
  assert.equal(resolvableMarketMint('bsc', '0x' + 'A'.repeat(40)), '0x' + 'a'.repeat(40));
});

test('DEX resolver selects active liquid exact-base markets and keeps one observation together', () => {
  const pair = dex();
  const invalid = [
    dex(secondPool, 1e9, 0), dex(secondPool, 0, 1e9), dex(secondPool, null, 1e9),
    { ...dex(secondPool, 1e9, 1e9), chainId: 'bsc' },
    { ...dex(secondPool, 1e9, 1e9), baseToken: { address: other }, quoteToken: { address: mint } },
    { ...dex(secondPool, 1e9, 1e9), pairAddress: 'not-a-pool' },
  ];
  // A duplicate lower-liquidity record must not donate its activity or metadata to the chosen record.
  const lowDuplicate = { ...dex(pool, 2, 999999), baseToken: { address: mint, name: 'Old duplicate', symbol: 'OLD' } };
  const selected = tokenMarketCandidate([lowDuplicate, ...invalid, dex(secondPool, 6000, 900), pair], 'solana', mint, 'DEX Screener');
  assert.equal(selected.pool, pool);
  assert.equal(selected.liquidityUsd, 14000);
  assert.equal(selected.volume1hUsd, 1400);
  assert.equal(selected.symbol, 'EXACT');
  assert.equal(selected.sourceUrl, 'https://dexscreener.com/solana/' + pool);
  assert.equal(tokenMarketCandidate(invalid, 'solana', mint, 'DEX Screener'), null);
  assert.throws(() => tokenMarketCandidate({ error: 'unavailable' }, 'solana', mint, 'DEX Screener'), /unavailable/);
});

test('Gecko fallback preserves pool and base-token identity without quote-side metadata attribution', () => {
  const exact = gecko();
  const raw = [
    { ...gecko(pool, 1e9, 1e9), id: 'bsc_' + pool },
    { ...gecko(secondPool, 1e9, 1e9), relationships: { base_token: { data: { id: 'solana_' + other } }, quote_token: { data: { id: 'solana_' + mint } } } },
    gecko(secondPool, 1e9, 0), gecko(secondPool, 0, 1e9), exact,
  ];
  const selected = tokenMarketCandidate({ data: raw, included: [
    { type: 'token', id: 'solana_' + mint, attributes: { address: other, symbol: 'WRONG' } },
    { type: 'token', id: 'solana_' + other, attributes: { address: mint, symbol: 'WRONG' } },
    { type: 'token', id: 'solana_' + mint, attributes: { address: mint, symbol: 'EXACT', name: 'Exact token' } },
  ] }, 'solana', mint, 'GeckoTerminal');
  assert.equal(selected.pool, pool);
  assert.equal(selected.liquidityUsd, 14000);
  assert.equal(selected.volume1hUsd, 1400);
  assert.equal(selected.symbol, 'EXACT');
  assert.equal(selected.sourceUrl, 'https://www.geckoterminal.com/solana/pools/' + pool);
  assert.equal(tokenMarketCandidate({ data: raw.slice(0, -1) }, 'solana', mint, 'GeckoTerminal'), null);
});

test('on-demand lookup deduplicates public work and preserves the original cached observation time', async () => {
  let now = 1_800_000_000_000, calls = 0, release;
  const wait = new Promise(resolve => { release = resolve; });
  const load = createTokenMarketLoader(async (url, options) => {
    calls++;
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(new URL(url).pathname, '/token-pairs/v1/solana/' + mint);
    await wait;
    return Response.json([dex()]);
  }, () => now);
  const first = load('solana', mint), concurrent = load('solana', mint);
  release();
  assert.deepEqual(await first, await concurrent);
  const receipt = await first;
  assert.equal(calls, 1);
  assert.equal(receipt.checkedAt, now);
  now += 30000;
  assert.equal((await load('solana', mint)).checkedAt, receipt.checkedAt);
  assert.equal(calls, 1);
  now += 30001;
  assert.equal((await load('solana', mint)).checkedAt, now);
  assert.equal(calls, 2);
});

test('bounded fallback returns no invented pool and does not cache outages as successful results', async () => {
  const calls = [];
  const fallback = createTokenMarketLoader(async url => {
    calls.push(String(url));
    return String(url).includes('dexscreener') ? new Response(null, { status: 429 }) : Response.json({ data: [gecko()] });
  });
  const selected = await fallback('solana', mint);
  assert.equal(selected.pool, pool);
  assert.equal(selected.source, 'GeckoTerminal');
  assert.equal(selected.partial, true);
  assert.equal(calls.length, 2);
  const empty = createTokenMarketLoader(async url => Response.json(String(url).includes('dexscreener') ? [dex(pool, 0, 400)] : { data: [gecko(pool, 100, 0)] }));
  assert.deepEqual(Object.fromEntries(Object.entries(await empty('solana', mint)).filter(([key]) => key !== 'checkedAt')),
    { network: 'solana', mint, pool: null, liquidityUsd: null, volume1hUsd: null, reason: 'no-active-pool', partial: false });
  let attempts = 0;
  const outage = createTokenMarketLoader(async () => { attempts++; return new Response(null, { status: 429 }); });
  assert.equal((await outage('solana', mint)).reason, 'source-unavailable');
  assert.equal((await outage('solana', mint)).reason, 'source-unavailable');
  assert.equal(attempts, 4); // One attempt per provider per explicit request; never retry an upstream 429 in a request.
});

test('client lookup uses the Site origin and rejects stale, mismatched or illiquid responses', async t => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const receipt = { network: 'solana', mint, pool, checkedAt: now, liquidityUsd: 14000, volume1hUsd: 1400,
    source: 'DEX Screener', sourceUrl: 'https://dexscreener.com/solana/' + pool, partial: false };
  let payload = receipt;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url, 'https://example.test').pathname, '/api/token-market');
    assert.equal(new URL(url, 'https://example.test').searchParams.get('mint'), mint);
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.cache, 'no-store');
    return Response.json(payload);
  });
  assert.deepEqual(await loadTokenMarket(target, new AbortController().signal), receipt);
  for (const changed of [{ network: 'bsc' }, { mint: other }, { pool: 'not-a-pool' }, { liquidityUsd: 0 }, { volume1hUsd: 0 },
    { checkedAt: now - 121000 }, { checkedAt: now + 31000 }, { pool: null, reason: undefined }]) {
    payload = { ...receipt, ...changed };
    await assert.rejects(loadTokenMarket(target, new AbortController().signal), /could not be verified/);
  }
});
