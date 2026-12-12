import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { collectScannerPools, collectDexScannerSearch, filterScannerTokens, sortScannerTokens, volumePace, scannerSignal,
  scannerFocusMatches, enrichScannerCaps, createScannerLoader, poolAgeSeconds, hourVolumePace,
  scannerFocusDetail, hourVolumePaceDetail, fetchScannerSearch } from '../lib/proof/token-scanner.ts';
import {poolMarketRow} from '../lib/proof/wire-market.ts';
import { ProviderRateLimitError } from '../lib/proof/gecko-transport.mjs';

const NOW = 2_000_000_000;
const address = byte => encode58(new Uint8Array(32).fill(byte));
const mint = address(1), pool = address(2), otherPool = address(3);
const poolRow = (overrides = {}, relation = mint, selectedPool = pool) => ({ type: 'pool', id: 'solana_' + selectedPool,
  attributes: { address: selectedPool, name: 'Example / SOL', pool_created_at: new Date((NOW - 7200) * 1000).toISOString(),
    base_token_price_usd: '0.01', market_cap_usd: '1500000', fdv_usd: '2000000', reserve_in_usd: '30000',
    volume_usd: { m5: '4000', h1: '15000', h24: '200000' }, price_change_percentage: { m5: '3', h1: '12', h24: '30' },
    transactions: { m5: { buys: 20, sells: 10 }, h1: { buys: 80, sells: 60 } }, ...overrides },
  relationships: { base_token: { data: { id: 'solana_' + relation } }, dex: { data: { id: 'raydium' } } } });
const page = (data, id = 'trending-1') => ({ id, label: id, data: { data, included: [
  { type: 'token', id: 'solana_' + mint, attributes: { address: mint, name: 'Example', symbol: 'EX', image_url: 'https://example.com/icon.png', websites: ['https://example.com'], twitter_handle: 'Example' } },
] } });
const feed = (...rows) => collectScannerPools('solana', [page(rows)], NOW);
const token = (overrides = {}) => ({ ...feed(poolRow()).tokens[0], ...overrides });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const dexPair = (overrides = {}) => ({ chainId: 'solana', pairAddress: pool, dexId: 'raydium',
  baseToken: { address: mint, name: 'Example', symbol: 'EX' },
  quoteToken: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL' },
  priceUsd: '0.02', marketCap: 750000, fdv: 900000, liquidity: { usd: 40000 },
  volume: { m5: 3000, h1: 14000, h24: 175000 }, priceChange: { m5: 2, h1: -4, h24: 18 },
  txns: { m5: { buys: 12, sells: 3 }, h1: { buys: 70, sells: 22 } },
  pairCreatedAt: (NOW - 90 * 86400) * 1000, info: { imageUrl: 'https://example.com/token.png' }, ...overrides });

test('scanner retains older, very large, tiny and missing-cap tokens without legacy score qualification', () => {
  const rows = [poolRow({ market_cap_usd: '9000000000000', fdv_usd: '9000000000000' }),
    poolRow({ market_cap_usd: '12', reserve_in_usd: '0', transactions: {} }, address(4), address(5)),
    poolRow({ market_cap_usd: null, pool_created_at: 'invalid', volume_usd: {} }, address(6), address(7))];
  const result = feed(...rows);
  assert.equal(result.tokens.length, 3);
  assert.equal(result.tokens[0].marketCap, 9e12);
  assert.equal(result.tokens[2].createdAt, null);
  assert.equal(result.tokens[2].volume.m5, null);
  assert.equal('rank' in result.tokens[0], false);
});

test('cap bands are half-open, include boundary zero, have no upper ceiling and never substitute FDV', () => {
  const caps = [null, 0, 99999, 100000, 999999, 1000000, 9999999, 10000000, 99999999, 100000000, 1e15];
  const tokens = caps.map((marketCap, i) => token({ marketCap, fdv: 500000, mint: String(i) }));
  const expected = { all: 11, under100k: 2, '100k1m': 2, '1m10m': 2, '10m100m': 2, over100m: 2, unknown: 1 };
  for (const [capBand, length] of Object.entries(expected)) assert.equal(filterScannerTokens(tokens, { capBand }).length, length, capBand);
  assert.equal(filterScannerTokens([tokens[0]], { capBand: '100k1m' }).length, 0);
  assert.equal(filterScannerTokens([tokens[0]], { capBand: '100k1m', capBasis: 'fdv' }).length, 1);
});

test('pool age bands use explicit half-open boundaries, retain unknowns separately and have no maximum age', () => {
  const ages = [null, 0, 86399, 86400, 7 * 86400 - 1, 7 * 86400, 30 * 86400 - 1, 30 * 86400, 3650 * 86400];
  const rows = ages.map((age, i) => token({ createdAt: age === null ? null : NOW - age, mint: String(i) }));
  const expected = { all: 9, under24h: 2, '1d7d': 2, '7d30d': 2, over30d: 2, unknown: 1 };
  for (const [poolAgeBand, length] of Object.entries(expected)) assert.equal(filterScannerTokens(rows, { poolAgeBand }).length, length, poolAgeBand);
  assert.equal(poolAgeSeconds(rows[1]), 0);
  for (const createdAt of [null, -1, Infinity, NaN, NOW + 1]) {
    const invalid = token({ createdAt });
    assert.equal(poolAgeSeconds(invalid), null);
    assert.equal(filterScannerTokens([invalid], { poolAgeBand: 'unknown' }).length, 1);
    assert.equal(filterScannerTokens([invalid], { poolAgeBand: 'over30d' }).length, 0);
  }
});

