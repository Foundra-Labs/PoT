import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { healthyEarlyRows, scannerAttribution, scannerRowsHtml, scannerStatus, scannerUpsellHtml, topMoverRows } from '../lib/proof/pro-scanner.mjs';

const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const age = 30 * 60;

test('health filter excludes tokens that fail', () => {
  const pools = [
    { mint: 'HealthyMint11111111111111111111111111111111', pool: 'Pool111111111111111111111111111111111111111', symbol: 'OK', ageSeconds: age, liquidity: 8000 },
    { mint: 'FrozenMint111111111111111111111111111111111', pool: 'Pool211111111111111111111111111111111111111', symbol: 'BAD', ageSeconds: age, liquidity: 8000 },
    { mint: 'MintingMint11111111111111111111111111111111', pool: 'Pool311111111111111111111111111111111111111', symbol: 'NEW', ageSeconds: age, liquidity: 8000 },
    { mint: 'TooNewMint111111111111111111111111111111111', pool: 'Pool511111111111111111111111111111111111111', symbol: 'NEWB', ageSeconds: 60, liquidity: 8000 },
    { mint: usdc, pool: 'Pool411111111111111111111111111111111111111', symbol: 'USDC', ageSeconds: age, liquidity: 9000 },
  ];
  const open = { ok: true, mintAuthority: null, freezeAuthority: null, extensions: [] };
  const accounts = {
    [pools[0].mint]: open,
    [pools[1].mint]: { ok: true, mintAuthority: null, freezeAuthority: 'FreezeAuth1111111111111111111111111111111', extensions: [] },
    [pools[2].mint]: { ok: true, mintAuthority: 'MintAuth111111111111111111111111111111111', freezeAuthority: null, extensions: [] },
    [pools[3].mint]: open,
    [usdc]: { ok: true, mintAuthority: null, freezeAuthority: 'Circle1111111111111111111111111111111111', extensions: [] },
  };
  const rows = healthyEarlyRows(pools, accounts);
  assert.deepEqual(rows.map(row => row.symbol).sort(), ['OK', 'USDC']);
  assert.equal(rows.find(row => row.symbol === 'OK').green, true);
  assert.equal(rows.find(row => row.symbol === 'OK').level, 'Healthy');
  assert.equal(rows.find(row => row.symbol === 'USDC').level, 'Known issuer');
  assert.equal(rows.find(row => row.symbol === 'USDC').green, true);
  assert.equal(healthyEarlyRows([{ ...pools[0], liquidity: null }], { [pools[0].mint]: open })[0].green, false);
});

test('mover rows keep live numbers and hide the rest', () => {
  const now = Date.now() / 1000;
  const feed = {
    network: 'solana',
    tokens: [
      { network: 'solana', mint: 'MintA', pool: 'PoolA', symbol: 'UP', priceUsd: 1.25, liquidity: 30000, change: { h1: 12.5 }, volume: { h1: 4000 }, checkedAt: now },
      { network: 'solana', mint: 'MintB', pool: 'PoolB', symbol: 'THIN', priceUsd: 1, liquidity: 100, change: { h1: 80 }, volume: { h1: 10 }, checkedAt: now },
      { network: 'solana', mint: 'MintC', pool: 'PoolC', symbol: 'DOWN', liquidity: 40000, change: { h1: -4 }, volume: { h1: 9000 }, checkedAt: now },
    ],
  };
  const rows = topMoverRows(feed, now);
  assert.deepEqual(rows.map(row => row.symbol), ['UP']);
  assert.equal(rows[0].href, '/?mint=MintA');
  assert.equal(rows[0].price, 1.25);
  assert.equal(rows[0].volume, 4000);
  const html = scannerRowsHtml('movers', rows, now);
  assert.match(html, /As of /);
  assert.doesNotMatch(html, /\blive\b/i);
  assert.match(scannerRowsHtml('movers', []), /No 1h movers in this snapshot/);
  assert.match(html, /▲ \+/);
  assert.match(html, /\$1\.25/);
  assert.match(html, /Liquidity/);
  assert.match(html, /Volume/);
  assert.doesNotMatch(html, /N\/A|placeholder|example/i);
  assert.match(scannerUpsellHtml(), /href="\/pricing"/);
  assert.equal(scannerStatus(null), 401);
  assert.equal(scannerStatus({ signedIn: true, basis: 'preview' }), 403);
  assert.equal(scannerStatus({ signedIn: true, basis: 'credits' }), 403);
  assert.equal(scannerStatus({ signedIn: true, basis: 'pass' }), 200);
  assert.equal(scannerStatus({ signedIn: true, basis: 'admin' }), 200);
});

