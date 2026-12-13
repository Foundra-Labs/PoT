import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { fetchMintMarket } from '../lib/proof/mint-market-snapshot.mjs';
import { GECKOTERMINAL_CREDIT } from '../lib/proof/token-info.mjs';
import { alignVerdict, identityFigures } from '../lib/proof/token-page.mjs';

const mint = 'Ab7qr3b7pTrwYGpfYFQTp149Y5wTButKCmJxNxjtpump';
const pool = '6ULhXcGMA1azMPX3iTC7Vw6UsC4nsXRDd3dPQeAVxTQe';
const fake = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const checkedAt = '2026-12-04T07:00:00.000Z';

const identity = {
  source: 'GeckoTerminal', checkedAt, pool,
  priceUsd: 0.0000167, liquidityUsd: 9614.7, volume24hUsd: 78858, change24h: -62.88, marketCapUsd: null,
};

test('a young token keeps every live pool figure and hides only the missing one', () => {
  const figures = identityFigures({
    mint, market: null, identity,
    holderCount: 1435, holderEndpoint: '/networks/solana/tokens/' + mint + '/info',
    holderFetchedAt: checkedAt, holderCacheAge: 4, holderCredit: GECKOTERMINAL_CREDIT,
  });
  const byLabel = Object.fromEntries(figures.map(row => [row.label, row]));
  assert.equal(byLabel.Price.credit, GECKOTERMINAL_CREDIT);
  assert.match(byLabel.Price.value, /^\$/);
  assert.equal(byLabel['24h change'].value, '-62.88%');
  assert.equal(byLabel.Liquidity, undefined);
  assert.equal(byLabel['GeckoTerminal pool volume'].value.startsWith('$'), true);
  assert.equal(byLabel['24h volume'], undefined);
  assert.equal(byLabel.Holders.value, '1,435');
  assert.equal(byLabel['Market cap'], undefined);
  assert.equal(JSON.stringify(figures).includes('N/A'), false);
  assert.equal(JSON.stringify(figures).includes('unknown'), false);
  const dex = identityFigures({
    mint,
    market: { source: 'DEX Screener', checkedAt, priceUsd: 1, liquidityUsd: 2, volume24hUsd: 3, change24h: 4, marketCapUsd: 5 },
    identity,
  });
  assert.equal(dex.find(row => row.label === 'Price').credit, GECKOTERMINAL_CREDIT);
  assert.equal(dex.some(row => row.label === 'Market cap'), false);
  const partial = identityFigures({
    mint,
    identity: { ...identity, priceUsd: null, marketCapUsd: 1200, volume24hUsd: null },
    holderCount: 9635874,
  });
  assert.equal(partial.some(row => row.label === 'Price'), false);
  assert.equal(partial.find(row => row.label === '24h change').value, '-62.88%');
  assert.equal(partial.find(row => row.label === 'Market cap').value, '$1.2K');
  assert.equal(partial.some(row => row.label === '24h volume'), false);
  assert.equal(partial.find(row => row.label === 'Holders').value, '9.6M');
});

test('the pools fallback is returned when the verdict pool is empty', async () => {
  const result = await fetchMintMarket(mint, async url => {
    if (String(url).includes('geckoterminal')) {
      return Response.json({ data: [{
        relationships: { base_token: { data: { id: 'solana_' + mint } }, quote_token: { data: { id: 'solana_' + fake } } },
        attributes: {
          address: pool, reserve_in_usd: '9614.7', base_token_price_usd: '0.0000167',
          volume_usd: { h24: '78858' }, price_change_percentage: { h24: '-62.88' },
        },
      }] });
    }
    return Response.json([]);
  }, () => Date.parse(checkedAt));
  assert.equal(result.kind, 'no-pool');
  assert.equal(result.identity.source, 'GeckoTerminal');
  assert.equal(result.identity.priceUsd, 0.0000167);
  assert.equal(result.identity.change24h, -62.88);
});

