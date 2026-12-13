import { sha256 } from './store.mjs';

export async function readJsonBody(request, maxBytes = 10_000) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw Object.assign(new Error('Use an application/json request.'), { status: 415 });
  }
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw Object.assign(new Error('Request is too large.'), { status: 413 });
  if (!request.body) throw new Error('A JSON object is required.');
  const reader = request.body.getReader(), chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw Object.assign(new Error('Request is too large.'), { status: 413 }); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let input;
  try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('A valid JSON object is required.'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A JSON object is required.');
  return input;
}

export async function enforceAuthRate(store, request, action, now = Date.now(), env) {
  if (action !== 'challenge' && action !== 'verify') throw new Error('Unknown authentication action.');
  return enforceRequestRate(store, request, action, action === 'challenge' ? 12 : 30, now, 60_000, env);
}

function ipv4Identity(value) {
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(part => Number(part));
  if (numbers.some(part => part > 255)) return null;
  return numbers.join('.');
}

/** IPv6 visitors share one bucket per /64 so rotating the interface id does not reset the cap. */
export function clientRateIdentity(ip) {
  if (typeof ip !== 'string') return 'unknown';
  let value = ip.trim().toLowerCase();
  if (!value || value === 'unknown') return 'unknown';
  const zone = value.indexOf('%');
  if (zone >= 0) value = value.slice(0, zone);
  const embedded = embeddedIpv4(value);
  if (embedded) return 'v4:' + embedded;
  if (value.includes('.')) {
    const address = ipv4Identity(value);
    return address ? 'v4:' + address : 'unknown';
  }
  if (!value.includes(':')) return 'unknown';
  const halves = value.split('::');
  if (halves.length > 2) return 'unknown';
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if ([...left, ...right].some(part => !/^[0-9a-f]{1,4}$/.test(part))) return 'unknown';
  const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return 'unknown';
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return 'unknown';
  return 'v6:' + groups.slice(0, 4).map(part => part.padStart(4, '0')).join(':');
}

function embeddedIpv4(value) {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (dotted) return ipv4Identity(dotted[1]);
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(value);
  if (hexMapped) {
    const hi = Number.parseInt(hexMapped[1], 16);
    const lo = Number.parseInt(hexMapped[2], 16);
    return ipv4Identity([(hi >> 8), hi & 255, (lo >> 8), lo & 255].join('.'));
  }
  const compat = /^::(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (compat) return ipv4Identity(compat[1]);
  const nat64 = /^64:ff9b::(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (nat64) return ipv4Identity(nat64[1]);
  return null;
}

const RATE_SALT = /^[\x21-\x7e]{16,128}$/;

export function rateSaltMode(env) {
  const configured = typeof env?.POT_RATE_SALT === 'string' ? env.POT_RATE_SALT : '';
  return RATE_SALT.test(configured) ? 'configured' : 'missing';
}

/** Per-IP hashes and wallet address hashes refuse a shared label. A missing or invalid salt fails closed. */
export function rateSalt(env) {
  const configured = typeof env?.POT_RATE_SALT === 'string' ? env.POT_RATE_SALT : '';
  if (RATE_SALT.test(configured)) return configured;
  throw Object.assign(new Error('source unavailable'), { status: 503 });
}

export function configuredRateSalt(env) {
  return rateSalt(env);
}

/**
 * @param {object} store
 * @param {Request} request
 * @param {string} action
 * @param {number} limit
 * @param {number | object} [now] clock, or the worker env when duration and env are omitted
 * @param {number} [duration]
 * @param {object} [env]
 */
export async function enforceRequestRate(store, request, action, limit, now = Date.now(), duration = 60_000, env) {
  // A caller may pass the worker env in the clock slot: enforceRequestRate(store, request, action, limit, env).
  let clock = now;
  let span = duration;
  let source = env;
  if (now && typeof now === 'object') {
    source = now;
    clock = Date.now();
    span = 60_000;
  }
  // CF supplies the client IP in production. Do not trust a caller's x-real-ip.
  const identity = clientRateIdentity(request.headers.get('cf-connecting-ip') || 'unknown');
  return enforceRateWindow(store, 'auth-rate:v1:' + action + ':' + await sha256(rateSalt(source) + '\n' + identity), limit, clock, span, 'ip');
}

export const alphaDailyLimit = 8000;
export const marketDailyLimit = 15000;
export const analystDailyLimit = 20000;
export const ANALYST_BUDGET_REASON = 'CoinGecko Pro analyst budget is used for today, so this read was not sent.';

export function isAnalystBudgetError(error) {
  if (!error || error.name === 'AbortError') return false;
  return error.status === 429 || /budget/i.test(String(error.message || ''));
}

export async function readMarketAnalystDailyUsage(store, now = Date.now()) {
  const window = Math.floor(now / 86_400_000);
  let saved = null;
  try {
    if (store && typeof store.getState === 'function') saved = await store.getState('mint-market-analyst-daily:v1');
    else if (store && typeof store.first === 'function') {
      const row = await store.first('SELECT value_json FROM system_state WHERE key = ?', 'mint-market-analyst-daily:v1');
      saved = row?.value_json ? JSON.parse(row.value_json) : null;
    }
  } catch { saved = null; }
  const used = saved && Number(saved.window) === window && Number.isSafeInteger(saved.used) && saved.used >= 0 ? saved.used : 0;
  const limit = analystDailyLimit;
  const state = used >= limit ? 'exhausted' : used >= Math.floor(limit * 0.9) ? 'near' : 'ok';
  return { state, used, limit, remaining: Math.max(0, limit - used) };
}
export const xDailyLimit = 400;
export const trendingDailyLimit = 400;
export const launchDailyLimit = 2000;
export const fundingDailyLimit = 1000;
export const explainDailyLimit = 500;
export const ipDailyLimits = {
  'mint-quick-check-day': 40,
  'mint-x-mentions-day': 8,
  'mint-market-snapshot-day': 40,
  'live-launch-receipt-day': 200,
  'launch-funding-day': 6,
  'trending-example-day': 30,
  'token-info-day': 40,
  'token-search-day': 30,
  'holders-day': 200,
  'explain-day': 200,
  'share-card-day': 30,
  'market-depth-day': 30,
  'wallet-health-day': 100,
  'wallet-health-revoke-day': 12,
  'wallet-health-revoke-status-day': 12,
  'wallet-health-card-day': 30,
};

export const walletHealthDailyLimit = 2000;
export const walletRevokeDailyLimit = 80;

export function enforceWalletHealthDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'wallet-health-daily:v1', walletHealthDailyLimit, now, 86_400_000);
}

