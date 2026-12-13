import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { tokenIconUrl, tokenImageAddress } from '../lib/proof/token-metadata.ts';
import { encode58 } from '../lib/proof/core.mjs';

const hook = registerHooks({ resolve(specifier, context, next) {
  return next(['./token-metadata', './market-chart'].includes(specifier) ? specifier + '.ts' : specifier, context);
} });
const { geckoTokenImages, heliusTokenImages } = await import('../lib/proof/token-image-sources.ts');
const { dexPaymentLabel, loadDexTokenDetails, parseDexPayments, parseDexPairs, parseGeckoAbout, parseGeckoPairs } = await import('../lib/proof/dex-token-details.ts');
const { parsePoolChart, marketPoolAddress, loadPoolChart, chartHref, chartEmbedUrl, chartTargetFromSearch } = await import('../lib/proof/market-chart.ts');
hook.deregister();

const mint = 'So11111111111111111111111111111111111111112';
const other = '7aD86TAvoXPBAkt7HxGsz3MG8UBdDUvcVeBLouVcpump';
const image = 'https://images.example.org/token.png';

test('finds metadata artwork by exact address and skips source placeholders', () => {
  const gecko = { data: [
    { type: 'token', attributes: { address: mint, image_url: 'https://assets.geckoterminal.com/missing.png' } },
    { type: 'token', attributes: { address: other, image_url: image } },
  ] };
  assert.deepEqual(geckoTokenImages(gecko, 'solana', new Set([mint])), {});
  assert.deepEqual(geckoTokenImages(gecko, 'solana', new Set([other])), { [other]: [image] });
  const cid = 'bafybeigdyrztuwnjn5uauo3a6ig2gl3onk7qaiu64f3cjxs3keomq22ssq';
  assert.equal(tokenIconUrl('ipfs://ipfs/' + cid + '/logo.png'), 'https://ipfs.io/ipfs/' + cid + '/logo.png');
  assert.equal(tokenIconUrl('https://name:pass@images.example.org/token.png'), undefined);
  const assets = [{ id: mint, content: { files: [{ mime: 'image/png', cdn_uri: image }], links: { image } } }];
  assert.deepEqual(heliusTokenImages(assets, new Set([mint])), { [mint]: [image] });
  assert.deepEqual(heliusTokenImages(assets, new Set([other])), {});
});

test('token and chart identities require supported networks and a decoded 32-byte Solana key', () => {
  assert.equal(tokenImageAddress('solana', mint), mint);
  for (const value of ['A'.repeat(32), 'z'.repeat(44), '1'.repeat(33), '0'.repeat(44)]) {
    assert.equal(tokenImageAddress('solana', value), undefined);
    assert.equal(marketPoolAddress('solana', value), undefined);
    assert.equal(chartTargetFromSearch('?network=solana&pool=' + value), null);
  }
  assert.equal(tokenImageAddress('unsupported', '0x' + 'a'.repeat(40)), undefined);
  assert.equal(marketPoolAddress('unsupported', '0x' + 'b'.repeat(64)), undefined);
});

test('keeps paid profile evidence, paid promotion, missing records, and outages distinct', () => {
  const stamp = 1794888000000;
  const paid = parseDexPayments({ orders: [{ type: 'tokenProfile', status: 'processing', paymentTimestamp: stamp }] });
  assert.equal(dexPaymentLabel(paid), 'Profile paid');
  assert.equal(paid.orders[0].paidAt, stamp);
  assert.equal(paid.orders[0].status, 'processing');
  assert.equal(dexPaymentLabel(parseDexPayments([{ type: 'tokenAd', status: 'approved', paymentTimestamp: stamp / 1000 }])), 'Paid promotion');
  assert.equal(dexPaymentLabel(parseDexPayments([{ type: 'tokenProfile', status: 'approved' }])), 'Profile order listed');
  assert.equal(dexPaymentLabel(parseDexPayments([])), 'No paid order listed');
  assert.equal(dexPaymentLabel(parseDexPayments({ error: 'timeout' })), 'Payment unavailable');
});

test('matches both sides of the pair and avoids attributing another token’s boosts', () => {
  const pair = { chainId: 'solana', pairAddress: other, dexId: 'pumpswap', baseToken: { address: other, symbol: 'OTHER' },
    quoteToken: { address: mint, symbol: 'SOL' }, liquidity: { usd: 2300 }, boosts: { active: 35 } };
  const pairs = parseDexPairs([pair, { ...pair, liquidity: { usd: 1 } }, { ...pair, chainId: 'bsc' }], 'solana', mint);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].liquidity, 2300);
  assert.equal(pairs[0].boosts, null);
  assert.deepEqual(parseDexPairs([pair], 'solana', 'So11111111111111111111111111111111111111111'), []);
});

test('excludes an aggregated About profile that lists a different contract', () => {
  const info = (address, description) => ({ data: { attributes: { address, description, twitter_handle: 'Token' } } });
  assert.deepEqual(parseGeckoAbout(info(mint, 'Community token · CA ' + other), 'solana', mint), { description: '', links: [] });
  assert.deepEqual(parseGeckoAbout(info(other, 'Community token'), 'solana', mint), { description: '', links: [] });
  assert.equal(parseGeckoAbout(info(mint, 'Community token · CA ' + mint), 'solana', mint).links[0].url, 'https://x.com/Token');
});