test('pool-age filtering stays at the saved observation time and composes with explicit valuation filters', () => {
  const saved = token({ createdAt: NOW - 86400 + 1, checkedAt: NOW, marketCap: null, fdv: 2e8 });
  assert.equal(filterScannerTokens([saved], { poolAgeBand: 'under24h' }).length, 1);
  assert.equal(filterScannerTokens([saved], { poolAgeBand: '1d7d' }).length, 0);
  const fresh = { ...saved, checkedAt: NOW + 2 };
  assert.equal(filterScannerTokens([fresh], { poolAgeBand: '1d7d', capBand: 'over100m' }).length, 0);
  assert.equal(filterScannerTokens([fresh], { poolAgeBand: '1d7d', capBand: 'over100m', capBasis: 'fdv' }).length, 1);
  assert.equal(poolAgeSeconds(saved), 86399, 'a newer observation cannot mutate the cached record');
});

test('identity validation rejects native base, pool-as-mint, foreign chain and mismatched pool ID', () => {
  const foreign = poolRow(); foreign.relationships.base_token.data.id = 'bsc_0x' + 'a'.repeat(40);
  const mismatch = poolRow(); mismatch.id = 'solana_' + otherPool;
  assert.equal(feed(poolRow({}, 'So11111111111111111111111111111111111111112'), poolRow({}, pool), foreign, mismatch).tokens.length, 0);
  for (const invalid of ['A'.repeat(32), 'z'.repeat(44), '1'.repeat(33)]) {
    assert.equal(feed(poolRow({}, invalid)).tokens.length, 0);
    assert.equal(feed(poolRow({}, mint, invalid)).tokens.length, 0);
  }
});

test('EVM token and pool identities normalize case while keeping native assets and token-as-pool entries out', () => {
  const evmMint = '0x' + 'A'.repeat(40), evmPool = '0x' + 'B'.repeat(40);
  const row = poolRow();
  row.id = 'bsc_' + evmPool;
  row.attributes.address = evmPool;
  row.relationships.base_token.data.id = 'bsc_' + evmMint;
  const good = collectScannerPools('bsc', [{ id: 'top-1', label: 'Top', data: { data: [row] } }], NOW);
  assert.equal(good.tokens.length, 1);
  assert.equal(good.tokens[0].mint, evmMint.toLowerCase());
  assert.equal(good.tokens[0].pool, evmPool.toLowerCase());
  for (const invalidMint of [evmPool, '0x' + '0'.repeat(40), '0x' + 'e'.repeat(40)]) {
    const bad = structuredClone(row);
    bad.relationships.base_token.data.id = 'bsc_' + invalidMint;
    assert.equal(collectScannerPools('bsc', [{ id: 'top-1', label: 'Top', data: { data: [bad] } }], NOW).tokens.length, 0);
  }
});

test('one token uses largest known-liquidity sampled pool and keeps discovery sources without summing volume', () => {
  const result = collectScannerPools('solana', [page([poolRow({ reserve_in_usd: '12000' })]),
    page([poolRow({ reserve_in_usd: '50000', volume_usd: { m5: '9000' } }, mint, otherPool)], 'new-1')], NOW);
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].pool, otherPool);
  assert.equal(result.tokens[0].volume.m5, 9000);
  assert.deepEqual(result.tokens[0].sources, ['trending-1', 'new-1']);
  assert.equal(result.duplicates, 1);
});

test('conflicting base identity quarantines that pool for the entire sample', () => {
  const result = collectScannerPools('solana', [page([poolRow()]), page([poolRow({}, address(4))], 'new-1'),
    page([poolRow()], 'top-1')], NOW);
  assert.equal(result.tokens.length, 0);
});

test('pace compares 5m against prior55m and refuses young, unknown, zero and thin baselines', () => {
  assert.equal(volumePace(token()), 4);
  for (const candidate of [token({ createdAt: NOW - 3599 }), token({ createdAt: null }),
    token({ volume: { m5: 4000, h1: 4000, h24: 100000 } }), token({ volume: { m5: 4000, h1: 3000, h24: 100000 } }),
    token({ volume: { m5: null, h1: 3000, h24: 100000 } }), token({ volume: { m5: 4000, h1: 4999, h24: 100000 } }),
    token({ txns: { m5: { buys: null, sells: 2 }, h1: { buys: 10, sells: 10 } } })]) assert.equal(volumePace(candidate), null);
  assert.equal(scannerSignal(token({ createdAt: NOW - 100 })).label, 'Building baseline');
});

