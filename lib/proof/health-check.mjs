import { cacheAgeSeconds } from './cache-age.mjs';
import { coinGeckoPlan, ONCHAIN, requestUrl } from './coingecko-onchain.mjs';
import { claimHealthRead } from './gecko-transport.mjs';
import { rateSaltMode, readMarketAnalystDailyUsage } from './request-security.mjs';
import { PROMO_GLOBAL, promoDay } from './promo-scans.mjs';
import { mainnetReadEndpoints } from './rpc-transport.mjs';

export const HEALTH_TIMEOUT_MS = 3_000;
export const HEALTH_CACHE_MS = 60_000;
export const MARKET_PROBE_TTL_MS = 60_000;
export const HEALTH_RATE_LIMIT = 30;
const marketProbeCache = new Map();

export function clearMarketProbeCache() {
  marketProbeCache.clear();
}

/** Isolate-scoped GeckoTerminal and DexScreener probe results, including a 429. */
async function marketProbe(cache, name, now, run) {
  if (!cache) return run();
  const at = now();
  const hit = cache.get(name);
  if (hit && Number.isFinite(hit.at) && at >= hit.at && at - hit.at < MARKET_PROBE_TTL_MS) {
    if (hit.ok) return hit.value;
    throw hit.error;
  }
  try {
    const value = await run();
    cache.set(name, { at, ok: true, value });
    return value;
  } catch (error) {
    cache.set(name, { at, ok: false, error });
    throw error;
  }
}
const PUBLIC_MAINNET = 'https://api.mainnet-beta.solana.com';
const VIA = new Set(['primary', 'public', 'public fallback', 'backup']);

export const UPSTREAMS = ['coingecko', 'geckoterminal', 'dexscreener', 'rpc', 'd1'];
/** Optional market pages. A miss here is reported, and it does not degrade status by itself. */
export const OPTIONAL_UPSTREAMS = ['geckoterminal', 'dexscreener'];
const CORE_UPSTREAMS = UPSTREAMS.filter(name => !OPTIONAL_UPSTREAMS.includes(name));
const PUBLIC_PING = 'https://api.coingecko.com/api/v3/ping';
/** One Solana address proves the Analyst wallet-balances entitlement. The address is not reported. */
const WALLET_BALANCE_PROBE = '6tZT9AUcQn4iHMH79YZEXSy55kDLQ4VbA3PMtfLVNsFX';
const WALLET_PROBE_STATES = new Set(['ok', 'unauthorized', 'plan-limited', 'rate-limited', 'error', 'not-configured']);
/** `/networks/solana` is not a GeckoTerminal route and returns 404. Dexes confirms the Solana path. */
export const GECKO_TERMINAL_HEALTH_URL = 'https://api.geckoterminal.com/api/v2/networks/solana/dexes';

function safeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

export function healthToken(env) {
  const token = typeof env?.POT_HEALTH_TOKEN === 'string' ? env.POT_HEALTH_TOKEN : '';
  return /^[\x21-\x7e]{16,128}$/.test(token) ? token : '';
}

/** Open when no token is configured. A configured token must be sent as a bearer. */
export function healthAuthorized(request, env) {
  const expected = typeof env?.POT_HEALTH_TOKEN === 'string' ? env.POT_HEALTH_TOKEN : '';
  if (!expected) return true;
  if (!healthToken(env)) return false;
  const match = /^Bearer\s+(\S+)$/.exec((request.headers.get('authorization') || '').trim());
  return Boolean(match) && safeEqual(match[1], expected);
}

function allowlisted(value) {
  if (value === 'timed out' || value === 'rpc unavailable' || value === 'database unavailable' || value === 'failed') return value;
  if (/^status \d{3}$/.test(value) || /^rpc -?\d+$/.test(value)) return value;
  return 'failed';
}

