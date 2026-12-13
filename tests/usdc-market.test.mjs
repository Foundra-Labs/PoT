import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decode58 } from '../lib/proof/core.mjs';
import { fetchMintMarket } from '../lib/proof/mint-market-snapshot.mjs';
import { formatCompactUsd, formatTokenPrice } from '../lib/proof/readout.mjs';
import { finishMintMarket, headlineFromFeeds, liquidityFromVaults, pricedVaultLiquidity } from '../lib/proof/token-headline.mjs';
import { identityFigures } from '../lib/proof/token-page.mjs';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOL = 'So11111111111111111111111111111111111111112';
const ACR = 'EnPb8MD7DM4CgFtHU1PxEUogeyujWhictkdtvapiYACR';
const PYUSD = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const ACR_POOL = '2WbffFpVEFoi45ddtPLwqPCaA5zXK9DQgRR4Sah1P1KB';
const SOL_POOL = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const PYUSD_POOL = '9tXiuRRw7kbejLhZXtxDxYs2REe43uH2e7k1kocgdM9B';
const ACR_USDC_VAULT = 'CTKYw4DufVLCAK6GaG3T6apu47E6QhDwRN4ya57jWRZf';
const ACR_VAULT = 'C8FxV7yk3pycyaBPib5C8amWVQE2rWh7YfQA4GyQg3eb';
const SOL_VAULT = 'EUuUbDcafPrmVTD5M6qoJAoyyNbihBhugADAxRMn5he9';
const SOL_USDC_VAULT = '2WLWEuKDgkDUccTpbwYp1GToYktiSB1cXvreHUwiSUVP';
const PYUSD_VAULT = '81GLeor2tJ9dut4YUE7BzGE4WfTtD4LbvMwLsrmw7wTg';
const PYUSD_USDC_VAULT = '9mBxhiBNki6FjcmXeFGfKDf6o4fGXZ8JtG4jxNDeiv6u';
const WHIRLPOOL = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

const TOKEN_VOLUME = '1150225124.86836';
const SOL_PRICE = '55.8489673827';
const USDC_PRICE = '0.9956866997828939';
const SOL_RAW = 209262621920458n;
const SOL_USDC_RAW = 1550799745744n;
const PYUSD_RAW = 8000000000000n;
const PYUSD_USDC_RAW = 8000000000000n;

function put(bytes, offset, address) {
  const raw = decode58(address);
  assert.equal(raw.length, 32);
  bytes.set(raw, offset);
}

function account(owner, bytes) {
  return { owner, data: [Buffer.from(bytes).toString('base64'), 'base64'] };
}

function whirlpool(vaultA, vaultB) {
  const bytes = new Uint8Array(653);
  put(bytes, 133, vaultA);
  put(bytes, 213, vaultB);
  return account(WHIRLPOOL, bytes);
}

function clmm(vault0, vault1) {
  const bytes = new Uint8Array(1544);
  put(bytes, 137, vault0);
  put(bytes, 169, vault1);
  return account(CLMM, bytes);
}

function tokenAccount(mint, amount) {
  const bytes = new Uint8Array(165);
  put(bytes, 0, mint);
  new DataView(bytes.buffer).setBigUint64(64, amount, true);
  return account(TOKEN, bytes);
}

function mintAccount(decimals) {
  const bytes = new Uint8Array(82);
  bytes[44] = decimals;
  return account(TOKEN, bytes);
}

function sideUsd(amount, decimals, price) {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const frac = amount % scale;
  const digits = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
  return Number(whole.toString() + (digits ? '.' + digits : '')) * Number(price);
}

const solUsd = sideUsd(SOL_RAW, 9, SOL_PRICE);
const solUsdcUsd = sideUsd(SOL_USDC_RAW, 6, USDC_PRICE);
const pyusdUsd = sideUsd(PYUSD_RAW, 6, '1');
const pyusdUsdcUsd = sideUsd(PYUSD_USDC_RAW, 6, '1');
const vaultSum = solUsd + solUsdcUsd + pyusdUsd + pyusdUsdcUsd;

function pool(address, name, base, quote, fields) {
  return {
    type: 'pool',
    attributes: { address, name, ...fields },
    relationships: {
      base_token: { data: { id: 'solana_' + base, type: 'token' } },
      quote_token: { data: { id: 'solana_' + quote, type: 'token' } },
    },
  };
}