test('focus filters use stated observable criteria, allow overlap and keep unknowns in all', () => {
  assert.equal(scannerFocusMatches(token(), 'expanding'), true);
  assert.equal(scannerFocusMatches(token({ liquidity: 9999 }), 'expanding'), false);
  const pullback = token({ change: { m5: -3, h1: 20, h24: 30 } });
  assert.equal(scannerFocusMatches(pullback, 'expanding'), true); // Expanding volume can be selling.
  assert.equal(scannerSignal(pullback).label, 'Volume up, price down');
  assert.equal(scannerSignal(pullback).tone, 'muted');
  assert.equal(scannerSignal(token()).label, 'Price + volume rising');
  assert.equal(scannerFocusMatches(pullback, 'pullbacks'), true);
  const cooling = token({ volume: { m5: 1000, h1: 30000, h24: 100000 }, change: { m5: -1, h1: -3, h24: 4 } });
  assert.equal(scannerFocusMatches(cooling, 'cooling'), true);
  assert.equal(scannerFocusMatches(token({ createdAt: null }), 'all'), true);
  assert.deepEqual(filterScannerTokens([token(), cooling], { focus: 'cooling' }), [cooling]);
});

test('waking up requires an established pool and positive recent price as well as every volume-mover guard', () => {
  const established = token({ createdAt: NOW - 7 * 86400 });
  assert.equal(scannerFocusMatches(established, 'waking'), true);
  assert.equal(scannerSignal(established).label, 'Waking up');
  assert.equal(scannerSignal(established).tone, 'positive');
  for (const changed of [
    { createdAt: NOW - 7 * 86400 + 1 }, { createdAt: null }, { liquidity: 9999 },
    { volume: { m5: 999, h1: 2000, h24: 100000 } },
    { volume: { m5: 1000, h1: 12000, h24: 100000 } },
    { txns: { m5: { buys: 4, sells: 5 }, h1: { buys: 80, sells: 60 } } },
    { txns: { m5: { buys: null, sells: 10 }, h1: { buys: 80, sells: 60 } } },
    { change: { m5: 0, h1: 12, h24: 30 } }, { change: { m5: null, h1: 12, h24: 30 } },
  ]) assert.equal(scannerFocusMatches({ ...established, ...changed }, 'waking'), false);
  const falling = { ...established, change: { m5: -3, h1: 12, h24: 30 } };
  assert.equal(scannerFocusMatches(falling, 'expanding'), true);
  assert.equal(scannerFocusMatches(falling, 'waking'), false);
  assert.equal(scannerSignal(falling).tone, 'muted');
  assert.deepEqual(filterScannerTokens([token(), established, falling], { focus: 'waking', poolAgeBand: '7d30d' }), [established]);
  assert.match(scannerFocusDetail.waking, /not evidence of multiday dormancy/);
  assert.match(scannerFocusDetail.waking, /Pool age is not token age/);
});

test('hourly pace compares the last hour with the preceding 23 hours using a full, sufficiently populated baseline', () => {
  const established = token({ createdAt: NOW - 86400, volume: { m5: 4000, h1: 10000, h24: 125000 } });
  assert.equal(hourVolumePace(established), 2);
  assert.equal(hourVolumePace({ ...established, volume: { m5: null, h1: 10000, h24: 125000 } }), 2, 'hourly pace does not require an unrelated 5m window');
  for (const changed of [
    { createdAt: NOW - 86399 }, { createdAt: null }, { createdAt: NOW + 1 },
    { volume: { m5: 4000, h1: 10000, h24: null } },
    { volume: { m5: 4000, h1: null, h24: 125000 } },
    { volume: { m5: 4000, h1: 10000, h24: 10000 } },
    { volume: { m5: 4000, h1: 10000, h24: 9000 } },
    { volume: { m5: 4000, h1: 10000, h24: 32999 } },
    { volume: { m5: 4000, h1: 10000, h24: Infinity } },
    { txns: { m5: { buys: 20, sells: 10 }, h1: { buys: null, sells: 10 } } },
    { txns: { m5: { buys: 20, sells: 10 }, h1: { buys: 0, sells: 0 } } },
  ]) assert.equal(hourVolumePace({ ...established, ...changed }), null);
  const zero = { ...established, volume: { m5: 0, h1: 0, h24: 23000 },
    txns: { m5: { buys: 0, sells: 0 }, h1: { buys: 0, sells: 0 } } };
  assert.equal(hourVolumePace(zero), 0);
  assert.equal(hourVolumePace({ ...established, volume: { m5: 1000, h1: 1000, h24: 24000 } }), 1);
  assert.deepEqual(sortScannerTokens([token(), zero, established], 'pace1h'), [established, zero, token()]);
  assert.match(hourVolumePaceDetail, /preceding 23h/);
  assert.match(hourVolumePaceDetail, /multiday dormancy/);
});