/** Allowlisted probe text. Nothing from the raw message is copied through. */
export function publicError(error, _secrets = []) {
  if (!(error instanceof Error)) return 'failed';
  const name = typeof error.name === 'string' ? error.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'timed out';
  const text = typeof error.message === 'string' ? error.message : '';
  if (/\bD1_?ERROR\b/i.test(text) || /\bSQLITE(?:_ERROR)?\b/i.test(text) || /no such table/i.test(text)) return 'database unavailable';
  if (/\bdatabase unavailable\b/i.test(text)) return 'database unavailable';
  if (/\btimed out\b/i.test(text) || /\btimeout\b/i.test(text)) return 'timed out';
  if (/\brpc unavailable\b/i.test(text)) return 'rpc unavailable';
  const rpc = /\brpc\s+(-?\d+)\b/i.exec(text) || /\bRPC_(-?\d+)\b/.exec(text);
  if (rpc) return allowlisted('rpc ' + rpc[1]);
  const status = /\bstatus\s+(\d{3})\b/i.exec(text)
    || /\bHTTP(?:\/1\.[01])?\s+(\d{3})\b/i.exec(text)
    || /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+\S+\s+(\d{3})$/i.exec(text.trim());
  if (status) return allowlisted('status ' + status[1]);
  return 'failed';
}

export function takeHealthPermit(buckets, ip, now, limit = HEALTH_RATE_LIMIT) {
  const windowStart = Math.floor(now / 60_000);
  for (const key of buckets.keys()) {
    if (!String(key).endsWith(':' + windowStart)) buckets.delete(key);
  }
  const key = String(ip || 'anonymous') + ':' + windowStart;
  const used = (buckets.get(key) || 0) + 1;
  buckets.set(key, used);
  return used <= limit;
}

export function cachedHealthBody(cache, now, ttl = HEALTH_CACHE_MS) {
  if (cache?.body && Number.isFinite(cache.at) && now - cache.at < ttl && now >= cache.at) return cache.body;
  return null;
}

export function coinGeckoPlanName(env) {
  if (typeof env?.POT_COINGECKO_PRO_KEY === 'string' && env.POT_COINGECKO_PRO_KEY) return 'pro';
  if (typeof env?.POT_COINGECKO_DEMO_KEY === 'string' && env.POT_COINGECKO_DEMO_KEY) return 'demo';
  return 'none';
}

function commitOf(env) {
  const commit = typeof env?.POT_SOURCE_COMMIT === 'string' ? env.POT_SOURCE_COMMIT : '';
  return /^[0-9a-f]{7,40}$/i.test(commit) ? commit : null;
}

function secretsOf(env) {
  return [env?.POT_HEALTH_TOKEN, env?.POT_COINGECKO_PRO_KEY, env?.POT_COINGECKO_DEMO_KEY, env?.POT_RPC_URL]
    .filter(value => typeof value === 'string' && value.length >= 8);
}

async function timed(run, timeoutMs, now, secrets) {
  const started = now();
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const extra = await run(signal);
    const via = VIA.has(extra?.via) ? extra.via : null;
    const primaryError = extra?.primaryError ? publicError(extra.primaryError instanceof Error ? extra.primaryError : new Error('failed')) : null;
    return {
      ok: true,
      latencyMs: Math.max(0, now() - started),
      lastError: null,
      ...(via ? { via } : {}),
      ...(primaryError ? { primaryError } : {}),
    };
  } catch (error) {
    const failed = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? new Error('timed out') : error;
    return { ok: false, latencyMs: Math.max(0, now() - started), lastError: publicError(failed, secrets) };
  }
}

async function expectOk(response) {
  if (!response || response.ok !== true) throw new Error('status ' + (response?.status || 0));
}

/** Status and HTTP status only. The key, headers, and response body stay out. */
export function walletBalanceProbeResult(status) {
  if (status == null) return { state: 'not-configured', status: null };
  const code = Number.isInteger(status) && status >= 0 && status <= 599 ? status : 0;
  const state = code >= 200 && code < 300 ? 'ok'
    : code === 401 ? 'unauthorized'
    : code === 402 || code === 403 ? 'plan-limited'
    : code === 429 ? 'rate-limited'
    : 'error';
  return { state, status: code };
}

export function publicWalletProbe(value) {
  const state = WALLET_PROBE_STATES.has(value?.state) ? value.state : '';
  if (!state) return null;
  const status = value.status == null ? null : walletBalanceProbeResult(value.status).status;
  return { state, status: state === 'not-configured' ? null : status };
}

