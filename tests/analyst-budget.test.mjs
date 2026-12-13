import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealth, publicHealthBody } from '../lib/proof/health-check.mjs';
const WALLET_PROBE_STATES = ['ok', 'unauthorized', 'plan-limited', 'rate-limited', 'error', 'not-configured'];
function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function walletProbeShaped(probe) {
  if (!plainObject(probe) || Object.keys(probe).join() !== 'state,status') return false;
  if (!WALLET_PROBE_STATES.includes(probe.state)) return false;
  return probe.status === null || (Number.isInteger(probe.status) && probe.status >= 0 && probe.status <= 599);
}
function healthBodyShaped(body) {
  if (!plainObject(body)) return false;
  const keys = Object.keys(body).join();
  const withProbe = keys === 'status,degradedBy,checks,coingeckoWalletBalances';
  if (keys !== 'status,degradedBy,checks' && !withProbe) return false;
  if (!['ok', 'degraded', 'down'].includes(body.status)) return false;
  const named = Array.isArray(body.degradedBy) && body.degradedBy.every(name => typeof name === 'string' && /^[A-Za-z0-9]+$/.test(name));
  const checks = body.checks;
  const checkRows = checks && typeof checks === 'object' && !Array.isArray(checks) ? Object.values(checks) : [];
  const shaped = checkRows.length > 0 && checkRows.every(row => row && typeof row.ok === 'boolean' && (row.lastError === null || typeof row.lastError === 'string'));
  return Boolean(named && shaped && (!withProbe || walletProbeShaped(body.coingeckoWalletBalances)));
}
import { fetchMarketDepth } from '../lib/proof/market-depth.mjs';
import { loadHolderMap } from '../lib/proof/holder-map.mjs';
import { fetchTokenInfo, loadTokenInfo } from '../lib/proof/token-info.mjs';
import { fetchMintMarket } from '../lib/proof/mint-market-snapshot.mjs';
import { analystDailyLimit, marketDailyLimit, readMarketAnalystDailyUsage } from '../lib/proof/request-security.mjs';
import { poolProviderPartial } from '../lib/proof/token-page.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const now = Date.parse('2026-12-12T19:25:39Z');
const window = Math.floor(now / 86_400_000);
const budgetError = () => { throw Object.assign(new Error('budget exhausted'), { status: 429, retryMinutes: 40 }); };

test('analyst and market daily caps are no longer a few hundred calls', () => {
  assert.equal(analystDailyLimit, 20000);
  assert.equal(marketDailyLimit, 15000);
});

test('analyst usage is read without writing the counter', async () => {
  let writes = 0;
  const store = {
    async getState() { return { window, used: 200 }; },
    async putState() { writes += 1; },
    async run() { writes += 1; },
  };
  const first = await readMarketAnalystDailyUsage(store, now);
  const second = await readMarketAnalystDailyUsage(store, now);
  assert.deepEqual(first, { state: 'ok', used: 200, limit: 20000, remaining: 19800 });
  assert.deepEqual(second, first);
  assert.equal(writes, 0);
  const near = await readMarketAnalystDailyUsage({ async getState() { return { window, used: 18000 }; } }, now);
  assert.equal(near.state, 'near');
  assert.equal(near.remaining, 2000);
  const spent = await readMarketAnalystDailyUsage({ async getState() { return { window, used: 20000 }; } }, now);
  assert.equal(spent.state, 'exhausted');
  assert.equal(spent.remaining, 0);
});

function healthStore(used) {
  return {
    async first() { return { ok: 1 }; },
    async getState(key) {
      if (key === 'mint-market-analyst-daily:v1') return { window, used };
      return null;
    },
  };
}

test('health is degraded when the analyst budget is near or spent, and ok underneath', async () => {
  const env = { POT_COINGECKO_PRO_KEY: 'not-a-real-key', POT_RPC_URL: 'https://rpc.example/v1', POT_RATE_SALT: 'rate-salt-value-16' };
  const fetchImpl = async url => {
    const href = String(url);
    if (href.includes('geckoterminal') || href.includes('dexscreener')) return { ok: false, status: 429 };
    return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
  };
  const open = await buildHealth({ env, store: healthStore(100), fetchImpl, now: () => now, timeoutMs: 50 });
  assert.equal(open.status, 'ok');
  assert.deepEqual(open.degradedBy, []);
  assert.equal(open.analystBudget.state, 'ok');
  const pubOpen = publicHealthBody(open);
  assert.equal(pubOpen.status, 'ok');
  assert.deepEqual(pubOpen.degradedBy, []);
  assert.equal(pubOpen.checks.analystBudget.used, 100);
  assert.equal(pubOpen.checks.analystBudget.state, 'ok');
  assert.equal(pubOpen.checks.analystBudget.ok, true);
  assert.equal(pubOpen.checks.analystBudget.lastError, null);
  assertSmoke(pubOpen);
  const near = await buildHealth({ env, store: healthStore(18000), fetchImpl, now: () => now, timeoutMs: 50 });
  assert.equal(near.status, 'degraded');
  assert.deepEqual(near.degradedBy, ['analystBudget']);
  const nearPub = publicHealthBody(near);
  assert.equal(nearPub.checks.analystBudget.state, 'degraded');
  assert.equal(nearPub.checks.analystBudget.ok, false);
  assert.equal(nearPub.checks.analystBudget.lastError, 'Analyst budget is near the daily cap.');
  assertSmoke(nearPub);
  const spent = await buildHealth({ env, store: healthStore(20000), fetchImpl, now: () => now, timeoutMs: 50 });
  assert.equal(spent.status, 'degraded');
  assert.deepEqual(spent.degradedBy, ['analystBudget']);
  assert.equal(spent.analystBudget.remaining, 0);
  const spentPub = publicHealthBody(spent);
  assert.equal(spentPub.status, 'degraded');
  assert.equal(spentPub.checks.analystBudget.state, 'exhausted');
  assert.equal(spentPub.checks.analystBudget.ok, false);
  assert.equal(spentPub.checks.analystBudget.lastError, 'Analyst budget is exhausted for today.');
  assertSmoke(spentPub);
});