test('zero recent activity is observed cooling while thin activity cannot earn an expanding signal', () => {
  const zero = token({ volume: { m5: 0, h1: 20000, h24: 100000 }, change: { m5: 0, h1: 10, h24: 30 },
    txns: { m5: { buys: 0, sells: 0 }, h1: { buys: 50, sells: 50 } } });
  assert.equal(volumePace(zero), 0);
  assert.equal(scannerFocusMatches(zero, 'cooling'), true);
  assert.equal(scannerSignal(zero).label, 'Volume cooling');
  assert.equal(scannerSignal(zero).tone, 'muted');
  const thin = token({ volume: { m5: 999, h1: 2000, h24: 100000 }, txns: { m5: { buys: 3, sells: 2 }, h1: { buys: 10, sells: 10 } } });
  assert.ok(volumePace(thin) > 1.5);
  assert.equal(scannerFocusMatches(thin, 'expanding'), false);
});

test('search matches loaded name, symbol and CA, and minimum liquidity is an explicit filter', () => {
  for (const query of ['exam', 'ex', mint.slice(0, 7)]) assert.equal(filterScannerTokens([token()], { query }).length, 1);
  assert.equal(filterScannerTokens([token()], { query: 'missing' }).length, 0);
  assert.equal(filterScannerTokens([token()], { minLiquidity: 50000 }).length, 0);
  assert.equal(filterScannerTokens([token({ liquidity: null })], { minLiquidity: 0 }).length, 1);
});

test('sorts put missing values last without mutating input and respect the selected cap basis', () => {
  const a = token({ marketCap: null, fdv: 10000000 }), b = token({ marketCap: 1000000, fdv: 100000 });
  const rows = [a, b];
  assert.deepEqual(sortScannerTokens(rows, 'cap'), [b, a]);
  assert.deepEqual(sortScannerTokens(rows, 'cap', 'fdv'), [a, b]);
  assert.deepEqual(rows, [a, b]);
});

test('DEX enrichment requires exact chain, pool and base mint and never changes Gecko market windows', () => {
  const row = token({ marketCap: null, volume: { m5: null, h1: 5000, h24: 10000 } });
  const pair = { chainId: 'solana', pairAddress: pool, baseToken: { address: mint }, marketCap: 750000,
    fdv: 9000000, volume: { m5: 10000, h1: 200000 }, liquidity: { usd: 1000000 } };
  const enriched = enrichScannerCaps([row], { pairs: [pair] })[0];
  assert.equal(enriched.marketCap, 750000);
  assert.equal(enriched.marketCapSource, 'DEX Screener');
  assert.deepEqual(enriched.volume, row.volume);
  assert.equal(enriched.liquidity, row.liquidity);
  assert.equal(volumePace(enriched), null);
  for (const invalid of [{ ...pair, chainId: 'bsc' }, { ...pair, pairAddress: otherPool },
    { ...pair, baseToken: { address: address(4) } }, { ...pair, marketCap: null }]) {
    assert.equal(enrichScannerCaps([row], { pairs: [invalid] })[0].marketCap, null);
  }
  assert.equal(enrichScannerCaps([row], { pairs: [pair, pair] })[0].marketCap, null);
  const missingDay = token({ createdAt: NOW - 30 * 86400, marketCap: null, volume: { m5: 4000, h1: 5000, h24: null } });
  const capOnly = enrichScannerCaps([missingDay], { pairs: [{ ...pair, volume: { m5: 1000, h1: 10000, h24: 125000 } }] })[0];
  assert.equal(capOnly.volume.h24, null);
  assert.equal(hourVolumePace(capOnly), null, 'an hourly baseline must never be completed from a different provider');
});

test('partial provider failures remain visible and cached feeds preserve the original observation time', async () => {
  let calls = 0, now = NOW * 1000;
  const get = async url => { calls++; if (url.includes('new_pools')) return json({ error: true }, 429); return json(page([poolRow()]).data); };
  const load = createScannerLoader(get, () => now);
  const first = await load('solana');
  assert.equal(calls, 5);
  assert.equal(first.partial, true);
  assert.equal(first.sources.filter(source => source.status === 'failed').length, 1);
  now += 30000;
  assert.equal((await load('solana')).checkedAt, NOW);
  assert.equal(calls, 5);
  now += 31000;
  assert.equal((await load('solana')).checkedAt, NOW + 61);
  assert.equal(calls, 10);
});

test('the same five discovery requests include two trending pages, two top pages and one new-pool page', async () => {
  const calls = [];
  const load = createScannerLoader(async (url, options) => {
    calls.push(new URL(url));
    assert.equal(options.redirect, 'manual', 'Cloudflare Workers supports manual, not error, redirect mode');
    return json(page([poolRow({ pool_created_at: new Date((NOW - 60 * 86400) * 1000).toISOString() })]).data);
  }, () => NOW * 1000);
  const result = await load('solana');
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.filter(url => url.pathname.endsWith('/trending_pools')).map(url => url.searchParams.get('page')).sort(), ['1', '2']);
  assert.deepEqual(calls.filter(url => url.pathname.endsWith('/pools')).map(url => url.searchParams.get('page')).sort(), ['1', '2']);
  assert.deepEqual(calls.filter(url => url.pathname.endsWith('/new_pools')).map(url => url.searchParams.get('page')), ['1']);
  assert.equal(result.tokens.length, 1);
  assert.equal(poolAgeSeconds(result.tokens[0]), 60 * 86400);
  assert.ok(result.tokens[0].sources.includes('top-2'));
  assert.equal(scannerFocusMatches(result.tokens[0], 'waking'), true);
});