async function readWalletBalanceProbe(env, fetchImpl, signal) {
  const pro = typeof env?.POT_COINGECKO_PRO_KEY === 'string' ? env.POT_COINGECKO_PRO_KEY : '';
  if (!pro) return walletBalanceProbeResult(null);
  const plan = coinGeckoPlan({ pro });
  const url = requestUrl(plan, { path: ONCHAIN.walletBalances(WALLET_BALANCE_PROBE), query: { networks: 'solana', per_page: '1' } });
  try {
    const response = await fetchImpl(String(url), {
      method: 'GET',
      headers: { accept: 'application/json', [plan.header]: plan.key },
      signal,
      redirect: 'manual',
    });
    if (response?.body && typeof response.body.cancel === 'function') await response.body.cancel().catch(() => {});
    return walletBalanceProbeResult(Number(response?.status) || 0);
  } catch {
    return walletBalanceProbeResult(0);
  }
}

function coinGeckoProbe(env) {
  const pro = typeof env?.POT_COINGECKO_PRO_KEY === 'string' ? env.POT_COINGECKO_PRO_KEY : '';
  const demo = typeof env?.POT_COINGECKO_DEMO_KEY === 'string' ? env.POT_COINGECKO_DEMO_KEY : '';
  const headers = { accept: 'application/json' };
  let url = 'https://api.coingecko.com/api/v3/ping';
  if (pro) {
    url = 'https://pro-api.coingecko.com/api/v3/ping';
    headers['x-cg-pro-api-key'] = pro;
  } else if (demo) headers['x-cg-demo-api-key'] = demo;
  return { url, headers };
}

export async function buildHealth(options = {}) {
  // The health slice is reserved. A full slice does not borrow core or non-core, and it does not invent a down status.
  const release = claimHealthRead(options.budget) || (() => {});
  return buildHealthAdmitted(options).finally(() => release());
}