// Shapes recorded from GeckoTerminal on 5 Dec 2026. ACR/USDC is the pool the page was treating as USDC itself.
const poolsBody = { data: [
  pool(ACR_POOL, 'ACR / USDC', ACR, USDC, {
    base_token_price_usd: '0.2563993592', quote_token_price_usd: '1.0017142891',
    reserve_in_usd: '2650375687.7939', market_cap_usd: '68945997007.6605',
    volume_usd: { h24: '2719037.75449253' },
  }),
  pool(SOL_POOL, 'SOL / USDC', SOL, USDC, {
    base_token_price_usd: SOL_PRICE, quote_token_price_usd: USDC_PRICE,
    reserve_in_usd: '13352013.4946', market_cap_usd: '68945997007.6605',
    volume_usd: { h24: '234961499.007812' },
  }),
  pool(PYUSD_POOL, 'PYUSD / USDC', PYUSD, USDC, {
    base_token_price_usd: '1', quote_token_price_usd: '1',
    reserve_in_usd: '16292932.6743', market_cap_usd: '68945997007.6605',
    volume_usd: { h24: '16502007' },
  }),
] };

const tokenBody = { data: { id: 'solana_' + USDC, type: 'token', attributes: {
  address: USDC, name: 'USD Coin', symbol: 'USDC', decimals: 6,
  price_usd: '1.0017142891', market_cap_usd: '68945997007.6605',
  volume_usd: { h24: TOKEN_VOLUME },
  total_reserve_in_usd: '292042147.01896023143083290883815112791183447155',
} } };

const accounts = new Map([
  [ACR_POOL, clmm(ACR_USDC_VAULT, ACR_VAULT)],
  [SOL_POOL, whirlpool(SOL_VAULT, SOL_USDC_VAULT)],
  [PYUSD_POOL, whirlpool(PYUSD_VAULT, PYUSD_USDC_VAULT)],
  [ACR_USDC_VAULT, tokenAccount(USDC, 1353353n)],
  [ACR_VAULT, tokenAccount(ACR, 9995000899625875n)],
  [SOL_VAULT, tokenAccount(SOL, SOL_RAW)],
  [SOL_USDC_VAULT, tokenAccount(USDC, SOL_USDC_RAW)],
  [PYUSD_VAULT, tokenAccount(PYUSD, PYUSD_RAW)],
  [PYUSD_USDC_VAULT, tokenAccount(USDC, PYUSD_USDC_RAW)],
  [USDC, mintAccount(6)],
  [SOL, mintAccount(9)],
  [ACR, mintAccount(6)],
  [PYUSD, mintAccount(6)],
]);

function read(method, params) {
  assert.equal(method, 'getMultipleAccounts');
  const [addresses, config] = params;
  assert.equal(config.encoding, 'base64');
  return { value: addresses.map(address => accounts.get(address) || null) };
}

test('USDC 24h volume is the token aggregate, and one pool is labelled as that pool', async () => {
  const calls = [];
  const result = await fetchMintMarket(USDC, async url => {
    const href = String(url);
    calls.push(href);
    assert.equal(new URL(href).searchParams.get('x_cg_pro_api_key') || '', '');
    if (href.includes('/pools')) return Response.json(poolsBody);
    return Response.json(tokenBody);
  });
  assert.equal(result.source, 'GeckoTerminal');
  assert.equal(result.pool, ACR_POOL);
  assert.equal(result.priceUsd, Number('1.0017142891'));
  assert.equal(result.marketCapUsd, Number('68945997007.6605'));
  assert.equal(result.volume24hUsd, Number('2719037.75449253'));
  assert.equal(result.volumeScope, 'token');
  assert.equal(result.headlineVolume24hUsd, Number(TOKEN_VOLUME));
  assert.ok(result.headlineVolume24hUsd > 1_000_000_000);
  assert.ok(result.headlineVolume24hUsd < 5_000_000_000);
  assert.ok(calls.some(href => href.includes('/tokens/' + USDC) && !href.includes('/pools')));

  const finished = await finishMintMarket(result, read);
  const figures = identityFigures({ mint: USDC, market: finished });
  const byLabel = Object.fromEntries(figures.map(row => [row.label, row]));
  assert.equal(byLabel.Price.value, formatTokenPrice(result.priceUsd));
  assert.equal(byLabel['Market cap'].value, formatCompactUsd(result.marketCapUsd));
  assert.equal(byLabel['24h volume'].value, formatCompactUsd(Number(TOKEN_VOLUME)));
  assert.notEqual(byLabel['24h volume'].value, formatCompactUsd(result.volume24hUsd));
  assert.equal(byLabel['24h volume'].api.startsWith('/networks/solana/tokens/' + USDC), true);
  assert.equal(JSON.stringify(figures).includes('N/A'), false);

  const poolOnly = { ...finished, volumeScope: 'pool', headlineVolume24hUsd: result.volume24hUsd, volumePool: ACR_POOL, volumePoolName: 'ACR / USDC', volumeEndpoint: '/networks/solana/tokens/' + USDC + '/pools' };
  const labelled = identityFigures({ mint: USDC, market: poolOnly });
  const top = labelled.find(row => row.label.startsWith('Top pool 24h volume'));
  assert.equal(top.label, 'Top pool 24h volume · ACR / USDC');
  assert.equal(top.value, formatCompactUsd(result.volume24hUsd));
  assert.match(top.api, new RegExp(ACR_POOL));
  assert.equal(labelled.some(row => row.label === '24h volume'), false);
});

