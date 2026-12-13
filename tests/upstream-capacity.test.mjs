import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { withUpstreamLane } from '../lib/market-request-context.ts';
import {
  UPSTREAM_POOLS, activeUpstreamLane, createGeckoTransport, createUpstreamBudget, upstreamLaneForUrl,
} from '../lib/proof/gecko-transport.mjs';
import { buildHealth, publicHealthBody } from '../lib/proof/health-check.mjs';
import { createMintMarketCache, fetchMintMarket } from '../lib/proof/mint-market-snapshot.mjs';
import { identityFigures } from '../lib/proof/token-page.mjs';
import { rateLimitedPrices, readPrices } from '../lib/proof/wallet-health-read.mjs';
import { walletHeroTone } from '../lib/proof/wallet-sections.mjs';

const mint = 'Ab7qr3b7pTrwYGpfYFQTp149Y5wTButKCmJxNxjtpump';
const wallet = '6tZT9AUcQn4iHMH79YZEXSy55kDLQ4VbA3PMtfLVNsFX';
const checkedAt = '2026-12-06T00:00:00.000Z';
const root = 'https://api.geckoterminal.com/api/v2';

function tinyBudget() {
  return createUpstreamBudget({ health: 1, core: 1, nonCore: 1 });
}

test('core paths keep a reserved share and health keeps its own slice', () => {
  assert.equal(UPSTREAM_POOLS.health + UPSTREAM_POOLS.core + UPSTREAM_POOLS.nonCore, 24);
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/health'), 'health');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/health/'), 'health');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/t/' + mint), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/t/' + mint + '/'), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/public-alpha?mint=' + mint), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/public-alpha/'), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/?mint=' + mint), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/wallet'), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/wallet/'), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/wallet-health?address=' + wallet), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/wallet-health/'), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/mint-market-snapshot?mint=' + mint), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/mint-market-snapshot/'), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/mint-quick-check?mint=' + mint), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/token-info?mint=' + mint), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/holders?mint=' + mint), 'core');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/wallet-health?id=abc'), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/wallet-health/?id=abc'), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/share-card?mint=' + mint), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/share-card/'), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/receipt/' + mint), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/receipt/' + mint + '/'), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/verdict-receipt?mint=' + mint), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/verdict-receipt/'), 'nonCore');
  assert.equal(upstreamLaneForUrl('https://proofoftouch.com/api/token-scanner/'), 'nonCore');
  assert.equal(activeUpstreamLane(), 'nonCore');
});

test('one fetchMintMarket call occupies one core slot and releases it on success and failure', async () => {
  const budget = createUpstreamBudget({ health: 1, core: 4, nonCore: 2 });
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  let during = 0;
  let markReady;
  const ready = new Promise(resolve => { markReady = resolve; });
  const get = createGeckoTransport({
    budget,
    fetch: async () => {
      during = budget.inflight('core');
      markReady();
      await gate;
      return Response.json({ data: [] });
    },
  });
  const pending = withUpstreamLane('core', () => fetchMintMarket(mint, get, () => Date.parse(checkedAt), { budget, sleep: async () => {} }));
  await ready;
  assert.equal(during, 1);
  assert.equal(budget.inflight('core'), 1);
  releaseGate();
  await pending;
  assert.equal(budget.inflight('core'), 0);

  let peak = 0;
  const failing = createGeckoTransport({
    budget,
    fetch: async () => {
      peak = Math.max(peak, budget.inflight('core'));
      throw new Error('upstream down');
    },
  });
  const failed = await withUpstreamLane('core', () => fetchMintMarket(mint, failing, () => Date.parse(checkedAt), { budget, sleep: async () => {} }));
  assert.equal(peak, 1);
  assert.equal(budget.inflight('core'), 0);
  assert.notEqual(failed.kind, 'market');
});

test('saturating the non-core pool still lets health and core requests through', async () => {
  const budget = tinyBudget();
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  const get = createGeckoTransport({
    budget,
    fetch: async url => {
      if (String(url).includes('/hold')) await gate;
      return Response.json({ ok: true });
    },
  });
  await withUpstreamLane('nonCore', async () => {
    const held = get(root + '/networks/solana/pools/hold');
    const blocked = await get(root + '/networks/solana/pools/next');
    assert.equal(blocked.status, 429);
    const core = await withUpstreamLane('core', () => get(root + '/networks/solana/pools/core'));
    const healthRead = await withUpstreamLane('health', () => get(root + '/networks/solana/dexes'));
    assert.equal(core.status, 200);
    assert.equal(healthRead.status, 200);
    assert.deepEqual(await core.json(), { ok: true });

    let probes = 0;
    const healthBody = await withUpstreamLane('health', () => buildHealth({
      budget,
      env: {},
      now: () => Date.parse(checkedAt),
      store: { first: async () => ({ ok: 1 }) },
      fetchImpl: async url => {
        probes += 1;
        if (String(url).includes('solana.com')) return Response.json({ jsonrpc: '2.0', result: 1 });
        return new Response('{}', { status: 200 });
      },
    }));
    assert.ok(probes > 0, 'a full non-core pool does not skip health probes');
    const pub = publicHealthBody(healthBody);
    assert.deepEqual(Object.keys(pub), ['status', 'degradedBy', 'checks', 'coingeckoWalletBalances']);
    assert.equal(typeof pub.coingeckoWalletBalances.state, 'string');
    assert.ok(pub.coingeckoWalletBalances.status === null || Number.isInteger(pub.coingeckoWalletBalances.status));

    let marketCalls = 0;
    const market = await withUpstreamLane('core', () => fetchMintMarket(mint, async () => {
      marketCalls += 1;
      return Response.json({ data: [] });
    }, () => Date.parse(checkedAt), { budget, sleep: async () => {} }));
    assert.ok(marketCalls > 0);
    assert.notEqual(market.kind, 'partial');
    releaseGate();
    assert.equal((await held).status, 200);
  });
});