async function buildHealthAdmitted({ env = {}, store, fetchImpl = fetch, now = Date.now, timeoutMs = HEALTH_TIMEOUT_MS, marketAgeSec, scannerAgeSec, cacheProbes = false } = {}) {
  const clock = typeof now === 'function' ? now : () => now;
  const secrets = secretsOf(env);
  const configuredRpc = typeof env.POT_RPC_URL === 'string' && env.POT_RPC_URL.startsWith('https://') ? env.POT_RPC_URL : '';
  const rpcUrl = configuredRpc || PUBLIC_MAINNET;
  const rpcIsPublic = !configuredRpc || configuredRpc === PUBLIC_MAINNET;
  const gecko = coinGeckoProbe(env);
  const calls = {
    coingecko: async signal => {
      const keyed = Boolean(gecko.headers['x-cg-pro-api-key'] || gecko.headers['x-cg-demo-api-key']);
      const attempts = keyed
        ? [gecko, { url: PUBLIC_PING, headers: { accept: 'application/json' } }]
        : [gecko];
      let last = new Error('failed');
      let primaryError = null;
      for (let index = 0; index < attempts.length; index++) {
        try {
          const response = await fetchImpl(attempts[index].url, {
            method: 'GET', headers: attempts[index].headers, signal, redirect: 'manual',
          });
          await expectOk(response);
          if (!keyed) return { via: 'public' };
          if (index === 0) return { via: 'primary' };
          return { via: 'public fallback', primaryError };
        } catch (error) {
          if (index === 0) primaryError = error;
          last = error;
          if (signal.aborted) break;
        }
      }
      throw last;
    },
    geckoterminal: signal => marketProbe(cacheProbes ? marketProbeCache : null, 'geckoterminal', clock, () => fetchImpl(GECKO_TERMINAL_HEALTH_URL, {
      method: 'GET', headers: { accept: 'application/json' }, signal, redirect: 'manual',
    }).then(expectOk)),
    dexscreener: signal => marketProbe(cacheProbes ? marketProbeCache : null, 'dexscreener', clock, () => fetchImpl('https://api.dexscreener.com/latest/dex/search?q=SOL', {
      method: 'GET', headers: { accept: 'application/json' }, signal, redirect: 'manual',
    }).then(expectOk)),
    rpc: async signal => {
      // getHealth fails closed when a dedicated node is a few slots behind, while finalized reads still work.
      // Probe the same primary-then-public list a standard read uses, so health matches the app.
      const endpoints = mainnetReadEndpoints('getBalance', rpcUrl);
      let last = new Error('rpc unavailable');
      let primaryError = null;
      for (const endpoint of endpoints) {
        try {
          const response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [{ commitment: 'finalized' }] }),
            signal,
            redirect: 'manual',
          });
          await expectOk(response);
          const payload = await response.json();
          const code = Number.isInteger(payload?.error?.code) ? payload.error.code : null;
          if (payload?.error || !Number.isSafeInteger(payload?.result) || payload.result <= 0) {
            throw new Error(code === null ? 'rpc unavailable' : 'rpc ' + code);
          }
          if (rpcIsPublic || endpoint === rpcUrl) return { via: rpcIsPublic ? 'public' : 'primary' };
          if (primaryError) return { via: 'public fallback', primaryError };
          return { via: 'public' };
        } catch (error) {
          if (endpoint === rpcUrl) primaryError = error;
          last = error;
          if (signal.aborted) break;
        }
      }
      throw last;
    },
    d1: async () => {
      if (!store || typeof store.first !== 'function') throw new Error('database unavailable');
      const row = await store.first('SELECT 1 AS ok');
      if (!row) throw new Error('database unavailable');
    },
  };
  const [entries, walletBalances] = await Promise.all([
    Promise.all(UPSTREAMS.map(async name => [name, await timed(calls[name], timeoutMs, clock, secrets)])),
    marketProbe(cacheProbes ? marketProbeCache : null, 'coingeckoWalletBalances', clock, () => readWalletBalanceProbe(env, fetchImpl, AbortSignal.timeout(timeoutMs))),
  ]);
  const upstreams = Object.fromEntries(entries);
  for (const name of OPTIONAL_UPSTREAMS) {
    if (upstreams[name] && typeof upstreams[name] === 'object') upstreams[name].via = 'backup';
  }
  const failed = UPSTREAMS.filter(name => upstreams[name]?.ok !== true);
  const coreFailed = failed.filter(name => CORE_UPSTREAMS.includes(name));
  const saltMissing = rateSaltMode(env) !== 'configured';
  let status = coreFailed.length === 0 ? 'ok' : coreFailed.length === CORE_UPSTREAMS.length ? 'down' : 'degraded';
  if (saltMissing && status === 'ok') status = 'degraded';
  // Public GeckoTerminal and DEX Screener are backups. A 429 there is reported on the
  // check, and it does not mark CoinGecko Pro, RPC, or D1 as degraded.
  const degradedBy = failed.filter(name => !OPTIONAL_UPSTREAMS.includes(name));
  if (saltMissing && status !== 'down') degradedBy.push('rateSalt');
  const at = clock();
  const analystBudget = await readMarketAnalystDailyUsage(store, at);
  if (analystBudget.state !== 'ok') {
    if (status === 'ok') status = 'degraded';
    degradedBy.push('analystBudget');
  }
  if (status !== 'ok') {
    const errors = {};
    for (const name of degradedBy) errors[name] = name === 'rateSalt' ? 'missing' : name === 'analystBudget' ? analystBudget.state : (upstreams[name]?.lastError || 'failed');
    console.warn('health degraded', { degradedBy, errors });
  }
  for (const name of ['rpc', 'coingecko']) {
    const row = upstreams[name];
    if (row?.via !== 'public fallback') continue;
    const primaryError = publicError(new Error(typeof row.primaryError === 'string' && row.primaryError ? row.primaryError : 'failed'));
    console.warn('health public fallback', { check: name, primaryError });
  }
  let promoSaved = null;
  try { promoSaved = store?.getState ? await store.getState('promo-health:v1') : null; }
  catch { promoSaved = null; }
  const day = promoDay(at);
  const used = promoSaved?.day === day && Number.isSafeInteger(promoSaved.total) && promoSaved.total >= 0 ? promoSaved.total : promoSaved ? 0 : null;
  return {
    status,
    degradedBy,
    commit: commitOf(env),
    checkedAt: new Date(at).toISOString(),
    upstreams,
    cache: {
      marketAgeSec: Number.isSafeInteger(marketAgeSec) && marketAgeSec >= 0 ? marketAgeSec : cacheAgeSeconds('market', at),
      scannerAgeSec: Number.isSafeInteger(scannerAgeSec) && scannerAgeSec >= 0 ? scannerAgeSec : cacheAgeSeconds('scanner', at),
    },
    promo: { freeChecksUsedToday: used, siteCap: PROMO_GLOBAL },
    coingecko: { plan: coinGeckoPlanName(env) },
    coingeckoWalletBalances: publicWalletProbe(walletBalances) || { state: 'error', status: 0 },
    analystBudget,
    rateSalt: rateSaltMode(env),
  };
}

