import assert from 'node:assert/strict';
import test from 'node:test';
import { COINGECKO_ATTRIBUTION, coinGeckoPanel, discoverEarlyPools, discoveryPlans, panelPieces, poolsFromOnchain, requestUrl, coinGeckoPlan } from '../lib/proof/coingecko-onchain.mjs';

const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const pool = 'So11111111111111111111111111111111111111112';
const now = Date.parse('2026-12-02T12:00:00Z') / 1000;
const created = new Date((now - 2 * 3600) * 1000).toISOString();

function body() {
  return {
    data: [{ id: 'solana_' + pool, type: 'pool', attributes: { address: pool, name: 'USDC / SOL', pool_created_at: created, reserve_in_usd: '1200.4' }, relationships: { base_token: { data: { id: 'solana_' + mint, type: 'token' } } } }],
    included: [{ id: 'solana_' + mint, type: 'token', attributes: { address: mint, name: 'USD Coin', symbol: 'USDC' } }],
  };
}

test('the Analyst plan calls the megafilter, then new and trending pools, and the key stays off the URL', () => {
  const plans = discoveryPlans({ pro: 'analyst-key', demo: 'demo-key' });
  assert.equal(plans[0].tier, 'pro');
  assert.equal(plans[0].requests[0].id, 'megafilter');
  assert.equal(plans[0].requests[0].query.networks, 'solana');
  assert.equal(plans[0].requests[0].query.pool_created_hour_max, '48');
  assert.equal(plans[0].requests[0].query.reserve_in_usd_min, '5000');
  assert.equal(plans[0].requests[0].query.h24_volume_usd_min, '500');
  assert.deepEqual(plans[0].requests.slice(1).map(row => row.id), ['new_pools', 'trending_pools']);
  assert.equal(plans[1].requests.some(row => row.id === 'megafilter'), false);
  const url = requestUrl(coinGeckoPlan({ pro: 'analyst-key' }), plans[0].requests[0]);
  assert.equal(url.origin, 'https://pro-api.coingecko.com');
  assert.equal(url.pathname, '/api/v3/onchain/pools/megafilter');
  assert.equal(url.search.includes('analyst-key'), false);
  const parsed = poolsFromOnchain(body(), now);
  assert.equal(parsed[0].mint, mint);
  assert.equal(parsed[0].symbol, 'USDC');
  assert.equal(Math.round(parsed[0].ageSeconds), 2 * 3600);
});

test('a failed Analyst read falls back to the demo key, then GeckoTerminal, without calling megafilter', async () => {
  const calls = [];
  const result = await discoverEarlyPools({ pro: 'analyst-key', demo: 'demo-key' }, async url => {
    calls.push(url.href);
    if (url.hostname === 'pro-api.coingecko.com') return { ok: false, status: 403, json: async () => ({}) };
    if (url.hostname === 'api.coingecko.com' && url.pathname.endsWith('/new_pools')) return { ok: true, status: 200, json: async () => body() };
    return { ok: false, status: 404, json: async () => ({}) };
  }, now);
  assert.equal(result.tier, 'demo');
  assert.equal(result.attribution, COINGECKO_ATTRIBUTION);
  assert.equal(result.pools[0].mint, mint);
  assert.equal(calls.some(href => href.includes('megafilter') && href.includes('api.coingecko.com') && !href.includes('pro-api')), false);
  assert.equal(calls.some(href => href.includes('geckoterminal')), false);
  const none = discoveryPlans({});
  assert.equal(none.length, 1);
  assert.equal(none[0].tier, 'geckoterminal');
  assert.match(requestUrl(coinGeckoPlan({}), none[0].requests[0]).href, /^https:\/\/api\.geckoterminal\.com\/api\/v2\/networks\/solana\/new_pools/);
});

test('the CoinGecko panel is labelled apart from the verdict and names Analyst-only reads', () => {
  const pieces = panelPieces({
    info: { ok: true, body: { data: { attributes: { name: 'USD Coin', symbol: 'USDC' } } } },
    holders: { ok: true, body: { data: { attributes: { holders: [{ rank: 1, percentage: '12.5' }] } } } },
    trades: { ok: true, body: { data: [{ id: 't1' }, { id: 't2' }] } },
  });
  const panel = coinGeckoPanel({ tier: 'pro', ...pieces });
  assert.equal(panel.attribution, 'Data by CoinGecko API');
  assert.equal(panel.note, '');
  assert.equal(JSON.stringify(panel).includes('does not choose the on-chain verdict'), false);
  assert.match(panel.lines[1].text, /Rank 1 holds 12.5%/);
  assert.match(panel.lines[2].text, /2 recent trades/);
  assert.equal(panel.title, 'CoinGecko');
  const terminal = coinGeckoPanel({ tier: 'geckoterminal', info: pieces.info, holders: { ok: false }, trades: { ok: false } });
  assert.equal(terminal.title, 'GeckoTerminal');
  assert.equal(terminal.attribution, null);
  const demo = coinGeckoPanel({ tier: 'demo', info: pieces.info, holders: { ok: false }, trades: { ok: false } });
  assert.equal(demo.lines.length, 1);
  assert.equal(JSON.stringify(demo).includes('Analyst key'), false);
  assert.equal(coinGeckoPanel({ tier: 'geckoterminal', info: { ok: false }, holders: { ok: false }, trades: { ok: false } }), null);
});