test('an exhausted core budget yields labelled partials with no numeric figure', async () => {
  const budget = tinyBudget();
  let loads = 0;
  const cache = createMintMarketCache(() => Date.parse(checkedAt), budget);
  const primed = await withUpstreamLane('core', () => cache(mint, async () => {
    loads += 1;
    return { kind: 'market', mint, priceUsd: 9.5, source: 'CoinGecko' };
  }));
  assert.equal(primed.priceUsd, 9.5);
  const held = budget.claim('core');
  assert.ok(held);
  let marketCalls = 0;
  const market = await withUpstreamLane('core', () => fetchMintMarket(mint, async () => {
    marketCalls += 1;
    return Response.json({ data: [{ attributes: { base_token_price_usd: '9.99', reserve_in_usd: '100' } }] });
  }, () => Date.parse(checkedAt), { budget, sleep: async () => {} }));
  assert.equal(marketCalls, 0);
  assert.equal(market.kind, 'partial');
  assert.match(market.partials.map(row => row.label).join(' '), /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(market.partials.map(row => row.label).join(' '), /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.equal(JSON.stringify(market).includes('$'), false);
  assert.equal(market.priceUsd, undefined);
  assert.equal(market.identity, undefined);

  const figures = identityFigures({ mint, partials: market.partials });
  assert.equal(figures.some(row => row.readStatus === 'rate-limited'), true);
  assert.equal(figures.some(row => row.value.includes('$') || /\d/.test(row.value)), false);

  let priceCalls = 0;
  const prices = await withUpstreamLane('core', () => readPrices(async () => {
    priceCalls += 1;
    return { ok: true, status: 200, json: async () => ({ data: { attributes: { balances: [{ amount: '4', value_usd: '12.5' }] } } }) };
  }, [mint], { budget, now: () => Date.parse(checkedAt), wallet, proKey: 'fixture-not-a-real-key', reservePro: async () => {}, sleep: async () => {} }));
  assert.equal(priceCalls, 0);
  assert.deepEqual(prices.prices, {});
  assert.match(prices.partials.map(row => row.label).join(' '), /CoinGecko wallet balances are rate-limited right now, so this price is not shown/);
  assert.equal(JSON.stringify(prices).includes('$'), false);
  assert.equal(JSON.stringify(prices).includes('12.5'), false);
  assert.equal(walletHeroTone({
    counts: { green: 1, amber: 0, red: 0, grey: 0 }, checked: 1, priceStatus: 'unavailable',
    listingStatus: 'hidden', mintStatus: 'unavailable', airdropStatus: 'unavailable', authorityStatus: 'unavailable',
    coverage: [], delegates: [], authorities: [], partials: prices.partials,
  }), 'idle');

  const cached = await withUpstreamLane('core', () => cache(mint, async () => {
    loads += 1;
    return { kind: 'market', mint, priceUsd: 1, source: 'CoinGecko' };
  }));
  assert.equal(loads, 1);
  assert.equal(cached.kind, 'partial');
  assert.equal(cached.priceUsd, undefined);
  assert.equal(JSON.stringify(cached).includes('9.5'), false);

  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const compile = source => ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`);
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const tokenView = compile(readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  const TokenPage = (await import('data:text/javascript;base64,' + Buffer.from(tokenView).toString('base64'))).default;
  const tokenHtml = renderToStaticMarkup(createElement(TokenPage, {
    mint, name: 'Example', symbol: 'EX', imageUrl: null, initials: 'EX',
    figures, headline: 'Not enough evidence', verdictTone: 'idle', verdictLabel: 'Not checked',
    reasons: [], advice: '', cells: [], apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
    checkedAt,
  }));
  assert.match(tokenHtml, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(tokenHtml, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.match(tokenHtml, /Not checked/);
  assert.equal(tokenHtml.includes('$'), false);

  const walletView = compile(readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])@solana\/web3\.js\1/g, (_, quote) => `from ${quote}${pathToFileURL(require.resolve('@solana/web3.js')).href}${quote}`)
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/from (['"])\.\/wallet-picker\1/g, (_, quote) => `from ${quote}data:text/javascript,${encodeURIComponent('export function openWalletPicker() {}')}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`)
    .replace(/import look from ['"][^'"]+\.module\.css['"];\s*import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) }); const look = styles;');
  const { HoldingQuote, PoolPartialNotes } = await import('data:text/javascript;base64,' + Buffer.from(walletView).toString('base64'));
  const quoteHtml = renderToStaticMarkup(createElement(HoldingQuote, {}));
  const notesHtml = renderToStaticMarkup(createElement(PoolPartialNotes, { partials: rateLimitedPrices(() => Date.parse(checkedAt)).partials }));
  assert.equal(quoteHtml, '');
  assert.match(notesHtml, /CoinGecko wallet balances are rate-limited right now, so this price is not shown/);
  assert.match(notesHtml, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.equal(notesHtml.includes('$'), false);
  held();
});