test('manual redirects are rejected without following a new destination and are disclosed as source failures', async () => {
  const calls = [];
  const load = createScannerLoader(async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    if (url.includes('new_pools')) return new Response(null, { status: 302, headers: { Location: 'https://redirected.example.invalid/data' } });
    return json(page([poolRow()]).data);
  }, () => NOW * 1000);
  const result = await load('solana');
  assert.equal(result.partial, true);
  assert.equal(result.sources.find(source => source.id === 'new-1').status, 'failed');
  assert.equal(result.tokens.length, 1);
  assert.equal(calls.length, 6);
  assert.equal(calls.some(url => url.includes('redirected.example.invalid')), false);
  const redirected = createScannerLoader(async (_url, options) => {
    assert.equal(options.redirect, 'manual');
    return new Response(null, { status: 307, headers: { Location: 'https://redirected.example.invalid/data' } });
  }, () => NOW * 1000);
  await assert.rejects(redirected('solana'), /temporarily unavailable/);
});

test('all failed providers reject instead of fabricating an empty successful sample', async () => {
  const load = createScannerLoader(async () => json({}, 503), () => NOW * 1000);
  await assert.rejects(load('solana'), /temporarily unavailable/);
});

test('one aborted caller cannot cancel another shared request or stamp cached data fresh', async () => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const load = createScannerLoader(async () => { calls++; await gate; return json(page([poolRow()]).data); }, () => NOW * 1000);
  const controller = new AbortController();
  const cancelled = load('solana', controller.signal), retained = load('solana');
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  release();
  assert.equal((await retained).tokens.length, 1);
  assert.equal(calls, 5);
  assert.equal((await load('solana')).checkedAt, NOW);
  assert.equal(calls, 5);
});

test('submitted search performs one bounded discovery call and preserves query case for Solana addresses', async () => {
  const calls = [];
  const load = createScannerLoader(async url => { calls.push(url); return json(page([poolRow()]).data); }, () => NOW * 1000);
  const result = await load('solana', undefined, mint);
  assert.equal(calls.length, 1);
  assert.equal(result.query, mint);
  assert.equal(new URL(calls[0]).pathname, '/api/v2/search/pools');
  assert.equal(new URL(calls[0]).searchParams.get('network'), 'solana');
  await load('solana', undefined, mint.toLowerCase());
  assert.equal(calls.length, 2);
});

test('default loader resolves fetch inside the request context rather than capturing the module initialization transport', async () => {
  const load = createScannerLoader(undefined, () => NOW * 1000);
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return json(page([poolRow()]).data); };
  try { assert.equal((await load('solana')).tokens.length, 1); assert.equal(calls, 5); }
  finally { globalThis.fetch = original; }
});

test('DEX search recovery preserves one complete provider snapshot, valuation provenance and pool age', () => {
  const result = collectDexScannerSearch('solana', { pairs: [dexPair()] }, NOW, 'EX');
  assert.deepEqual(result.sources, [{ id: 'dex-search', label: 'DEX Screener token search', status: 'ok', count: 1 }]);
  assert.equal(result.limited, true);
  assert.equal(result.query, 'EX');
  assert.equal(result.marketCapEnrichment, 'not-needed');
  const row = result.tokens[0];
  assert.equal(row.mint, mint);
  assert.equal(row.pool, pool);
  assert.equal(row.checkedAt, NOW);
  assert.equal(row.createdAt, NOW - 90 * 86400);
  assert.equal(row.marketCap, 750000);
  assert.equal(row.fdv, 900000);
  assert.equal(row.marketCapSource, 'DEX Screener');
  assert.equal(row.marketCapSourceUrl, 'https://dexscreener.com/solana/' + pool);
  assert.equal(row.sourceUrl, row.marketCapSourceUrl);
  assert.deepEqual(row.sources, ['dex-search']);
  assert.equal(row.priceUsd, .02);
  assert.equal(row.liquidity, 40000);
  assert.deepEqual(row.volume, { m5: 3000, h1: 14000, h24: 175000 });
  assert.deepEqual(row.change, { m5: 2, h1: -4, h24: 18 });
  assert.deepEqual(row.txns, { m5: { buys: 12, sells: 3 }, h1: { buys: 70, sells: 22 }, h24: { buys: null, sells: null } });
  assert.equal(volumePace(row), 3);
  assert.equal(hourVolumePace(row), 2);
  assert.equal(poolAgeSeconds(row), 90 * 86400);
});