test('USDC liquidity equals the priced vaults and stays inside a sane bound', async () => {
  const mispriced = sideUsd(9995000899625875n, 6, '0.2563993592');
  assert.ok(mispriced > 1_000_000_000);
  const flagged = pricedVaultLiquidity([
    { mint: USDC, amount: 1353353n, decimals: 6, priceUsd: 1.0017142891 },
    { mint: ACR, amount: 9995000899625875n, decimals: 6, priceUsd: 0.2563993592 },
  ]);
  assert.equal(flagged.status, 'imbalanced');
  assert.equal(flagged.usd, null);

  const result = await fetchMintMarket(USDC, async url => {
    if (String(url).includes('/pools')) return Response.json(poolsBody);
    return Response.json(tokenBody);
  });
  const finished = await finishMintMarket(result, read);
  assert.equal(finished.liquiditySource, 'vaults');
  assert.equal(finished.vaultLiquidityUsd, vaultSum);
  assert.ok(finished.vaultLiquidityUsd > 1_000_000);
  assert.ok(finished.vaultLiquidityUsd < 250_000_000);
  assert.ok(Math.abs(finished.vaultLiquidityUsd - (solUsd + solUsdcUsd + pyusdUsd + pyusdUsdcUsd)) < 1e-6);
  for (const address of [SOL_POOL, SOL_VAULT, SOL_USDC_VAULT, PYUSD_POOL, PYUSD_VAULT, PYUSD_USDC_VAULT]) {
    assert.match(finished.vaultApi, new RegExp('https://solscan.io/account/' + address));
  }
  assert.match(finished.vaultApi, new RegExp('https://solscan.io/account/' + ACR_VAULT));
  assert.match(finished.vaultApi, /imbalanced/);
  assert.equal(finished.vaultHref, 'https://solscan.io/account/' + SOL_POOL);
  assert.equal(Number.isFinite(Date.parse(finished.vaultObservedAt)), true);

  const figures = identityFigures({ mint: USDC, market: finished });
  const liquidity = figures.find(row => row.label === 'Liquidity');
  assert.equal(liquidity.value, formatCompactUsd(vaultSum));
  assert.equal(liquidity.source, 'chain');
  assert.equal(liquidity.credit, 'on-chain via Solana RPC');
  assert.match(liquidity.api, /vaults/);
  assert.equal(liquidity.asOf, finished.vaultObservedAt);
  assert.match(liquidity.api, new RegExp('fetched ' + finished.vaultObservedAt));
  assert.equal(liquidity.warning.label, 'Imbalanced');
  assert.equal(liquidity.warning.tone, 'watch');
  assert.notEqual(liquidity.value, formatCompactUsd(Number('2650375687.7939')));
  assert.equal(figures.find(row => row.label === 'Price').value, formatTokenPrice(Number('1.0017142891')));
  assert.equal(figures.find(row => row.label === 'Market cap').value, formatCompactUsd(Number('68945997007.6605')));
  assert.equal(JSON.stringify(figures).includes('N/A'), false);

  const unread = await finishMintMarket({ ...result, liquidityCandidates: [] }, read);
  const hidden = identityFigures({ mint: USDC, market: unread });
  assert.equal(hidden.find(row => row.label === 'Liquidity').value, 'Not enough evidence');
  assert.equal(hidden.some(row => row.label === 'Liquidity' && row.value.startsWith('$')), false);

  const route = readFileSync(new URL('../app/api/mint-market-snapshot/route.ts', import.meta.url), 'utf8');
  assert.match(route, /finishMintMarket/);
});

test('a partial pool-page sum is labelled as the top N pools', () => {
  const headline = headlineFromFeeds({
    mint: USDC, source: 'GeckoTerminal', poolsBody, volumeBody: poolsBody,
    tokenBody: { data: { attributes: { address: USDC } } },
  });
  assert.equal(headline.volumeScope, 'pools');
  assert.equal(headline.volumePoolCount, 3);
  const figures = identityFigures({
    mint: USDC,
    market: {
      source: 'GeckoTerminal', checkedAt: '2026-12-05T19:24:00.000Z', pool: SOL_POOL,
      headlineVolume24hUsd: 598_000_000, volumeScope: 'pools', volumePoolCount: headline.volumePoolCount,
      volumeEndpoint: headline.volumeEndpoint,
    },
  });
  const volume = figures.find(row => row.label.startsWith('Sum of top'));
  assert.equal(volume.label, 'Sum of top 3 pools');
  assert.equal(volume.value, formatCompactUsd(598_000_000));
  assert.equal(figures.some(row => row.label === '24h volume'), false);
});

