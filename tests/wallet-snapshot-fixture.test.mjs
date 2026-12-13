import assert from 'node:assert/strict';
import test from 'node:test';
import { selectMintMarket } from '../lib/proof/mint-market-snapshot.mjs';
import { readPrices } from '../lib/proof/wallet-health-read.mjs';
import { pageBriefing } from '../lib/proof/wallet-health.mjs';
import { mergeWalletPage, shownHoldings } from '../lib/proof/wallet-sections.mjs';

const mint = 'Ks3D1P486W8YPztdqDqDFm24mHhEcMCVNZBPgd1gVqS';
const sol = 'So11111111111111111111111111111111111111112';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const traded = 'SysvarRent111111111111111111111111111111111';
const right = '11111111111111111111111111111112';
const wrong = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const wallet = '6tZT9AUcQn4iHMH79YZEXSy55kDLQ4VbA3PMtfLVNsFX';

const gecko = (address, quote, fields) => ({
  relationships: {
    base_token: { data: { id: 'solana_' + mint } },
    quote_token: { data: { id: 'solana_' + quote } },
  },
  attributes: { address, ...fields },
});

test('a zero-volume pool cannot replace the traded price by about 300x', () => {
  const body = { data: [
    gecko(traded, sol, { reserve_in_usd: '54.57', base_token_price_usd: '0.000001938', volume_usd: { h24: '0.46' }, market_cap_usd: '1937.83' }),
    gecko(right, usdc, { reserve_in_usd: '2812.30', base_token_price_usd: '0.000001984', volume_usd: { h24: '0' }, market_cap_usd: '1984.17' }),
    gecko(wrong, usdc, { reserve_in_usd: '6732.73', base_token_price_usd: '0.000652225', volume_usd: { h24: '0' }, market_cap_usd: '652058.80' }),
  ] };
  const picked = selectMintMarket(body, mint, 'GeckoTerminal');
  assert.equal(picked.pool, right);
  assert.equal(picked.priceUsd, 0.000001984);
  assert.ok(picked.marketCapUsd < 10_000);
  assert.notEqual(picked.pool, wrong);
});

test('Show the rest keeps a grey holding from offset 15', () => {
  const filler = index => ({ mint: 'mint-' + index, tone: 'red', balance: 1 });
  const row = {
    mint, tone: 'grey', balance: 200_000, usdText: '$0.3954', pricesUnread: '',
    note: 'mint controls clear; liquidity not checked',
  };
  const risky = [...Array.from({ length: 15 }, (_, index) => filler(index)), row];
  const first = pageBriefing({ risky, holdings: [], expected: [] }, 0);
  const rest = pageBriefing({ risky, holdings: [], expected: [] }, 15);
  assert.equal(rest.risky.some(item => item.mint === mint), true);
  assert.equal(first.risky.some(item => item.mint === mint), false);
  const merged = mergeWalletPage(first, rest, 15);
  const shown = shownHoldings(merged);
  assert.equal(shown.some(item => item.mint === mint && item.tone === 'grey' && item.usdText === '$0.3954'), true);
  assert.equal(shown.some(item => item.tone === 'red'), false);
});

test('wallet prices stay on CoinGecko Pro and hide backup rate-limit notices', async () => {
  const proKey = 'fixture-not-a-real-key';
  const urls = [];
  const result = await readPrices(async (url, init) => {
    const text = String(url);
    urls.push(text);
    assert.equal(text.includes(proKey), false);
    if (text.includes('pro-api.coingecko.com')) {
      assert.equal(init.headers['x-cg-pro-api-key'], proKey);
      return { ok: false, status: 429, headers: { get: () => null } };
    }
    return { ok: false, status: 429, headers: { get: () => null } };
  }, [mint], {
    now: () => Date.parse('2026-12-12T19:40:00.000Z'),
    wallet,
    proKey,
    reservePro: async () => {},
    budgetMs: 12_000,
    maxCalls: 12,
    sleep: async () => {},
  });
  assert.match(urls[0], /pro-api\.coingecko\.com\/api\/v3\/onchain\/wallets\//);
  assert.equal(urls.some(url => url.includes('api.geckoterminal.com') || url.includes('dexscreener.com')), true);
  const labels = (result.partials || []).map(row => row.label).join(' ');
  assert.equal(/GeckoTerminal|DEX Screener/.test(labels), false);
  assert.match(labels, /CoinGecko/);
});