test('DEX search keeps missing or malformed metrics unknown and never promotes FDV to market cap', () => {
  const result = collectDexScannerSearch('solana', { pairs: [dexPair({ priceUsd: '', marketCap: null, fdv: '950000',
    liquidity: { usd: -1 }, volume: { m5: 0, h1: -20, h24: 'bad' }, priceChange: { m5: -3, h1: Infinity },
    txns: { m5: { buys: 1.5, sells: -1 }, h1: { buys: Number.MAX_SAFE_INTEGER + 1, sells: 0 } },
    pairCreatedAt: (NOW + 1) * 1000, info: { imageUrl: 'javascript:alert(1)' }, url: 'https://wrong.example/pool' })] }, NOW, 'EX');
  const row = result.tokens[0];
  assert.equal(row.marketCap, null);
  assert.equal(row.marketCapSource, undefined);
  assert.equal(row.marketCapSourceUrl, undefined);
  assert.equal(row.fdv, 950000);
  assert.equal(row.priceUsd, null);
  assert.equal(row.liquidity, null);
  assert.deepEqual(row.volume, { m5: 0, h1: null, h24: null });
  assert.deepEqual(row.change, { m5: -3, h1: null, h24: null });
  assert.deepEqual(row.txns, { m5: { buys: null, sells: null }, h1: { buys: null, sells: 0 }, h24: { buys: null, sells: null } });
  assert.equal(row.createdAt, null);
  assert.equal(row.icon, undefined);
  assert.equal(row.sourceUrl, 'https://dexscreener.com/solana/' + pool);
  assert.equal(volumePace(row), null);
  assert.equal(filterScannerTokens([row], { capBand: '100k1m' }).length, 0);
  assert.equal(filterScannerTokens([row], { capBand: '100k1m', capBasis: 'fdv' }).length, 1);
  for (const value of [null, {}, { pairs: null }, [], { pairs: 'bad' }]) {
    assert.equal(collectDexScannerSearch('solana', value, NOW, 'EX'), null);
  }
  assert.equal(collectDexScannerSearch('robinhood', { pairs: [dexPair()] }, NOW, 'EX'), null);
});

test('DEX contract recovery requires the requested base mint on the selected network, never the quote token', () => {
  const quoteOnly = dexPair({ pairAddress: otherPool, baseToken: { address: address(4), symbol: 'OTHER' }, quoteToken: { address: mint }, marketCap: 1e12 });
  const rejected = [quoteOnly, dexPair({ chainId: 'bsc' }), dexPair({ pairAddress: mint }),
    dexPair({ baseToken: { address: 'So11111111111111111111111111111111111111112' } }),
    dexPair({ pairAddress: 'A'.repeat(32) }), dexPair({ baseToken: { address: 'z'.repeat(44) } })];
  for (const pair of rejected) assert.equal(collectDexScannerSearch('solana', [pair], NOW, mint).tokens.length, 0);
  const result = collectDexScannerSearch('solana', [quoteOnly, dexPair()], NOW, mint);
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].marketCap, 750000);
  assert.equal(result.tokens[0].mint, mint);
  assert.equal(collectDexScannerSearch('solana', { pairs: [dexPair()] }, NOW, mint), null, 'contract endpoint must return the documented array');

  const evmMint = '0x' + 'A'.repeat(40), evmPool = '0x' + 'B'.repeat(40);
  const evm = collectDexScannerSearch('bsc', [dexPair({ chainId: 'bsc', pairAddress: evmPool, baseToken: { address: evmMint } })], NOW, evmMint.toLowerCase());
  assert.equal(evm.tokens.length, 1);
  assert.equal(evm.tokens[0].mint, evmMint.toLowerCase());
  assert.equal(evm.tokens[0].pool, evmPool.toLowerCase());
  assert.equal(evm.tokens[0].sourceUrl, 'https://dexscreener.com/bsc/' + evmPool.toLowerCase());
});

test('DEX search deduplicates coherent pool snapshots and quarantines conflicting base identity', () => {
  const richest = dexPair({ pairAddress: otherPool, liquidity: { usd: 60000 }, volume: { m5: 100, h1: 2000 }, marketCap: null });
  const result = collectDexScannerSearch('solana', { pairs: [dexPair(), dexPair(), richest] }, NOW, 'EX');
  assert.equal(result.tokens.length, 1);
  assert.equal(result.poolsScanned, 3);
  assert.equal(result.duplicates, 2);
  assert.equal(result.tokens[0].pool, otherPool);
  assert.deepEqual(result.tokens[0].volume, { m5: 100, h1: 2000, h24: null });
  assert.equal(result.tokens[0].marketCap, null, 'do not fill selected-pool gaps with another pool');
  const conflict = dexPair({ baseToken: { address: address(4) } });
  assert.equal(collectDexScannerSearch('solana', { pairs: [dexPair(), conflict, dexPair()] }, NOW, 'EX').tokens.length, 0);
  assert.equal(collectDexScannerSearch('solana', [dexPair(), conflict, dexPair()], NOW, mint).tokens.length, 0);
});

