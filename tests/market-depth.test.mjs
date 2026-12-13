import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DEPTH_WINDOWS, chartAxisLabel, chartUnavailableLine, fetchMarketDepth, parseDepthPools, parseOhlcv, parseTrades, priceChangeClass, sellSummary, trendingFlag } from '../lib/proof/market-depth.mjs';
import { candleChart, lineChart } from '../lib/proof/feed-chart.mjs';
import { mentionSummary } from '../lib/proof/mint-x-mentions.mjs';

const now = 1796274000;

test('the six chart timeframes use live GeckoTerminal candle intervals', async () => {
  assert.deepEqual(Object.keys(DEPTH_WINDOWS), ['1m', '15m', '1hr', '4hr', '24hr', 'w']);
  assert.deepEqual(Object.fromEntries(Object.entries(DEPTH_WINDOWS).map(([key, spec]) => [key, spec.unit + '/' + spec.aggregate])), {
    '1m': 'minute/1',
    '15m': 'minute/15',
    '1hr': 'hour/1',
    '4hr': 'hour/4',
    '24hr': 'day/1',
    'w': 'day/1',
  });
  const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const base = 'C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg';
  for (const key of Object.keys(DEPTH_WINDOWS)) {
    const spec = DEPTH_WINDOWS[key];
    const urls = [];
    const depth = await fetchMarketDepth(mint, undefined, key, {}, async url => {
      urls.push(String(url));
      if (String(url).includes('/ohlcv/')) {
        return json({ data: { attributes: { ohlcv_list: [[1796274000 - 60, 1, 1.2, 0.9, 1.1, 4]] } } });
      }
      if (String(url).includes('/trades')) return json({ data: [] });
      if (String(url).includes('/trending_pools')) return json({ data: [] });
      return json({ data: [poolRow(base, mint, 'base', 100, 1)] });
    }, 1796274000 * 1000);
    const ohlcv = urls.find(url => url.includes('/ohlcv/'));
    assert.ok(ohlcv, key);
    assert.match(ohlcv, new RegExp('/ohlcv/' + spec.unit));
    assert.match(ohlcv, new RegExp('aggregate=' + spec.aggregate));
    assert.match(ohlcv, new RegExp('limit=' + spec.limit));
    assert.equal(Array.isArray(depth.candles) && depth.candles.length > 0, true, key);
  }
  const drawn = candleChart([{ time: 1, open: 1, high: 1.2, low: 0.9, close: 1.1, volume: 3 }], 640, 160);
  assert.equal(drawn.areaBase, 114);
  const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
  assert.match(css, /\.pot-fold--spot\{[^}]*align-items:stretch/);
  assert.match(css, /\.pot-fold--spot \.pot-chartcard\{flex:1 1 0;min-height:0;height:100%/);
  assert.match(css, /\.pot-fold--spot \.pot-chart__svg\{flex:1;min-height:160px;height:100%\}/);
  assert.match(css, /\.pot-chart > svg\.pot-chart__svg\{[^}]*height:160px/);
  assert.match(css, /\.pot-fold--spot \.pot-chart > svg\.pot-chart__svg\{[^}]*height:100%/);
  assert.equal(readFileSync(new URL('../components/mint-quick-check.module.css', import.meta.url), 'utf8').includes('.chartWrap svg{width:100%;height:auto'), false);
  assert.match(readFileSync(new URL('../components/market-depth.tsx', import.meta.url), 'utf8'), /pot-chart__tip/);
  assert.match(readFileSync(new URL('../lib/proof/market-depth.mjs', import.meta.url), 'utf8'), /Object\.hasOwn\(DEPTH_WINDOWS, windowKey\)/);
  const view = readFileSync(new URL('../components/market-depth.tsx', import.meta.url), 'utf8');
  assert.match(view, /\['1m', '15m', '1hr', '4hr', '24hr', 'w'\]/);
  assert.match(view, /useState<\(typeof windows\)\[number\]>\('24hr'\)/);
});

test('ohlcv keeps recorded candles and does not fill a gap', () => {
  const body = { data: { attributes: { ohlcv_list: [
    [1796270400, 0.2314956494606976, 0.23396094853027116, 0.2314956494606976, 0.23396094853027116, 22396.66260979731],
    [1796266800, 0.22, 0.24, 0.21, 0.23, 10],
    [1796260000, 0.2, 0.21, 0.19, 0.2, 5],
  ] } } };
  const candles = parseOhlcv(body, now);
  assert.equal(candles.length, 3);
  assert.equal(candles[1].time - candles[0].time, 6800);
  assert.equal(lineChart(candles.map(row => row.close)).points.includes(','), true);
  assert.equal(parseOhlcv({ data: { attributes: {} } }, now), null);
  const tiny = candleChart([{ time: 1796270400, open: 2e-8, high: 3e-8, low: 1e-8, close: 2e-8, volume: 0 }]);
  assert.equal(tiny.yLabels.some(label => label.text === '$0' || label.text === '$0.000000'), false);
  assert.equal(tiny.yLabels.every(label => label.text.startsWith('$') && !label.text.includes('$0.000000')), true);
  assert.equal(tiny.yLabels.some(label => label.text.includes('₇')), true);
  const series = [1, 2, 3, 4].map((close, index) => ({
    time: 1796270400 + index * 3600, open: close, high: close + 0.2, low: close - 0.1, close, volume: (index + 1) * 10,
  }));
  const drawn = candleChart(series, 640, 200);
  assert.equal(drawn.height, 200);
  assert.equal(drawn.width, 640);
  assert.ok(drawn.xLabels.length <= 4);
  const volTop = drawn.height - 22 - Math.round(drawn.height * 0.22);
  assert.ok(drawn.candles.every(row => row.volY >= volTop - 0.01));
});

test('axis labels keep the date on long windows and trades sort newest first', () => {
  assert.equal(chartAxisLabel('12-03 05:00 UTC', '1m'), '05:00');
  assert.equal(chartAxisLabel('12-03 05:00 UTC', '15m'), '05:00');
  assert.equal(chartAxisLabel('12-03 05:00 UTC', '1hr'), '05:00');
  assert.equal(chartAxisLabel('12-03 05:00 UTC', '4hr'), '12-03 05:00');
  assert.equal(chartAxisLabel('12-03 05:00 UTC', '24hr'), '12-03 05:00');
  assert.equal(chartAxisLabel('12-03 05:00 UTC', 'w'), '12-03 05:00');
  const older = '1'.repeat(64);
  const newer = '2'.repeat(64);
  const trades = parseTrades({ data: [
    { attributes: { kind: 'sell', tx_hash: older, volume_in_usd: '1', block_timestamp: '2026-12-03T01:00:00Z' } },
    { attributes: { kind: 'buy', tx_hash: newer, volume_in_usd: '2', block_timestamp: '2026-12-03T04:00:00Z' } },
  ] });
  assert.equal(trades[0].href.endsWith(newer), true);
  assert.equal(sellSummary(trades).lead, '1 of the last 2 trades was a sell');
  assert.equal(sellSummary([{ kind: 'sell', volumeUsd: 4 }]).lead, 'The last trade was a sell');
  assert.equal(sellSummary([{ kind: 'buy', volumeUsd: 4 }]), null);
  assert.equal(priceChangeClass(0), 'neutral');
  assert.equal(priceChangeClass(0.04), 'neutral');
  assert.equal(priceChangeClass(1.2), 'up');
  assert.equal(priceChangeClass(-2), 'down');
});

test('an empty worth format does not print worth $', () => {
  assert.equal(sellSummary([{ kind: 'sell', volumeUsd: 4 }], () => '').text, 'The last trade was a sell.');
  assert.equal(sellSummary([{ kind: 'sell', volumeUsd: 4 }], () => '$4').text, 'The last trade was a sell, worth $4.');
});

test('trades keep a signature link and trending is a boolean', () => {
  const hash = '1'.repeat(64);
  const trades = parseTrades({ data: [{ attributes: { kind: 'sell', tx_hash: hash, volume_in_usd: '12.5', block_timestamp: '2026-12-03T04:00:00Z' } }] });
  assert.equal(trades[0].href, 'https://solscan.io/tx/' + hash);
  assert.equal(trendingFlag({ data: [{ relationships: { base_token: { data: { id: 'solana_JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' } } } }] }, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'), true);
});

test('depth prefers a base pool, prices the mint, and credits the host that answered', async () => {
  const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const base = 'C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg';
  const quote = 'DTa2dU78o4giffvDbNBavcQcBto9a5roAwiY5d8USDuo';
  const foreign = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const pools = parseDepthPools({ data: [
    poolRow(quote, mint, 'quote', 9000, 2),
    poolRow(base, mint, 'base', 100, 1),
  ] }, mint);
  assert.equal(pools[0].pool, base);
  const hash = '2'.repeat(64);
  const trades = parseTrades({ data: [
    { attributes: { kind: 'buy', tx_hash: hash, volume_in_usd: '3', block_timestamp: '2026-12-03T04:00:00Z', from_token_address: mint, to_token_address: 'So11111111111111111111111111111111111111112' } },
    { attributes: { kind: 'sell', tx_hash: '3'.repeat(64), volume_in_usd: '4', block_timestamp: '2026-12-03T04:00:00Z', from_token_address: 'So11111111111111111111111111111111111111112', to_token_address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' } },
  ] }, mint, 'quote');
  assert.equal(trades.length, 1);
  assert.equal(trades[0].kind, 'sell');
  const urls = [];
  const depth = await fetchMarketDepth(mint, foreign, '1hr', { pro: 'analyst-key' }, async url => {
    urls.push(String(url));
    if (String(url).includes('/pools/') && String(url).includes('/ohlcv/')) {
      return json({ data: { attributes: { ohlcv_list: [[1796270400, 1, 1.1, 0.9, 1, 2]] } } });
    }
    if (String(url).includes('/trades')) return json({ data: [] });
    if (String(url).includes('/trending_pools')) return json({ data: [] });
    return json({ data: [
      poolRow(quote, mint, 'quote', 9000, 2),
      poolRow(base, mint, 'base', 100, 1),
    ] });
  }, 1796274000 * 1000, async () => {});
  assert.equal(depth.pool, base);
  assert.equal(urls.some(url => url.includes('token=' + mint)), true);
  assert.equal(urls.some(url => url.includes(foreign)), false);
  assert.equal(depth.ohlcvAttribution, 'Data by CoinGecko API');
  assert.equal(depth.ohlcvSourceUrl, 'https://www.coingecko.com/en/api');
  const blocked = [];
  const fallback = await fetchMarketDepth(mint, undefined, '1hr', { pro: 'analyst-key' }, async url => {
    if (String(url).includes('pro-api')) {
      blocked.push(String(url));
      return new Response(JSON.stringify({ status: { error_message: 'SECRET_UPSTREAM' } }), { status: 429 });
    }
    if (String(url).includes('/ohlcv/')) return json({ data: { attributes: { ohlcv_list: [[1796270400, 1, 1.1, 0.9, 1, 2]] } } });
    if (String(url).includes('/trades')) return json({ data: [] });
    if (String(url).includes('/trending_pools')) return json({ data: [] });
    return json({ data: [poolRow(base, mint, 'base', 100, 1)] });
  }, 1796274000 * 1000);
  assert.equal(fallback.ohlcvTier, 'geckoterminal');
  assert.equal(fallback.ohlcvAttribution, 'Data by GeckoTerminal');
  assert.equal(JSON.stringify(fallback.blocked).includes('SECRET_UPSTREAM'), false);
  assert.equal(fallback.blocked.every(row => !('message' in row)), true);
  assert.equal(blocked.length, 1);
  const empty = await fetchMarketDepth(mint, undefined, '24hr', {}, async url => {
    if (String(url).includes('/ohlcv/')) return json({ data: { attributes: { ohlcv_list: [] } } });
    if (String(url).includes('/trades')) return json({ data: [] });
    if (String(url).includes('/trending_pools')) return json({ data: [] });
    return json({ data: [poolRow(base, mint, 'base', 100, 1)] });
  }, 1796274000 * 1000);
  assert.equal(empty.candles, undefined);
  assert.equal(empty.chartEmpty, true);
  assert.equal(empty.chartSource, 'GeckoTerminal');
  assert.equal(chartUnavailableLine(empty.chartSource), 'Price chart unavailable: GeckoTerminal returned no candles for this pool.');
  assert.equal(empty.poolsAttribution, 'Data by GeckoTerminal');
  assert.equal(chartUnavailableLine(''), null);
  const view = readFileSync(new URL('../components/market-depth.tsx', import.meta.url), 'utf8');
  assert.match(view, /chartUnavailableLine/);
  assert.doesNotMatch(view, /!chart && depth\.pools/);
});

function poolRow(address, mint, side, liquidity, price) {
  const other = 'So11111111111111111111111111111111111111112';
  return {
    relationships: {
      base_token: { data: { id: 'solana_' + (side === 'base' ? mint : other) } },
      quote_token: { data: { id: 'solana_' + (side === 'quote' ? mint : other) } },
    },
    attributes: { address, reserve_in_usd: String(liquidity), base_token_price_usd: String(price), quote_token_price_usd: String(price + 1), name: side },
  };
}

function json(body) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('mention summary ranks engagement and counts young accounts in the sample', () => {
  const nowMs = Date.parse('2026-12-03T00:00:00Z');
  const summary = mentionSummary([
    { id: '1'.repeat(15), createdAt: '2026-12-02T01:00:00Z', metrics: { likes: 2, reposts: 1 }, author: { followers: 10, joinedAt: '2026-11-01T00:00:00Z' } },
    { id: '2'.repeat(15), createdAt: '2026-12-02T02:00:00Z', metrics: { likes: 9, reposts: 0 }, author: { followers: 5000, joinedAt: '2020-01-01T00:00:00Z' } },
  ], nowMs);
  assert.equal(summary.ranked[0].id, '2'.repeat(15));
  assert.equal(summary.lowFollower.count, 1);
  assert.equal(summary.lowFollower.sample, 2);
  assert.equal(summary.volume.length, 2);
});