export async function handleHealth(request, deps) {
  const now = deps.now();
  const authorized = healthAuthorized(request, deps.env);
  if (!deps.public && !authorized) return { status: 401, body: { error: 'Unauthorized.' } };
  const detailed = deps.public ? Boolean(healthToken(deps.env) && authorized) : authorized;
  const ip = request.headers.get('cf-connecting-ip') || 'anonymous';
  if (!takeHealthPermit(deps.buckets, ip, now)) return { status: 429, body: { error: 'Too many requests.' } };
  const cached = cachedHealthBody(deps.cache, now);
  const body = cached || await buildHealth({
    env: deps.env,
    store: deps.store,
    fetchImpl: deps.fetchImpl,
    now,
    timeoutMs: deps.timeoutMs,
    marketAgeSec: deps.marketAgeSec,
    scannerAgeSec: deps.scannerAgeSec,
    cacheProbes: true,
  });
  if (!cached) {
    deps.cache.at = now;
    deps.cache.body = body;
  }
  return { status: 200, body: detailed ? body : publicHealthBody(body) };
}

/** Names and a sanitised ok/lastError for each check. Latency, promo, and secrets stay on the detailed body. */
export function publicHealthBody(body) {
  const status = body?.status === 'ok' || body?.status === 'degraded' || body?.status === 'down' ? body.status : 'down';
  const allowed = new Set([...UPSTREAMS, 'rateSalt', 'analystBudget']);
  const degradedBy = Array.isArray(body?.degradedBy) ? body.degradedBy.filter(name => allowed.has(name) && !OPTIONAL_UPSTREAMS.includes(name)) : [];
  const checks = {};
  for (const name of UPSTREAMS) {
    const row = body?.upstreams?.[name];
    const ok = row?.ok === true;
    const check = {
      ok,
      lastError: ok ? null : publicError(new Error(typeof row?.lastError === 'string' && row.lastError ? row.lastError : 'failed')),
    };
    if (VIA.has(row?.via)) check.via = row.via;
    if (row?.primaryError) check.primaryError = publicError(row.primaryError instanceof Error ? row.primaryError : new Error(typeof row.primaryError === 'string' ? row.primaryError : 'failed'));
    checks[name] = check;
  }
  if (body?.analystBudget && typeof body.analystBudget === 'object') {
    const budget = body.analystBudget;
    const usage = budget.state === 'exhausted' || budget.state === 'near' || budget.state === 'ok' ? budget.state : 'ok';
    const state = usage === 'near' ? 'degraded' : usage;
    const lastError = state === 'ok' ? null
      : state === 'exhausted' ? 'Analyst budget is exhausted for today.'
      : 'Analyst budget is near the daily cap.';
    checks.analystBudget = {
      ok: state === 'ok',
      lastError,
      state,
      used: Number.isSafeInteger(budget.used) && budget.used >= 0 ? budget.used : 0,
      limit: Number.isSafeInteger(budget.limit) && budget.limit > 0 ? budget.limit : 0,
      remaining: Number.isSafeInteger(budget.remaining) && budget.remaining >= 0 ? budget.remaining : 0,
    };
  }
  const probe = publicWalletProbe(body?.coingeckoWalletBalances);
  return { status, degradedBy, checks, ...(probe ? { coingeckoWalletBalances: probe } : {}) };
}

/** HEAD is a liveness response. It carries no probe body. */
export function healthHead() {
  return { status: 200, body: null };
}