test('failed Gecko name search recovers through one bounded DEX search with failed source and fresh snapshot retained', async () => {
  for (const failure of [429, 503, 'malformed']) {
    const calls = [];
    let now = NOW * 1000;
    const load = createScannerLoader(async (url, options) => {
      calls.push(url);
      assert.equal(options.redirect, 'manual');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.referrerPolicy, 'no-referrer');
      assert.ok(options.signal instanceof AbortSignal);
      if (url.startsWith('https://api.geckoterminal.com/')) {
        now += 8000;
        return json({}, failure === 'malformed' ? 200 : failure);
      }
      assert.equal(options.headers.accept, 'application/json');
      assert.equal(new URL(url).origin, 'https://api.dexscreener.com');
      assert.equal(new URL(url).pathname, '/latest/dex/search');
      assert.equal(new URL(url).searchParams.get('q'), 'EX & sample');
      now += 1000;
      return json({ pairs: [dexPair({ marketCap: null })] });
    }, () => now);
    const result = await load('solana', undefined, 'EX & sample');
    const geckoAttempts = failure === 503 ? 2 : 1;
    assert.equal(calls.length, geckoAttempts + 1, 'one recovery call after at most one failed-page retry');
    assert.equal(result.checkedAt, NOW + geckoAttempts * 8 + 1);
    assert.equal(result.tokens[0].checkedAt, NOW + geckoAttempts * 8 + 1);
    assert.equal(result.partial, true);
    assert.equal(result.limited, true);
    assert.deepEqual(result.sources.map(source => [source.id, source.status]), [['search-1', 'failed'], ['dex-search', 'ok']]);
    assert.equal(result.tokens[0].marketCap, null);
    assert.equal(result.tokens[0].volume.m5, 3000);
    now += 30000;
    assert.equal((await load('solana', undefined, 'EX & sample')).checkedAt, NOW + geckoAttempts * 8 + 1);
    assert.equal(calls.length, geckoAttempts + 1);
  }
});

test('contract recovery calls the documented network token-pairs endpoint and rejects unrelated bases', async () => {
  for (const network of ['solana', 'bsc']) {
    const requested = network === 'solana' ? mint : '0x' + 'A'.repeat(40);
    const selectedPool = network === 'solana' ? pool : '0x' + 'B'.repeat(40);
    const calls = [];
    const load = createScannerLoader(async url => {
      calls.push(url);
      if (url.startsWith('https://api.geckoterminal.com/')) return json({}, 503);
      const normalized = network === 'solana' ? requested : requested.toLowerCase();
      assert.equal(url, 'https://api.dexscreener.com/token-pairs/v1/' + network + '/' + normalized);
      return json([dexPair({ chainId: network, pairAddress: selectedPool, baseToken: { address: requested } })]);
    }, () => NOW * 1000);
    const result = await load(network, undefined, requested);
    assert.equal(calls.length, 3);
    assert.equal(result.tokens.length, 1);
    assert.equal(result.query, requested);
  }
});

test('search recovery preserves valid empty results and broad discovery only attempts the bounded profile path', async () => {
  const calls = [];
  const empty = createScannerLoader(async url => { calls.push(url); return json({ data: [] }); }, () => NOW * 1000);
  const result = await empty('solana', undefined, 'missing');
  assert.equal(result.tokens.length, 0);
  assert.equal(result.partial, false);
  assert.equal(calls.length, 1);
  assert.equal(calls.some(url => url.includes('dexscreener')), false);
  for (const [network, query, geckoCount, profileExpected] of [
    ['solana', undefined, 10, true], ['bsc', undefined, 4, true],
    ['robinhood', 'EX', 2, false], ['robinhood', undefined, 4, false],
  ]) {
    const failedCalls = [];
    const failed = createScannerLoader(async url => { failedCalls.push(url); return json({}, 503); }, () => NOW * 1000);
    await assert.rejects(failed(network, undefined, query), /temporarily unavailable/);
    const geckoCalls = failedCalls.filter(url => new URL(url).origin === 'https://api.geckoterminal.com');
    const otherCalls = failedCalls.filter(url => new URL(url).origin !== 'https://api.geckoterminal.com');
    assert.equal(geckoCalls.length, geckoCount);
    assert.deepEqual(otherCalls, profileExpected ? ['https://api.dexscreener.com/token-profiles/latest/v1'] : [],
      'failed discovery may retry each Gecko page once and read one profile page, never symbol/contract search or a batch after failure');
    assert.equal(failedCalls.some(url => /\/latest\/dex\/search|\/token-pairs\/v1\//.test(new URL(url).pathname)), false);
  }
});

test('failed or unusable DEX recovery preserves the original Gecko 429 cooldown without more attempts', async () => {
  for (const fallback of [() => json({}, 503), () => json({}, 429), () => json({}), () => json({ pairs: [] }),
    () => json({ pairs: [dexPair({ chainId: 'bsc' })] }),
    () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/data' } })]) {
    const calls = [];
    const load = createScannerLoader(async url => {
      calls.push(url);
      return url.startsWith('https://api.geckoterminal.com/')
        ? new Response('{}', { status: 429, headers: { 'Retry-After': '71' } }) : fallback();
    }, () => NOW * 1000);
    await assert.rejects(load('solana', undefined, 'EX'), error => error instanceof ProviderRateLimitError && error.retryAfterSeconds === 71);
    assert.equal(calls.length, 2);
  }
});

test('DEX recovery requests retain the 8-second timeout and propagate the primary failure on timeout', async t => {
  const controls = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 8000);
    const control = new AbortController();
    controls.push(control);
    return control.signal;
  });
  let calls = 0;
  const load = createScannerLoader(async (url, options) => {
    calls++;
    if (url.startsWith('https://api.geckoterminal.com/')) return new Response('{}', { status: 429, headers: { 'Retry-After': '27' } });
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      queueMicrotask(() => controls.at(-1).abort(new DOMException('Timed out', 'TimeoutError')));
    });
  }, () => NOW * 1000);
  await assert.rejects(load('solana', undefined, 'EX'), error => error instanceof ProviderRateLimitError && error.retryAfterSeconds === 27);
  assert.equal(calls, 2);
  assert.equal(controls.length, 2);
});