test('charts the exact pool token and keeps the last reported candle separate from the selected window', () => {
  const now = 1794888000000;
  const seconds = now / 1000;
  const input = { data: { attributes: { ohlcv_list: [
    [seconds - 60, 3, 5, 2, 4, 180],
    [seconds - 120, 3, 1, 2, 4, 30],
    [seconds - 7200, 1, 2, 1, 2, 90],
  ] } }, meta: { base: { address: other, symbol: 'OTHER' }, quote: { address: mint, symbol: 'SOL' } } };
  const target = { network: 'solana', pool: other, mint, name: 'Wrapped Solana' };
  const snapshot = parsePoolChart(input, target, '1H', now);
  assert.deepEqual(snapshot.bars.map(candle => candle.close), [4]);
  assert.equal(snapshot.token.symbol, 'SOL');
  assert.equal(snapshot.pair, 'OTHER / SOL');
  assert.equal(parsePoolChart(input, target, '1H', now + 7200000).last.close, 4);
  assert.equal(parsePoolChart(input, target, '1H', now + 7200000).bars.length, 0);
  assert.throws(() => parsePoolChart(input, { ...target, mint: '11111111111111111111111111111111' }, '1H', now), /different token/);
  for (const meta of [undefined, {}, { base: {}, quote: {} }, { base: { address: 'A'.repeat(32) } }]) {
    assert.throws(() => parsePoolChart({ ...input, meta }, target, '1H', now), /identify the requested token/);
  }
  assert.equal(marketPoolAddress('bsc', '0x' + 'AB'.repeat(32)), '0x' + 'ab'.repeat(32));
});

test('Gecko fallback pair identity cannot point at a different pool or network', () => {
  const row = { type: 'pool', id: 'solana_' + other, attributes: { address: other, reserve_in_usd: '1234' },
    relationships: { base_token: { data: { id: 'solana_' + mint } } } };
  assert.equal(parseGeckoPairs({ data: [row] }, 'solana', mint)[0].liquidity, 1234);
  for (const id of ['bsc_' + other, 'solana_' + mint]) assert.deepEqual(parseGeckoPairs({ data: [{ ...row, id }] }, 'solana', mint), []);
});

test('cached pair details preserve retrieval time and explicit retry refreshes every source', async t => {
  const token = encode58(new Uint8Array(32).fill(25)), pool = encode58(new Uint8Array(32).fill(26));
  let now = 1_794_888_000_000;
  const calls = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(String(url));
    assert.equal(init.redirect, 'manual');
    if (String(url).includes('/token-pairs/')) return Response.json([{ chainId: 'solana', pairAddress: pool,
      baseToken: { address: token, symbol: 'EX' }, quoteToken: { address: mint, symbol: 'SOL' }, liquidity: { usd: 1234 } }]);
    if (String(url).includes('/token-profiles/')) return Response.json([{ chainId: 'solana', tokenAddress: token,
      description: 'Test description', links: [{ url: 'https://example.test', label: 'Website' }] }]);
    return Response.json([]);
  });
  const first = await loadDexTokenDetails('solana', token);
  assert.equal(first.checkedAt, now);
  assert.equal(calls.length, 3);
  now += 30_000;
  const cached = await loadDexTokenDetails('solana', token);
  assert.equal(cached.checkedAt, first.checkedAt);
  assert.equal(calls.length, 3);
  const fresh = await loadDexTokenDetails('solana', token, true);
  assert.equal(fresh.checkedAt, now);
  assert.equal(calls.length, 6);
});

test('chart links survive navigation and price requests use the authenticated Site origin', async t => {
  const target = { network: 'solana', pool: other, mint, name: 'Wrapped SOL' };
  const href = chartHref(target);
  assert.ok(href.startsWith('/?view=chart&'));
  assert.deepEqual(chartTargetFromSearch(new URL(href, 'https://example.test').search), target);
  const heldTarget = { ...target, restrictBuying: true };
  const heldHref = chartHref(heldTarget);
  assert.equal(new URL(heldHref, 'https://example.test').searchParams.get('risk'), 'review');
  assert.deepEqual(chartTargetFromSearch(new URL(heldHref, 'https://example.test').search), heldTarget);
  assert.equal(chartTargetFromSearch('?network=solana&pool=undefined'), null);
  const embedded = new URL(chartEmbedUrl(target));
  assert.equal(embedded.origin, 'https://www.geckoterminal.com');
  assert.equal(embedded.pathname, '/solana/pools/' + other);
  assert.equal(embedded.searchParams.get('embed'), '1');
  const snapshot = { bars: [], pair: 'SOL / USDC', checkedAt: Date.now() };
  let requested;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requested = { url, credentials: options.credentials };
    return Response.json(snapshot);
  });
  assert.deepEqual(await loadPoolChart(target, '6H', new AbortController().signal), snapshot);
  assert.ok(requested.url.startsWith('/api/chart?'));
  assert.equal(new URL(requested.url, 'https://example.test').searchParams.get('range'), '6H');
  assert.equal(requested.credentials, 'same-origin');
});