test('the stat strip is two columns below 768 and the change stays visible without a price', async () => {
  const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
  assert.match(css, /\.pot-stats\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /@media \(min-width:768px\)\{[\s\S]*\.pot-stats\{grid-template-columns:repeat\(var\(--n,1\),minmax\(0,1fr\)\)\}/);
  assert.match(css, /\.pot-stat span\{[^}]*white-space:nowrap/);
  assert.match(css, /\.pot-stat b,\.pot-stat b a\{[^}]*white-space:nowrap/);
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
  const view = compile(readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  const View = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const cells = [{ id: 'mint', label: 'Mint authority', value: 'Revoked', href: null, reason: null, api: null }];
  const html = renderToStaticMarkup(createElement(View, {
    mint, name: 'FSD Magic Cat', symbol: 'FSD', imageUrl: null, initials: 'FS',
    figures: identityFigures({ mint, identity, holderCount: 1435, holderCredit: GECKOTERMINAL_CREDIT }),
    headline: 'Not enough evidence', verdictTone: 'idle', verdictLabel: 'Not checked',
    reasons: [], advice: '', cells, apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
  }));
  assert.match(html, /24h/);
  assert.match(html, /-62\.88%/);
  assert.match(html, /pot-delta pot-down/);
  assert.match(html, /Holders/);
  assert.match(html, /1,435/);
  assert.doesNotMatch(html, /Market cap/);
  assert.doesNotMatch(html, /N\/A|unknown/);
  assert.match(html, /Data by GeckoTerminal/);
  assert.match(html, /href="https:\/\/www\.geckoterminal\.com"/);
  assert.doesNotMatch(html, /title="Data by GeckoTerminal"/);
  const changeOnly = renderToStaticMarkup(createElement(View, {
    mint, name: 'FSD', symbol: 'FSD', imageUrl: null, initials: 'FS',
    figures: identityFigures({ mint, identity: { ...identity, priceUsd: null, liquidityUsd: null, volume24hUsd: null } }),
    headline: 'Not enough evidence', verdictTone: 'idle', verdictLabel: 'Not checked',
    reasons: [], advice: '', cells, apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
  }));
  assert.match(changeOnly, /-62\.88%/);
  assert.doesNotMatch(changeOnly, /Liquidity/);
});

test('the token page renders the share card at the receipt URL', async () => {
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
  const view = compile(readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  const View = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const permalink = '/receipt/' + mint;
  const html = renderToStaticMarkup(createElement(View, {
    mint, name: 'FSD Magic Cat', symbol: 'FSD', imageUrl: null, initials: 'FS',
    figures: [], headline: 'Not enough evidence', verdictTone: 'idle', verdictLabel: 'Not checked',
    reasons: [], advice: '', cells: [], apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
  }));
  assert.match(html, new RegExp('href="' + permalink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"'));
  assert.match(html, />Share receipt</);
  assert.doesNotMatch(html, /role="dialog"/);
  const receipt = readFileSync(new URL('../components/verdict-receipt.tsx', import.meta.url), 'utf8');
  assert.match(receipt, /<ShareCardLink/);
  assert.match(receipt, /mint=\{model\.mint\}/);
  assert.match(receipt, /snapshot=\{snapshot\}/);
});

test('a 429 from each pool provider stays on the token page as a labelled partial', async () => {
  const at = () => Date.parse(checkedAt);
  const sleep = async () => {};
  const geckoLimited = await fetchMintMarket(mint, async url => (
    String(url).includes('geckoterminal')
      ? new Response(null, { status: 429, headers: { 'Retry-After': '30' } })
      : Response.json([])
  ), at, { sleep });
  const dexLimited = await fetchMintMarket(mint, async url => (
    String(url).includes('dexscreener')
      ? new Response(null, { status: 429, headers: { 'Retry-After': '30' } })
      : Response.json({ data: [] })
  ), at, { sleep });
  assert.equal(geckoLimited.partials.length, 1);
  assert.match(geckoLimited.partials[0].label, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.equal(dexLimited.partials.length, 1);
  assert.match(dexLimited.partials[0].label, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  const figures = identityFigures({
    mint,
    identity: {
      source: 'CoinGecko', checkedAt, pool, priceUsd: 0.99,
      liquiditySource: 'vaults', vaultLiquidityUsd: 250000, vaultObservedAt: checkedAt,
    },
    holderCount: 1435,
    holderCredit: GECKOTERMINAL_CREDIT,
    partials: [...geckoLimited.partials, ...dexLimited.partials],
  });
  assert.equal(figures.some(row => row.label === 'Price'), true);
  assert.equal(figures.find(row => row.label === 'Liquidity').source, 'chain');
  assert.equal(figures.find(row => row.label === 'Holders').value, '1,435');
  assert.equal(figures.filter(row => row.source === 'partial').length, 2);
  const aligned = alignVerdict('No major flags found in checked evidence', [], { status: 'burned', reason: 'Burned.' }, { unreadPool: true });
  assert.equal(aligned.headline, 'Not enough evidence');
  assert.equal(aligned.pill.label, 'Not checked');
  assert.notEqual(aligned.pill.label, 'Clean');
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
  const view = compile(readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  const View = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const html = renderToStaticMarkup(createElement(View, {
    mint, name: 'Example', symbol: 'EX', imageUrl: null, initials: 'EX',
    figures, headline: aligned.headline, verdictTone: aligned.pill.tone, verdictLabel: aligned.pill.label,
    reasons: [], advice: '', cells: [], apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
  }));
  assert.match(html, /Data by CoinGecko API/);
  assert.match(html, /href="https:\/\/www\.coingecko\.com\/en\/api"/);
  assert.match(html, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(html, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.match(html, /as of 07:00 UTC/);
  assert.match(html, /1,435/);
  assert.match(html, /data-tone="idle"/);
  assert.match(html, /Not enough evidence/);
  assert.match(html, /pot-pill--lg[\s\S]*Not checked/);
  assert.doesNotMatch(html, /pot-pill--lg[\s\S]{0,240}>Clean</);
});