test('a lone drained pool shows a warning with vault evidence', async () => {
  const drainedVault = 'C8FxV7yk3pycyaBPib5C8amWVQE2rWh7YfQA4GyQg3eb';
  const emptyVault = 'CTKYw4DufVLCAK6GaG3T6apu47E6QhDwRN4ya57jWRZf';
  const read = liquidityFromVaults(
    [{ pool: ACR_POOL, name: 'ACR / USDC', baseMint: ACR, quoteMint: USDC, basePrice: 0.25, quotePrice: 1 }],
    [[drainedVault, emptyVault]],
    new Map([
      [drainedVault, { mint: ACR, amount: 1000n }],
      [emptyVault, { mint: USDC, amount: 0n }],
    ]),
    new Map([[ACR, 6], [USDC, 6]]),
    '2026-12-05T19:24:00.000Z',
  );
  assert.equal(read.usd, null);
  assert.equal(read.excluded.length, 1);
  assert.equal(read.excluded[0].status, 'drained');
  assert.match(read.api, new RegExp('https://solscan.io/account/' + drainedVault));
  assert.match(read.api, new RegExp('https://solscan.io/account/' + emptyVault));
  const figures = identityFigures({
    mint: USDC,
    market: {
      source: 'GeckoTerminal', checkedAt: read.observedAt, pool: ACR_POOL,
      liquiditySource: 'warning', vaultLiquidityUsd: null, vaultApi: read.api, vaultHref: read.href,
      vaultObservedAt: read.observedAt, vaultWarnings: read.excluded,
    },
  });
  const liquidity = figures.find(row => row.label === 'Liquidity');
  assert.equal(liquidity.value, 'Drained');
  assert.notEqual(liquidity.value, 'Not enough evidence');
  assert.equal(liquidity.warning.tone, 'risk');
  assert.equal(liquidity.warning.label, 'Drained');
  assert.equal(liquidity.asOf, '2026-12-05T19:24:00.000Z');
  assert.match(liquidity.api, new RegExp('https://solscan.io/account/' + drainedVault));
  assert.match(liquidity.api, /fetched 2026-12-05T19:24:00.000Z/);

  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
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
    mint: USDC, name: 'USD Coin', symbol: 'USDC', imageUrl: null, initials: 'US',
    figures, headline: 'Watch', verdictTone: 'watch', verdictLabel: 'Watch',
    reasons: [], advice: '', cells: [], apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
  }));
  assert.match(html, /data-tone="risk"/);
  assert.match(html, />Drained</);
  assert.match(html, /as of 19:24 UTC/);
  assert.match(html, new RegExp('https://solscan.io/account/' + ACR_POOL));
  assert.doesNotMatch(html, /Not enough evidence/);
});

test('one empty vault beside an allowlisted quote is drained', () => {
  const row = pricedVaultLiquidity([
    { mint: USDC, amount: 5_000_000n, decimals: 6, priceUsd: 1 },
    { mint: 'So11111111111111111111111111111111111111112', amount: 0n, decimals: 9, priceUsd: 56 },
  ]);
  assert.equal(row.status, 'drained');
  assert.equal(row.usd, null);
  assert.match(row.reason, /empty/);
});

test('volume without a scope is not labelled as the token 24h total', () => {
  const dex = identityFigures({
    mint: USDC,
    market: { source: 'DEX Screener', checkedAt: '2026-12-05T19:24:00.000Z', pool: SOL_POOL, priceUsd: 1, volume24hUsd: 2_719_038, liquidityUsd: 2_650_375_688 },
  });
  assert.equal(dex.some(row => row.label === '24h volume'), false);
  assert.equal(dex.some(row => row.label === 'Liquidity'), false);
  const unlabeled = identityFigures({
    mint: USDC,
    market: { source: 'GeckoTerminal', checkedAt: '2026-12-05T19:24:00.000Z', pool: SOL_POOL, priceUsd: 1, volume24hUsd: 598_000_000, liquidityUsd: 2_650_375_688 },
  });
  const volume = unlabeled.find(row => /volume/i.test(row.label));
  assert.equal(volume.label, 'GeckoTerminal pool volume');
  assert.notEqual(volume.label, '24h volume');
  assert.equal(unlabeled.some(row => row.label === 'Liquidity'), false);
  assert.doesNotMatch(JSON.stringify(unlabeled), /2\.65B|2650375687/);
});