const stub = source => 'data:text/javascript,' + encodeURIComponent(source);
const state = { session: null, basis: 'preview' };
globalThis.proScannerState = state;
const origin = 'https://proofoftouch.com';
let routeLoad;
function loadRoute() {
  if (!routeLoad) {
    routeLoad = (async () => {
      const hook = registerHooks({
        resolve(specifier, context, next) {
          if (specifier === 'cloudflare:workers') return { url: stub('export const env = {};'), shortCircuit: true };
          if (specifier === '@/lib/proof/runtime') return { url: stub('export function getStore(){return {async getState(){return null}, async putState(key){(globalThis.proScannerState.puts||=[]).push(key);}}} export function settings(){return {rpcUrl:"https://api.mainnet.solana.com"};}'), shortCircuit: true };
          if (specifier === '@/lib/proof/access') return { url: stub('export async function session(){return globalThis.proScannerState.session;}'), shortCircuit: true };
          if (specifier === '@/lib/proof/scanner-entitlements') return { url: stub('export async function workspaceEntitlement(){return {signedIn:!!globalThis.proScannerState.session, basis:globalThis.proScannerState.basis};}'), shortCircuit: true };
          if (specifier === '@/lib/proof/token-scanner') return { url: stub('export async function tokenScanner(){ if (globalThis.proScannerState.throwFeed) throw new Error("upstream"); return globalThis.proScannerState.feed; }'), shortCircuit: true };
          if (specifier === '@/lib/proof/coingecko-onchain.mjs') return { url: stub('export async function discoverEarlyPools(){ return globalThis.proScannerState.early || { pools: [], attempts: [{ ok: false }] }; }'), shortCircuit: true };
          if (specifier === '@/lib/proof/rpc-transport.mjs') return { url: stub('export function mainnetReadEndpoints(){return [];} export async function readRpc(){ throw new Error("rpc"); }'), shortCircuit: true };
          if (specifier.startsWith('@/lib/proof/')) {
            const rest = specifier.slice('@/lib/proof/'.length);
            return { url: new URL('../lib/proof/' + (/\.(?:mjs|ts)$/.test(rest) ? rest : rest + '.ts'), import.meta.url).href, shortCircuit: true };
          }
          return next(specifier, context);
        },
      });
      try {
        return await import('../app/api/scanner/route.ts');
      } finally {
        hook.deregister();
      }
    })();
  }
  return routeLoad;
}

test('a throwing token scanner is 503 and has no rows', async () => {
  const { GET, resetScannerCache } = await loadRoute();
  resetScannerCache();
  state.session = { kind: 'wallet', address: 'x', accountId: 'a' };
  state.basis = 'pass';
  state.throwFeed = true;
  const response = await GET(new Request(origin + '/api/scanner?tab=movers'));
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, 'Movers could not be read.');
  assert.equal(Object.hasOwn(body, 'rows'), false);
  state.throwFeed = false;
});

test('a failed early discovery is 503 with no rows and is not cached', async () => {
  const { GET, resetScannerCache } = await loadRoute();
  resetScannerCache();
  state.session = { kind: 'wallet', address: 'x', accountId: 'a' };
  state.basis = 'pass';
  state.puts = [];
  state.early = { pools: [], attempts: [{ ok: false }] };
  const early = new Request(origin + '/api/scanner?tab=early');
  const first = await GET(early);
  assert.equal(first.status, 503);
  const body = await first.json();
  assert.equal(body.error, 'Early tokens could not be read.');
  assert.equal(Object.hasOwn(body, 'rows'), false);
  assert.equal(state.puts.includes('scanner-pro:early'), false);
  assert.equal((await GET(early)).status, 503);
  state.early = {
    pools: [{ mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', pool: 'So11111111111111111111111111111111111111112', symbol: 'USDC', ageSeconds: 3600, liquidity: 8000 }],
    attempts: [{ ok: true }],
  };
  const unread = await GET(early);
  assert.equal(unread.status, 503);
  assert.equal(Object.hasOwn(await unread.json(), 'rows'), false);
  assert.equal(state.puts.includes('scanner-pro:early'), false);
});

test('scanner api is 401 signed out, 403 for non-Pro, and 200 for Pro', async () => {
  const { GET, resetScannerCache } = await loadRoute();
  const ask = () => GET(new Request(origin + '/api/scanner?tab=movers'));
  resetScannerCache();
  state.session = null;
  assert.equal((await ask()).status, 401);
  state.session = { kind: 'wallet', address: 'x', accountId: 'a' };
  state.basis = 'credits';
  assert.equal((await ask()).status, 403);
  state.basis = 'pass';
  const now = Date.now() / 1000;
  state.feed = {
    network: 'solana', checkedAt: now,
    sources: [
      { id: 'trending-1', label: 'Trending · page 1', status: 'ok' },
      { id: 'dex-profiles', label: 'DEX Screener latest profiles', status: 'ok' },
    ],
    tokens: [{ network: 'solana', mint: 'MintA', pool: 'PoolA', symbol: 'UP', priceUsd: 2, liquidity: 50000, change: { h1: 8 }, volume: { h1: 6000 }, checkedAt: now }],
  };
  const response = await ask();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.rows[0].symbol, 'UP');
  assert.equal(body.asOf, now);
  assert.match(body.attribution, /CoinGecko/);
  assert.match(body.attribution, /GeckoTerminal/);
  assert.match(body.attribution, /DEX Screener/);
  const geckoOnly = scannerAttribution({ sources: [{ id: 'trending-1', label: 'Trending · page 1', status: 'ok' }] });
  assert.match(geckoOnly, /GeckoTerminal/);
  assert.doesNotMatch(geckoOnly, /DEX Screener/);
});
