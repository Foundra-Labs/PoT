import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { API_SOURCES, SHOW_API_KEY, apiCaption, readShowApi, writeShowApi } from '../lib/proof/api-sources.mjs';
import { GECKOTERMINAL_CREDIT } from '../lib/proof/token-info.mjs';
import { identityFigures, poolProviderPartial } from '../lib/proof/token-page.mjs';

const mint = 'Ab7qr3b7pTrwYGpfYFQTp149Y5wTButKCmJxNxjtpump';
const pool = '6ULhXcGMA1azMPX3iTC7Vw6UsC4nsXRDd3dPQeAVxTQe';
const checkedAt = '2026-12-04T07:00:00.000Z';
const secret = 'x-cg-pro-api-key';
const canary = 'cg-test-secret';

const identity = {
  source: 'GeckoTerminal', checkedAt, pool,
  priceUsd: 0.0000167, liquidityUsd: 9614.7, volume24hUsd: 78858, change24h: -62.88, marketCapUsd: 1200,
  liquiditySource: 'vaults', vaultLiquidityUsd: 250000, vaultObservedAt: checkedAt, vaultApi: 'getMultipleAccounts',
  volumeScope: 'token', headlineVolume24hUsd: 78858, volumeEndpoint: '/networks/solana/tokens/' + mint,
};

function captions(html) {
  return [...html.matchAll(/data-api-caption="([^"]+)"[^>]*>([^<]*)</g)].map(match => ({ key: match[1], text: match[2] }));
}

function declarationSource(fileText, name) {
  const pattern = new RegExp('(?:export\\s+)?(?:async\\s+)?function\\s+' + name + '\\b|(?:export\\s+)?const\\s+' + name + '\\s*=|(?:^|[\\n])\\s*' + name + '\\s*:\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_]\\w*)\\s*=>');
  const found = fileText.search(pattern);
  return found < 0 ? '' : fileText.slice(found, found + 4000);
}

/** Fetcher body, same-file helpers it calls, and one hop into the local modules those helpers name. */
async function fetcherBlob(row) {
  const href = new URL('../' + row.file, import.meta.url);
  const mod = await import(href);
  assert.equal(typeof mod[row.fetcher], 'function', row.file + ' exports ' + row.fetcher);
  const fileText = readFileSync(href, 'utf8');
  let blob = mod[row.fetcher].toString();
  const seen = new Set();
  function absorb(text) {
    for (const match of text.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
      const name = match[1];
      if (seen.has(name)) continue;
      seen.add(name);
      const extra = declarationSource(fileText, name);
      if (extra) blob += '\n' + extra;
    }
  }
  for (let pass = 0; pass < 4; pass += 1) {
    const before = blob.length;
    absorb(blob);
    if (blob.length === before) break;
  }
  for (const match of fileText.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const imported = match[1].split(',').map(part => part.trim().split(/\s+as\s+/).pop());
    if (!imported.some(name => blob.includes(name))) continue;
    let importedText = '';
    try { importedText = readFileSync(new URL(match[2], href), 'utf8'); }
    catch { continue; }
    for (const name of imported) {
      if (!blob.includes(name)) continue;
      blob += '\n' + declarationSource(importedText, name);
      for (const member of blob.matchAll(new RegExp('\\b' + name + '\\.([A-Za-z_][A-Za-z0-9_]*)', 'g'))) {
        blob += '\n' + declarationSource(importedText, member[1]);
      }
    }
  }
  return blob;
}

function endpointPieces(template) {
  let path = template.replace(/^GET\s+/, '').replace(/^Solana RPC\s+/, '').replace(/^DEX Screener\s+/, '');
  const pro = path.startsWith('/onchain');
  if (pro) path = path.slice('/onchain'.length);
  return { pro, parts: path.split(/\{[^}]+\}/).map(part => part.trim()).filter(part => part.length > 1) };
}