test('one cancelled search waiter cannot abort shared DEX recovery or restamp the cached observation', async () => {
  let release, started, calls = 0, now = NOW * 1000;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const load = createScannerLoader(async url => {
    calls++;
    if (url.startsWith('https://api.geckoterminal.com/')) return json({}, 503);
    started(); await gate;
    return json({ pairs: [dexPair()] });
  }, () => now);
  const controller = new AbortController();
  const cancelled = load('solana', controller.signal, 'EX'), retained = load('solana', undefined, 'EX');
  await entered;
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  now += 5000;
  release();
  const result = await retained;
  assert.equal(result.tokens.length, 1);
  assert.equal(result.checkedAt, NOW + 5);
  now += 15000;
  assert.equal((await load('solana', undefined, 'EX')).checkedAt, NOW + 5);
  assert.equal(calls, 3);
});

test('browser search retains the server provider cooldown without retrying the same provider directly', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return new Response('{}', { status: 429, headers: { 'Retry-After': '43' } });
  });
  await assert.rejects(fetchScannerSearch('solana', 'EX', new AbortController().signal),
    error => error instanceof ProviderRateLimitError && error.retryAfterSeconds === 43);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^\/api\/token-scanner\?/);
});

test('BNB and Robinhood start with bounded exact-chain trending and top feeds', async () => {
  for (const network of ['bsc', 'robinhood']) {
    const calls = [], token = '0x'+'a'.repeat(40), pool = '0x' + 'b'.repeat(network === 'robinhood' ? 64 : 40);
    const exact = poolRow({}, token, pool);
    exact.id = network+'_'+pool;
    exact.relationships.base_token.data.id = network+'_'+token;
    const load = createScannerLoader(async url => {
      const parsed = new URL(url);
      if (parsed.origin !== 'https://api.geckoterminal.com') return json({pairs:[]});
      calls.push(parsed.pathname);
      return parsed.pathname.endsWith('/trending_pools') ? json({},429) : json({data:[exact]});
    }, () => NOW*1000);
    const result = await load(network);
    assert.deepEqual(calls, ['/api/v2/networks/'+network+'/trending_pools','/api/v2/networks/'+network+'/pools']);
    assert.deepEqual(result.tokens.map(row => [row.network,row.pool]), [[network,pool]]);
    assert.equal(result.partial,true);
  }
});

test('market activity uses one exact pool and one reporting window for trades, wallets, and turnover', () => {
  const input = token({txns:{
    m5:{buys:3,sells:1,buyers:2,sellers:1}, h1:{buys:20,sells:20,buyers:8,sellers:11},
    h24:{buys:0,sells:0,buyers:0,sellers:0}
  }});
  const hour = poolMarketRow(input,'h1');
  assert.deepEqual([hour.buys,hour.sells,hour.buyers,hour.sellers,hour.buyShare], [20,20,8,11,50]);
  assert.equal(hour.turnover,input.volume.h1/input.liquidity);
  assert.equal(hour.observedAt,input.checkedAt);
  assert.ok(hour.href.includes('pool='+input.pool) && hour.href.endsWith('window=h1'));
  assert.equal(poolMarketRow(input,'m5').buyShare,75);
  const quiet = poolMarketRow(input,'h24');
  assert.equal(quiet.buyers,0);
  assert.equal(quiet.buyShare,undefined);
  const missing = poolMarketRow(token({txns:{m5:{buys:12,sells:5},h1:{buys:200,sells:35}},liquidity:0}),'h24');
  for(const key of ['buys','sells','buyers','sellers','buyShare','turnover'])assert.equal(missing[key],undefined,key);
});

test('provider wallet counts stay distinct from trade counts and reject inconsistent counts', () => {
  const input = feed(poolRow({transactions:{
    m5:{buys:30,sells:20,buyers:4,sellers:14},
    h1:{buys:40,sells:25,buyers:41,sellers:-1}
  }})).tokens[0];
  assert.deepEqual(input.txns.m5,{buys:30,sells:20,buyers:4,sellers:14});
  assert.deepEqual(input.txns.h1,{buys:40,sells:25});
});

test('paid buy and sell share sorts rank only reported counts and preserve zeros', () => {
  const items = [[9,1],[1,9],[0,0],[null,5]].map(([buys,sells],i)=>
    token({mint:String(i),txns:{m5:{buys,sells}}}));
  assert.deepEqual(sortScannerTokens(items,'buyShare').map(t=>t.mint),['0','1','2','3']);
  assert.deepEqual(sortScannerTokens(items,'sellShare').map(t=>t.mint),['1','0','2','3']);
});