export function enforceWalletRevokeDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'wallet-revoke-daily:v1', walletRevokeDailyLimit, now, 86_400_000);
}

export function enforceWalletRevokeStatusDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'wallet-revoke-status-daily:v1', walletRevokeDailyLimit, now, 86_400_000);
}

export function enforceAlphaDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'mint-alpha-daily:v1', alphaDailyLimit, now, 86_400_000);
}

export function enforceMarketSnapshotDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'mint-market-daily:v1', marketDailyLimit, now, 86_400_000);
}

export function enforceMarketAnalystDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'mint-market-analyst-daily:v1', analystDailyLimit, now, 86_400_000);
}

export function enforceMintXDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'mint-x-links-daily:v1', xDailyLimit, now, 86_400_000);
}

export function enforceTrendingExampleDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'alpha-trending-daily:v1', trendingDailyLimit, now, 86_400_000);
}

export function enforceLaunchReceiptDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'alpha-launch-receipt-daily:v1', launchDailyLimit, now, 86_400_000);
}

export function enforceLaunchFundingDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'alpha-launch-funding-daily:v1', fundingDailyLimit, now, 86_400_000);
}

export function enforceExplainDailyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'alpha-explain-daily:v1', explainDailyLimit, now, 86_400_000);
}

export function enforceProofSpotlightHourlyRate(store, now = Date.now()) {
  return enforceRateWindow(store, 'alpha-proof-spotlight-hour:v1', 2, now, 3_600_000);
}

async function enforceRateWindow(store, key, limit, now, duration, scope = 'site') {
  const window = Math.floor(now / duration);
  const at = new Date(now).toISOString();
  const result = await store.run(`INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=json_object('window',?,'used',
      CASE WHEN json_extract(system_state.value_json,'$.window')=? THEN json_extract(system_state.value_json,'$.used')+1 ELSE 1 END), updated_at=?
    WHERE json_extract(system_state.value_json,'$.window')<>? OR json_extract(system_state.value_json,'$.used')<?`,
    key, JSON.stringify({ window, used: 1 }), at, window, window, at, window, limit);
  if (result.meta.changes !== 1) {
    const retryMinutes = Math.max(1, Math.ceil((duration - (now % duration)) / 60_000));
    throw Object.assign(new Error('Too many requests. Wait a minute and try again.'), { status: 429, retryMinutes, scope });
  }
}

export function securityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (headers.get('content-type')?.includes('text/html') && !headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', "base-uri 'self'; object-src 'none'; img-src 'self' data: https://pbs.twimg.com https://coin-images.coingecko.com https://assets.geckoterminal.com; font-src 'self'; form-action 'self'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