const require = createRequire(import.meta.url);
const ts = require('typescript');
function compile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`)
    .replace(/from (['"])@solana\/web3\.js\1/g, (_, quote) => `from ${quote}${pathToFileURL(require.resolve('@solana/web3.js')).href}${quote}`)
    .replace(/from (['"])\.\/wallet-picker\1/g, (_, quote) => `from ${quote}${new URL('../components/wallet-picker.tsx', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${new URL('../components/ui/pot.tsx', import.meta.url).href}${quote}`);
}

async function views() {
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const token = compile(readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])[^'"]*pot\.tsx\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  const Token = (await import('data:text/javascript;base64,' + Buffer.from(token).toString('base64'))).default;
  const picker = 'export function openWalletPicker() {}';
  const wallet = compile(readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])[^'"]*pot\.tsx\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/from (['"])[^'"]*wallet-picker\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(picker).toString('base64')}${quote}`)
    .replace(/import look from ['"][^'"]+\.module\.css['"];\s*import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) }); const look = styles;');
  const walletMod = await import('data:text/javascript;base64,' + Buffer.from(wallet).toString('base64'));
  return { Token, ...walletMod };
}

function pageProps(figures, extra = {}) {
  return {
    mint, name: 'Sample', symbol: 'SMP', imageUrl: null, initials: 'SM',
    figures, headline: 'Not enough evidence', verdictTone: 'idle', verdictLabel: 'Not checked',
    reasons: [], advice: '', cells: [], apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
    ...extra,
  };
}

test('each mapped endpoint string appears in the fetch code', async () => {
  const keys = Object.keys(API_SOURCES);
  assert.ok(keys.includes('pools'));
  assert.ok(keys.includes('walletBalances'));
  assert.ok(keys.includes('walletPrice'));
  assert.ok(keys.includes('dexTokens'));
  assert.ok(keys.includes('largestAccounts'));
  for (const [key, row] of Object.entries(API_SOURCES)) {
    const source = await fetcherBlob(row);
    assert.equal(typeof row.match, 'string', key);
    assert.equal(typeof row.fetcher, 'string', key);
    assert.ok(source.includes(row.match), key + ' missing ' + row.match);
    const templates = typeof row.endpoint === 'string' ? [row.endpoint] : Object.values(row.endpoint);
    assert.ok(templates.length > 0, key);
    for (const template of templates) {
      assert.equal(template.includes('http'), false, template);
      assert.equal(template.includes('?'), false, template);
      assert.equal(/x-cg-|api[_-]?key|authorization|bearer/i.test(template), false, template);
      const pieces = endpointPieces(template);
      if (pieces.pro) assert.ok(source.includes('/onchain'), key);
      for (const piece of pieces.parts) assert.ok(source.includes(piece), key + ' missing ' + piece);
    }
  }
});

test('every caption key names the exported fetcher whose source contains that path', async () => {
  for (const [key, row] of Object.entries(API_SOURCES)) {
    const source = await fetcherBlob(row);
    const templates = typeof row.endpoint === 'string' ? [row.endpoint] : Object.values(row.endpoint);
    for (const template of templates) {
      const pieces = endpointPieces(template);
      if (pieces.pro) assert.ok(source.includes('/onchain'), key + ' ' + row.fetcher);
      for (const piece of pieces.parts) {
        assert.ok(source.includes(piece), key + ' ' + row.fetcher + ' does not fetch ' + piece);
      }
    }
  }
});

test('the show-api choice defaults off and persists', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  assert.equal(readShowApi(storage), false);
  assert.equal(readShowApi(null), false);
  writeShowApi(storage, true);
  assert.equal(store.get(SHOW_API_KEY), 'on');
  assert.equal(readShowApi(storage), true);
  writeShowApi(storage, false);
  assert.equal(readShowApi(storage), false);
});