/** Post-deploy smoke: every check has ok and lastError, and the body has no secret-shaped text. */
function assertSmoke(body) {
  assert.equal(healthBodyShaped(body), true);
  const row = body.checks.analystBudget;
  assert.equal(typeof row.ok, 'boolean');
  assert.equal(row.lastError === null || (typeof row.lastError === 'string' && row.lastError.length > 0), true);
  const text = JSON.stringify(body);
  assert.equal(/https?:\/\//i.test(text) || /[A-Za-z0-9+/_=-]{24,}/.test(text), false);
  assert.equal(text.includes('N/A') || text.includes('undefined'), false);
  assertRehearsal(body);
}

/** Same conditions as public-alpha-smoke.yml "Verify the built Worker without Cloudflare credentials". */
function assertRehearsal(body) {
  const checks = body.checks && typeof body.checks === 'object' ? Object.values(body.checks) : [];
  const keys = Object.keys(body).join();
  const probe = body.coingeckoWalletBalances;
  const probeOk = keys === 'status,degradedBy,checks' || (keys === 'status,degradedBy,checks,coingeckoWalletBalances' && probe && typeof probe === 'object' && !Array.isArray(probe) && Object.keys(probe).join() === 'state,status' && ['ok', 'unauthorized', 'plan-limited', 'rate-limited', 'error', 'not-configured'].includes(probe.state) && (probe.status === null || Number.isInteger(probe.status) && probe.status >= 0 && probe.status <= 599));
  assert.equal(['ok', 'degraded', 'down'].includes(body.status), true);
  assert.equal(probeOk, true);
  assert.equal(Array.isArray(body.degradedBy), true);
  assert.equal(checks.length > 0, true);
  assert.equal(checks.some(row => typeof row.ok !== 'boolean'), false);
}

test('a spent analyst budget does not call public GeckoTerminal', async () => {
  let calls = 0;
  const fetchImpl = async url => {
    calls += 1;
    assert.equal(String(url).includes('geckoterminal.com'), false);
    assert.equal(String(url).includes('dexscreener.com'), false);
    return { ok: false, status: 429 };
  };
  const info = await fetchTokenInfo(mint, { pro: 'not-a-real-key' }, fetchImpl, now, budgetError);
  assert.equal(calls, 0);
  assert.equal(info.kind, 'limited');
  assert.match(info.reason, /analyst budget is used for today/);
  const saved = { kind: 'info', address: mint, fetchedAt: '2026-12-12T18:00:00.000Z', name: 'Jupiter' };
  const cached = await loadTokenInfo(mint, {
    store: { async getState() { return saved; } },
    credentials: { pro: 'not-a-real-key' },
    fetchImpl,
    now: () => now,
    reservePro: budgetError,
  });
  assert.equal(cached.stale, true);
  assert.equal(cached.name, 'Jupiter');
  assert.equal(calls, 0);
  const holders = await loadHolderMap(mint, {
    credentials: { pro: 'not-a-real-key' },
    fetchImpl,
    reservePro: budgetError,
    store: { async getState() { return { kind: 'holders', mint, fetchedAt: '2026-12-12T18:00:00.000Z', rows: [] }; } },
    now: () => now,
  });
  assert.equal(holders.stale, true);
  assert.equal(calls, 0);
  const depth = await fetchMarketDepth(mint, undefined, '1hr', { pro: 'not-a-real-key' }, fetchImpl, now, budgetError);
  assert.equal(depth.kind, 'limited');
  assert.equal(calls, 0);
  const market = await fetchMintMarket(mint, fetchImpl, () => now, { proKey: 'not-a-real-key', reservePro: budgetError, sleep: async () => {} });
  assert.equal(market.kind, 'partial');
  assert.match(market.partials[0].label, /analyst budget is used for today/);
  assert.doesNotMatch(JSON.stringify(market), /rate-limited/);
  assert.equal(calls, 0);
});

test('backup 429 notices stay hidden when CoinGecko Pro already served the read', () => {
  const asOf = '2026-12-12T19:25:39.000Z';
  assert.equal(poolProviderPartial('GeckoTerminal', 429, asOf, { proConfigured: true, proHealthy: true }), null);
  assert.equal(poolProviderPartial('DEX Screener', 429, asOf, { proConfigured: true, proHealthy: true }), null);
  assert.match(poolProviderPartial('GeckoTerminal', 429, asOf, { proConfigured: true, proHealthy: false }).label, /GeckoTerminal is rate-limited/);
  assert.match(poolProviderPartial('DEX Screener', 429, asOf).label, /DEX Screener is rate-limited/);
});