test('toggle off renders no captions and toggle on names the mapped endpoints', async () => {
  const { Token, HoldingQuote, PoolPartialNotes, default: Wallet } = await views();
  const figures = identityFigures({
    mint, identity, holderCount: 1435,
    holderEndpoint: '/networks/solana/tokens/' + mint + '/info',
    holderFetchedAt: checkedAt, holderCacheAge: 4, holderCredit: GECKOTERMINAL_CREDIT,
  });
  for (const figure of figures) assert.ok(API_SOURCES[figure.figureKey], figure.label);
  const cells = [
    { id: 'top10', label: 'Top 10 holders', value: '12.50%', href: null, reason: null, api: 'getTokenLargestAccounts · finalized slot 9', onChain: true },
    { id: 'mint', label: 'Mint authority', value: 'Revoked', href: null, reason: null, api: 'getAccountInfo · finalized slot 9' },
  ];
  const gt = {
    score: 89.6, details: { pool: 85.7 }, api: 'endpoint · fetched ' + checkedAt,
    attribution: GECKOTERMINAL_CREDIT, sourceUrl: 'https://www.geckoterminal.com', fetchedAt: checkedAt, provider: 'GeckoTerminal',
  };
  const off = renderToStaticMarkup(createElement(Token, pageProps(figures, { cells, gt, labelsOn: false })));
  assert.equal(captions(off).length, 0);
  assert.doesNotMatch(off, /data-api-caption/);
  assert.match(off, /aria-pressed="false"/);
  assert.match(off, /Show the API, off/);
  assert.match(off, /Data by GeckoTerminal/);
  assert.match(off, /\$/);
  assert.match(off, /12\.50%/);

  const on = renderToStaticMarkup(createElement(Token, pageProps(figures, { cells, gt, labelsOn: true })));
  const shown = captions(on);
  assert.ok(shown.length >= 6);
  const byKey = Object.fromEntries(shown.map(row => [row.key, row.text]));
  assert.match(byKey.pools, /GeckoTerminal · GET \/networks\/solana\/tokens\/\{address\}\/pools/);
  assert.match(byKey.pools, /as of 07:00 UTC/);
  assert.match(byKey.volumeToken, /GET \/networks\/solana\/tokens\/\{address\}/);
  assert.match(byKey.holders, /GET \/networks\/solana\/tokens\/\{address\}\/info/);
  assert.match(byKey.vaults, /Solana RPC getMultipleAccounts/);
  assert.match(byKey.largestAccounts, /Solana RPC getTokenLargestAccounts/);
  assert.match(byKey.accountInfo, /Solana RPC getAccountInfo/);
  assert.match(byKey.gtScore, /GET \/networks\/solana\/tokens\/\{address\}\/info/);
  assert.match(on, /aria-pressed="true"/);
  assert.match(on, /Show the API, on/);
  assert.match(on, /Data by GeckoTerminal/);
  assert.match(on, /href="https:\/\/www\.geckoterminal\.com"/);
  assert.equal(shown.some(row => row.text.includes(mint)), false);
  assert.equal(shown.some(row => row.text.includes('http')), false);

  const quiet = renderToStaticMarkup(createElement('div', null,
    createElement(HoldingQuote, { usdText: '$1.25', source: 'CoinGecko', savedAt: Date.parse(checkedAt), labelsOn: false }),
    createElement(HoldingQuote, { usdText: '$0.0042', source: 'GeckoTerminal', savedAt: Date.parse(checkedAt), labelsOn: false }),
    createElement(HoldingQuote, { usdText: '$3.00', source: 'DEX Screener', savedAt: Date.parse(checkedAt), labelsOn: false }),
  ));
  assert.equal(captions(quiet).length, 0);
  assert.match(quiet, /\$1\.25/);
  assert.match(quiet, /Data by CoinGecko API/);
  assert.match(quiet, /Data by GeckoTerminal/);

  const priced = renderToStaticMarkup(createElement('div', null,
    createElement(HoldingQuote, { usdText: '$1.25', source: 'CoinGecko', savedAt: Date.parse(checkedAt), labelsOn: true }),
    createElement(HoldingQuote, { usdText: '$0.0042', source: 'GeckoTerminal', savedAt: Date.parse(checkedAt), labelsOn: true }),
    createElement(HoldingQuote, { usdText: '$3.00', source: 'DEX Screener', savedAt: Date.parse(checkedAt), labelsOn: true }),
  ));
  const walletCaps = captions(priced);
  assert.match(walletCaps.find(row => row.key === 'walletBalances').text, /CoinGecko · GET \/onchain\/wallets\/\{address\}\/balances/);
  assert.equal(walletCaps.some(row => row.text.includes('/tokens/multi/') && row.text.includes('CoinGecko')), false);
  assert.match(priced, /GeckoTerminal · GET \/networks\/solana\/tokens\/multi\/\{addresses\}/);
  const fallback = renderToStaticMarkup(createElement(HoldingQuote, {
    usdText: '$1.25', source: 'CoinGecko', savedAt: Date.parse(checkedAt), labelsOn: true, skipped: 'CoinGecko did not price this token',
  }));
  assert.match(fallback, /GET \/onchain\/networks\/solana\/tokens\/multi\/\{addresses\}/);
  assert.doesNotMatch(fallback, /\/onchain\/wallets\//);
  assert.match(priced, /DEX Screener \/tokens\/v1\/solana\/\{addresses\}/);
  assert.match(priced, /as of 07:00 UTC/);
  assert.match(priced, /Data by CoinGecko API/);
  assert.match(priced, /href="https:\/\/www\.coingecko\.com\/en\/api"/);
  assert.match(priced, /\$1\.25/);
  assert.match(priced, /\$3\.00/);

  const wallet = renderToStaticMarkup(createElement(Wallet));
  assert.match(wallet, /Show the API, off/);
  assert.match(wallet, /aria-pressed="false"/);
  assert.match(wallet, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  assert.equal(captions(wallet).length, 0);
  assert.doesNotMatch(wallet, new RegExp(secret));
  assert.doesNotMatch(on + priced, new RegExp(secret));
  assert.doesNotMatch(on + priced, /pro-api\.coingecko|api_key|authorization/i);
});

test('a failed or partial read shows the endpoint and a status, never the number', async () => {
  const { Token, HoldingQuote, PoolPartialNotes } = await views();
  const partials = [
    poolProviderPartial('GeckoTerminal', 429, checkedAt),
    poolProviderPartial('DEX Screener', 503, checkedAt),
  ];
  const figures = [
    { label: 'Price', value: '$12.50', figureKey: 'pools', provider: 'GeckoTerminal', readStatus: 'rate-limited', source: 'partial', asOf: checkedAt, api: '/networks/solana/tokens/' + mint + '/pools' },
    ...identityFigures({ mint, partials }),
  ];
  const cells = [{
    id: 'top10', label: 'Top 10 holders', value: '62.00%', href: null, reason: 'source unavailable',
    api: 'getTokenLargestAccounts · ' + canary, gap: 'failed', onChain: true,
  }];
  const html = renderToStaticMarkup(createElement(Token, pageProps(figures, { cells, labelsOn: true })));
  const shown = captions(html);
  assert.match(shown.find(row => row.key === 'pools').text, /GET \/networks\/solana\/tokens\/\{address\}\/pools/);
  assert.match(shown.find(row => row.key === 'pools').text, /rate-limited/);
  assert.match(html, /DEX Screener \/token-pairs\/v1\/solana\/\{address\}/);
  assert.match(html, /unavailable/);
  assert.match(html, /Solana RPC getTokenLargestAccounts · unavailable/);
  assert.equal(html.includes('$12.50'), false);
  assert.equal(html.includes('62.00%'), false);
  assert.equal(html.includes(canary), false);
  assert.equal(html.includes(secret), false);
  const off = renderToStaticMarkup(createElement(Token, pageProps(figures, { cells, labelsOn: false })));
  assert.equal(captions(off).length, 0);
  assert.equal(off.includes('$12.50'), false);
  assert.equal(off.includes('62.00%'), false);
  assert.match(off, /rate-limited/);

  const quote = renderToStaticMarkup(createElement(HoldingQuote, {
    usdText: '$9.99', source: 'CoinGecko', savedAt: Date.parse(checkedAt), labelsOn: true, readStatus: 'rate-limited',
  }));
  assert.match(quote, /rate-limited/);
  assert.match(quote, /GET \/onchain\/wallets\/\{address\}\/balances/);
  assert.doesNotMatch(quote, /tokens\/multi/);
  assert.equal(quote.includes('$9.99'), false);
  assert.equal(quote.includes(secret), false);
  const note = renderToStaticMarkup(createElement(PoolPartialNotes, { labelsOn: true, partials }));
  assert.match(note, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(note, /GET \/networks\/solana\/tokens\/multi\/\{addresses\}/);
  assert.match(note, /DEX Screener \/tokens\/v1\/solana\/\{addresses\}/);
  assert.equal(note.includes('$'), false);
  assert.match(apiCaption('pools', { provider: 'GeckoTerminal', status: 'rate-limited', asOf: checkedAt }), /rate-limited/);
  assert.equal(apiCaption('pools', { provider: 'GeckoTerminal', status: 'rate-limited' }).includes('$'), false);
  const primary = renderToStaticMarkup(createElement(PoolPartialNotes, {
    labelsOn: true,
    partials: [{ provider: 'CoinGecko', label: 'CoinGecko wallet balances are rate-limited right now, so this price is not shown', asOf: checkedAt }],
  }));
  assert.match(primary, /GET \/onchain\/wallets\/\{address\}\/balances/);
  assert.match(primary, /rate-limited/);
  assert.doesNotMatch(primary, /tokens\/multi/);
  assert.equal(primary.includes('$'), false);
});

test('a trade caption uses the fetch time and labels the trade time on its own', async () => {
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const view = compile(readFileSync(new URL('../components/market-depth.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])[^'"]*pot\.tsx\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  const Depth = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const fetchedAt = '2026-12-04T07:00:00.000Z';
  const html = renderToStaticMarkup(createElement(Depth, {
    mint, labelsOn: true,
    initialDepth: {
      kind: 'depth', window: '24h', pools: [], trending: null, fetchedAt,
      tradesAttribution: 'Data by GeckoTerminal',
      trades: [{ kind: 'sell', volumeUsd: 12, at: '2026-12-04T06:40:00.000Z', href: 'https://solscan.io/tx/' + 'a'.repeat(64), wallet: 'AbCdEfGh' }],
    },
  }));
  assert.match(html, /trade time /);
  assert.match(html, /as of 07:00 UTC/);
  assert.doesNotMatch(html, /as of 06:40 UTC/);
  assert.match(html, /GET \/networks\/solana\/pools\/\{pool\}\/trades/);
});

test('HoldingQuote uses the fallback key for a skipped CoinGecko row and the balances key otherwise', async () => {
  const { HoldingQuote } = await views();
  const savedAt = Date.parse(checkedAt);
  const skip = 'CoinGecko did not price this token';
  const quote = props => renderToStaticMarkup(createElement(HoldingQuote, {
    usdText: '$1.25', source: 'CoinGecko', savedAt, labelsOn: true, ...props,
  }));
  const keyOf = html => captions(html)[0];
  const live = keyOf(quote({}));
  assert.equal(live.key, 'walletBalances');
  assert.match(live.text, /GET \/onchain\/wallets\/\{address\}\/balances/);
  assert.doesNotMatch(live.text, /tokens\/multi/);
  assert.match(quote({}), /\$1\.25/);
  const skipped = keyOf(quote({ skipped: skip }));
  assert.equal(skipped.key, 'walletPrice');
  assert.match(skipped.text, /GET \/onchain\/networks\/solana\/tokens\/multi\/\{addresses\}/);
  assert.doesNotMatch(skipped.text, /\/onchain\/wallets\//);
  assert.match(quote({ skipped: skip }), /\$1\.25/);
  const limited = keyOf(quote({ readStatus: '429' }));
  assert.equal(limited.key, 'walletBalances');
  assert.match(limited.text, /GET \/onchain\/wallets\/\{address\}\/balances/);
  assert.match(limited.text, /rate-limited/);
  assert.doesNotMatch(limited.text, /tokens\/multi/);
  assert.equal(quote({ readStatus: '429' }).includes('$1.25'), false);
  const limitedSkip = keyOf(quote({ readStatus: '429', skipped: skip }));
  assert.equal(limitedSkip.key, 'walletPrice');
  assert.match(limitedSkip.text, /GET \/onchain\/networks\/solana\/tokens\/multi\/\{addresses\}/);
  assert.match(limitedSkip.text, /rate-limited/);
  assert.doesNotMatch(limitedSkip.text, /\/onchain\/wallets\//);
  assert.equal(quote({ readStatus: '429', skipped: skip }).includes('$1.25'), false);
  const failed = keyOf(quote({ readStatus: 'failed' }));
  assert.equal(failed.key, 'walletBalances');
  assert.match(failed.text, /unavailable/);
  assert.doesNotMatch(failed.text, /tokens\/multi/);
  const failedSkip = keyOf(quote({ readStatus: 'failed', skipped: skip }));
  assert.equal(failedSkip.key, 'walletPrice');
  assert.match(failedSkip.text, /tokens\/multi/);
  assert.match(failedSkip.text, /unavailable/);
  assert.doesNotMatch(failedSkip.text, /\/onchain\/wallets\//);
  assert.equal(quote({ readStatus: 'failed', skipped: skip }).includes('$1.25'), false);
});
