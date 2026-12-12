// X reply bot. Off unless POT_X_BOT_ENABLED is exactly "true".
// Refresh tokens are stored encrypted. This module never logs credentials.
import { rankCashtags, ticker } from './cashtag.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { openSecret, sealSecret } from './private-vault.mjs';
import { canonicalJson } from './store.mjs';
import { fetchTokenSearch } from './token-search.mjs';
import { COINGECKO_CREDIT } from './token-info.mjs';
import { VERDICT_LABELS } from './token-page.mjs';
import { X_TOKEN, rejectedRedirect, safeEqual, xCredentials } from './x-auth.mjs';

export const X_BOT_USER_DAILY_CAP = 5;
/** Lifetime 🔎 replies for a Free X account. Reconnecting does not mint another. */
export const X_REPLY_FREE_CREDITS = 1;
/** Lifetime 🔎 replies granted once to a Pro account. There is no Elite tier. */
export const X_REPLY_PRO_CREDITS = 5;
const REFRESH_KEY = 'x-bot:refresh';
const SINCE_KEY = 'x-bot:since-id';
const REFRESH_SCOPE = 'x-bot-refresh';
const encoder = new TextEncoder();
const verdicts = new Set(VERDICT_LABELS);
const schemeOrWww = /(?:https?:\/\/|www\.)\S+/i;
// Letter TLDs of any length, including uncommon ones. A numeric.numeric token such as 1.25 is not a domain.
const bareDomain = /(?:^|[^a-z0-9-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?![a-z0-9-])/i;

export function xBotEnabled(env) {
  return env?.POT_X_BOT_ENABLED === 'true';
}

/** X user id the reply bot treats as botId. Empty until POT_X_BOT_USER_ID is set. */
export function xBotAccountId(env) {
  const id = typeof env?.POT_X_BOT_USER_ID === 'string' ? env.POT_X_BOT_USER_ID.trim() : '';
  return /^\d{1,20}$/.test(id) ? id : '';
}

export function xBotDailyCap(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,2}$/.test(value)) return null;
  const cap = Number(value);
  return cap >= 1 && cap <= 200 ? cap : null;
}

export function textHasUrl(text) {
  const value = String(text ?? '');
  try { return schemeOrWww.test(value) || bareDomain.test(value); }
  catch { return true; }
}

function clock(iso) {
  const time = Date.parse(iso || '');
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  return String(date.getUTCHours()).padStart(2, '0') + ':' + String(date.getUTCMinutes()).padStart(2, '0') + ' UTC';
}

function usableSecret(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 4096 && !/\s/.test(value);
}

function basicAuthorization(id, secret) {
  return 'Basic ' + btoa(encodeURIComponent(id) + ':' + encodeURIComponent(secret));
}

export async function botRefreshKey(secret) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode('proof-of-touch:x-bot-refresh:v1\n' + secret));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The first token after 🔎. A mint is exact. A cashtag is resolved later. */
export function parseXMention(text) {
  if (typeof text !== 'string' || text.length < 1 || text.length > 1000) return null;
  const mark = text.indexOf('🔎');
  if (mark < 0) return null;
  const rest = text.slice(mark + '🔎'.length).replace(/^\uFE0F/, '').trimStart();
  const raw = rest.split(/\s+/)[0] || '';
  const token = raw.replace(/[.,!?;:)\]}>]+$/g, '');
  if (!token || token.length > 80 || /https?:\/\//i.test(token) || token.includes('/')) return null;
  if (token.startsWith('$')) {
    const symbol = ticker(token);
    return symbol ? { kind: 'cashtag', cashtag: '$' + symbol, symbol } : null;
  }
  return isMintAddress(token) ? { kind: 'mint', mint: token } : null;
}

/** One exact mint, or one exact cashtag match. Several mints stay unresolved. */
export async function resolveXMention(parsed, search) {
  if (!parsed) return null;
  if (parsed.kind === 'mint') return isMintAddress(parsed.mint) ? parsed.mint : null;
  if (parsed.kind !== 'cashtag' || typeof search !== 'function') return null;
  let result;
  try { result = await search(parsed.symbol); } catch { return null; }
  if (!result || result.kind !== 'matches' || !Array.isArray(result.candidates)) return null;
  const ranked = rankCashtags(parsed.cashtag, [], result.candidates.map(row => ({
    mint: row?.mint, symbol: row?.symbol, name: row?.name, liquidity: row?.liquidityUsd,
    volume: row?.volume, verified: row?.verified === true,
  })));
  return ranked.length === 1 && isMintAddress(ranked[0].mint) ? ranked[0].mint : null;
}

function incomplete(model) {
  if (!model || model.unavailable === true || model.marketUnread === true) return true;
  if (Array.isArray(model.figures) && model.figures.some(row => row?.source === 'partial')) return true;
  if (Array.isArray(model.checks) && model.checks.some(row => row?.label === 'Not read' || row?.miss)) return true;
  return false;
}

function figureLine(row) {
  if (!row || row.source === 'partial') return '';
  const evidence = typeof row.evidence === 'string' ? row.evidence.trim() : '';
  const label = typeof row.label === 'string' ? row.label.trim() : '';
  const value = typeof row.value === 'string' ? row.value.trim() : '';
  if (!evidence || !label || !value) return '';
  if (!/^[A-Za-z0-9][A-Za-z0-9 .%+-]{0,40}$/.test(label) || value.length > 80 || /[\r\n]/.test(value)) return '';
  let asOf = typeof row.asOf === 'string' ? row.asOf.trim() : '';
  if (/^\d{2}:\d{2} UTC$/.test(asOf)) asOf = 'as of ' + asOf;
  else if (/^\d{4}-\d{2}-\d{2}T/.test(asOf)) asOf = clock(asOf) ? 'as of ' + clock(asOf) : '';
  else if (!/^as of \d{2}:\d{2} UTC$/.test(asOf)) {
    const embedded = /as of (\d{2}:\d{2} UTC)/.exec(evidence) || /as of (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/.exec(evidence);
    asOf = embedded ? (embedded[1].includes('T') ? 'as of ' + clock(embedded[1]) : 'as of ' + embedded[1]) : '';
  }
  if (!asOf) return '';
  const line = label + ' ' + value + ' ' + asOf;
  return textHasUrl(line) || textHasUrl(value) || textHasUrl(label) ? '' : line;
}

/** Verdict, evidenced figures with an as-of time, and the CoinGecko credit. No URL. */
export function composeXReply(model) {
  const fallback = 'Not checked\n' + COINGECKO_CREDIT;
  let verdict = typeof model?.label === 'string' ? model.label.trim() : '';
  if (!verdicts.has(verdict)) verdict = 'Not checked';
  if (verdict === 'Clean' && incomplete(model)) verdict = 'Not checked';
  const symbol = typeof model?.symbol === 'string' && /^[A-Za-z0-9]{1,12}$/.test(model.symbol)
    ? '$' + model.symbol.toUpperCase() : '';
  const head = symbol ? symbol + ' — ' + verdict : verdict;
  const lines = [head];
  for (const row of Array.isArray(model?.figures) ? model.figures : []) {
    const line = figureLine(row);
    if (!line) continue;
    const next = [...lines, line, COINGECKO_CREDIT].join('\n');
    if (next.length > 280) break;
    lines.push(line);
  }
  lines.push(COINGECKO_CREDIT);
  const text = lines.join('\n');
  if (textHasUrl(text) || text.length > 280 || /\bClean\b/.test(text) && verdict !== 'Clean') return fallback;
  return text;
}

export async function xReplyOptedIn(store, xUserId) {
  if (!/^\d{1,20}$/.test(xUserId || '')) return false;
  try { return (await store.getState('x-reply-optin:' + xUserId)) === true; }
  catch { return false; }
}

export async function xReplyCredits(store, xUserId) {
  if (!/^\d{1,20}$/.test(xUserId || '')) return 0;
  try {
    const value = await store.getState('x-reply-credit:' + xUserId);
    return Number.isInteger(value) && value > 0 ? value : 0;
  } catch { return 0; }
}

/** Grant the allowance only when this X id has never had a credit row. The cap row is also written once. */
export async function grantXReplyCredit(store, xUserId, allowance, now = Date.now()) {
  if (!/^\d{1,20}$/.test(xUserId || '') || !Number.isInteger(allowance) || allowance < 1) return xReplyCredits(store, xUserId);
  const key = 'x-reply-credit:' + xUserId;
  const stamp = new Date(now).toISOString();
  await store.run(
    'INSERT INTO system_state(key,value_json,updated_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM system_state WHERE key=?)',
    key, String(allowance), stamp, key);
  await store.run(
    'INSERT INTO system_state(key,value_json,updated_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM system_state WHERE key=?)',
    'x-reply-credit-cap:' + xUserId, String(allowance), stamp, 'x-reply-credit-cap:' + xUserId);
  return xReplyCredits(store, xUserId);
}

export async function takeXReplyCredit(store, xUserId, now = Date.now()) {
  if (!/^\d{1,20}$/.test(xUserId || '')) return false;
  const stamp = new Date(now).toISOString();
  const updated = await store.run(
    'UPDATE system_state SET value_json=CAST(CAST(value_json AS INTEGER)-1 AS TEXT),updated_at=? WHERE key=? AND CAST(value_json AS INTEGER)>0',
    stamp, 'x-reply-credit:' + xUserId);
  return updated.meta.changes === 1;
}

async function replyCreditCap(store, xUserId, now) {
  try {
    const saved = await store.getState('x-reply-credit-cap:' + xUserId);
    if (Number.isInteger(saved) && saved >= 1 && saved <= X_REPLY_PRO_CREDITS) return saved;
  } catch { /* Fall through to the pass that was current when this account opted in. */ }
  return await activeProForX(store, xUserId, now) ? X_REPLY_PRO_CREDITS : X_REPLY_FREE_CREDITS;
}

/** Put back one credit for this mention. A second call for the same mention does nothing, and the balance never passes the allowance. */
export async function restoreXReplyCredit(store, xUserId, now = Date.now(), mentionId = '') {
  if (!/^\d{1,20}$/.test(xUserId || '')) return false;
  const stamp = new Date(now).toISOString();
  if (/^\d{1,20}$/.test(mentionId || '')) {
    const marker = 'x-reply-restore:' + mentionId;
    const inserted = await store.run(
      'INSERT INTO system_state(key,value_json,updated_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM system_state WHERE key=?)',
      marker, '1', stamp, marker);
    if (inserted.meta.changes !== 1) return false;
  }
  const cap = await replyCreditCap(store, xUserId, now);
  const updated = await store.run(
    'UPDATE system_state SET value_json=CAST(CAST(value_json AS INTEGER)+1 AS TEXT),updated_at=? WHERE key=? AND CAST(value_json AS INTEGER)<?',
    stamp, 'x-reply-credit:' + xUserId, cap);
  return updated.meta.changes === 1;
}

/** Active Pro pass for the X user id linked by Sign in with X. Anyone else is ignored. */
export async function activeProForX(store, xUserId, now = Date.now()) {
  if (!/^\d{1,20}$/.test(xUserId || '')) return null;
  let mapping;
  try { mapping = await store.getState('account:x:' + xUserId); } catch { return null; }
  const id = mapping?.id;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  let account;
  try { account = await store.getState('account:profile:' + id); } catch { return null; }
  if (!account || account.id !== id || account.xUserId !== xUserId) return null;
  const pass = 'scan-month:' + id + ':';
  let row;
  try {
    row = await store.first('SELECT MAX(CAST(value_json AS INTEGER)) expires FROM system_state WHERE key>=? AND key<?', pass, pass.slice(0, -1) + ';');
  } catch { return null; }
  return Number(row?.expires) > now ? { id } : null;
}

function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

export async function claimXReply(store, { mentionId, xUserId, now, userCap = X_BOT_USER_DAILY_CAP, globalCap }) {
  if (!/^\d{1,20}$/.test(mentionId || '') || !/^\d{1,20}$/.test(xUserId || '')) return 'skip';
  if (!Number.isInteger(userCap) || userCap < 1 || !Number.isInteger(globalCap) || globalCap < 1) return 'capped';
  const day = dayKey(now);
  const replyKey = 'x-bot:reply:' + mentionId;
  const userKey = 'x-bot:cap:' + xUserId + ':' + day;
  const globalKey = 'x-bot:cap:all:' + day;
  const stamp = new Date(now).toISOString();
  const marker = canonicalJson({ status: 'claimed' });
  const inserted = await store.run(
    `INSERT INTO system_state(key,value_json,updated_at)
     SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM system_state WHERE key=?)
     AND COALESCE((SELECT CAST(value_json AS INTEGER) FROM system_state WHERE key=?),0)<?
     AND COALESCE((SELECT CAST(value_json AS INTEGER) FROM system_state WHERE key=?),0)<?`,
    replyKey, marker, stamp, replyKey, userKey, userCap, globalKey, globalCap);
  if (inserted.meta.changes !== 1) {
    const existing = await store.first('SELECT key FROM system_state WHERE key=?', replyKey);
    if (existing) return 'duplicate';
    const userCount = await store.first('SELECT CAST(value_json AS INTEGER) AS n FROM system_state WHERE key=?', userKey);
    return Number(userCount?.n) >= userCap ? 'user-cap' : 'global-cap';
  }
  const bump = `INSERT INTO system_state(key,value_json,updated_at) VALUES(?,'1',?)
    ON CONFLICT(key) DO UPDATE SET value_json=CAST(CAST(value_json AS INTEGER)+1 AS TEXT),updated_at=excluded.updated_at`;
  await store.run(bump, userKey, stamp);
  await store.run(bump, globalKey, stamp);
  return 'claimed';
}

export async function releaseXReply(store, { mentionId, xUserId, now }) {
  if (!/^\d{1,20}$/.test(mentionId || '') || !/^\d{1,20}$/.test(xUserId || '')) return false;
  const day = dayKey(now);
  const replyKey = 'x-bot:reply:' + mentionId;
  const marker = canonicalJson({ status: 'claimed' });
  const deleted = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', replyKey, marker);
  if (deleted.meta.changes !== 1) return false;
  const stamp = new Date(now).toISOString();
  for (const key of ['x-bot:cap:' + xUserId + ':' + day, 'x-bot:cap:all:' + day]) {
    await store.run(
      'UPDATE system_state SET value_json=CAST(CAST(value_json AS INTEGER)-1 AS TEXT),updated_at=? WHERE key=? AND CAST(value_json AS INTEGER)>0',
      stamp, key);
  }
  return true;
}

async function readJson(response) {
  if (!response?.ok) {
    await response?.body?.cancel?.().catch(() => {});
    return null;
  }
  try { return await response.json(); } catch { return null; }
}

async function refreshAccess({ id, secret, refreshToken, fetchImpl }) {
  let response;
  try {
    response = await fetchImpl(X_TOKEN, {
      method: 'POST',
      headers: {
        Authorization: basicAuthorization(id, secret),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: id }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  } catch { return null; }
  if (rejectedRedirect('x-reply:token', response)) {
    await response?.body?.cancel?.().catch(() => {});
    return null;
  }
  const payload = await readJson(response);
  const accessToken = payload?.access_token;
  if (!usableSecret(accessToken)) return null;
  const rotated = usableSecret(payload?.refresh_token) ? payload.refresh_token : refreshToken;
  return { accessToken, refreshToken: rotated };
}

/** Replace the sealed refresh token, including a lost marker. The env seed is not consulted. */
export async function saveBotRefresh(store, clientSecret, token) {
  if (!usableSecret(token) || typeof clientSecret !== 'string' || !clientSecret.trim()) return false;
  const hex = await botRefreshKey(clientSecret);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const sealed = canonicalJson(await sealSecret(token, hex, REFRESH_SCOPE));
      await store.run(
        'INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at',
        REFRESH_KEY, sealed, new Date().toISOString());
      return true;
    } catch { /* The new token is kept only when this write lands. */ }
  }
  return false;
}

async function loadRefresh(store, secret, seed) {
  const hex = await botRefreshKey(secret);
  // D1 is the refresh token. POT_X_BOT_REFRESH_TOKEN only seeds a row that is not there yet.
  const raw = await store.first('SELECT value_json FROM system_state WHERE key=?', REFRESH_KEY);
  if (!raw?.value_json) {
    if (!usableSecret(seed)) return null;
    const sealed = canonicalJson(await sealSecret(seed, hex, REFRESH_SCOPE));
    const inserted = await store.run(
      'INSERT INTO system_state(key,value_json,updated_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM system_state WHERE key=?)',
      REFRESH_KEY, sealed, new Date().toISOString(), REFRESH_KEY);
    if (inserted.meta.changes !== 1) return null;
    return { token: seed, raw: sealed, hex };
  }
  let parsed;
  try { parsed = JSON.parse(raw.value_json); } catch { return null; }
  if (parsed && parsed.lost === true) return { lost: true };
  try {
    const token = await openSecret(parsed, hex, REFRESH_SCOPE);
    return usableSecret(token) ? { token, raw: raw.value_json, hex } : null;
  } catch { return null; }
}

async function storeRefresh(store, hex, token, previous) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const sealed = canonicalJson(await sealSecret(token, hex, REFRESH_SCOPE));
      const updated = await store.run(
        'UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND value_json=?',
        sealed, new Date().toISOString(), REFRESH_KEY, previous);
      if (updated.meta.changes === 1) return sealed;
    } catch { /* The rotated token is only kept when this write lands. */ }
  }
  return null;
}

async function markRefreshLost(store, previous) {
  const tombstone = canonicalJson({ lost: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const updated = await store.run(
        'UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND value_json=?',
        tombstone, new Date().toISOString(), REFRESH_KEY, previous);
      if (updated.meta.changes === 1) return true;
    } catch { /* Still refuse to post with an unsaved rotation. */ }
  }
  return false;
}

async function uploadPng(fetchImpl, accessToken, bytes) {
  const auth = { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' };
  let started;
  try {
    started = await fetchImpl('https://api.x.com/2/media/upload/initialize', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ media_type: 'image/png', total_bytes: bytes.byteLength, media_category: 'tweet_image' }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  } catch { return null; }
  if (rejectedRedirect('x-reply:media', started)) {
    await started?.body?.cancel?.().catch(() => {});
    return null;
  }
  const payload = await readJson(started);
  const id = payload?.data?.id;
  if (typeof id !== 'string' || !/^\d{1,30}$/.test(id)) return null;
  const form = new FormData();
  form.set('segment_index', '0');
  form.set('media', new Blob([bytes], { type: 'image/png' }), 'card.png');
  let appended;
  try {
    appended = await fetchImpl('https://api.x.com/2/media/upload/' + id + '/append', {
      method: 'POST', headers: auth, body: form, redirect: 'manual', signal: AbortSignal.timeout(15000),
    });
  } catch { return null; }
  if (rejectedRedirect('x-reply:media', appended) || !appended?.ok) {
    await appended?.body?.cancel?.().catch(() => {});
    return null;
  }
  await appended.body?.cancel?.().catch(() => {});
  let finished;
  try {
    finished = await fetchImpl('https://api.x.com/2/media/upload/' + id + '/finalize', {
      method: 'POST', headers: auth, redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
  } catch { return null; }
  if (rejectedRedirect('x-reply:media', finished) || !finished?.ok) {
    await finished?.body?.cancel?.().catch(() => {});
    return null;
  }
  await finished.body?.cancel?.().catch(() => {});
  return id;
}

async function postReply(fetchImpl, accessToken, mentionId, text, mediaId) {
  let response;
  try {
    response = await fetchImpl('https://api.x.com/2/tweets', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        text,
        reply: { in_reply_to_tweet_id: mentionId },
        media: { media_ids: [mediaId] },
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  } catch { return false; }
  if (rejectedRedirect('x-reply:post', response) || !response?.ok) {
    await response?.body?.cancel?.().catch(() => {});
    return false;
  }
  await response.body?.cancel?.().catch(() => {});
  return true;
}

async function botUser(fetchImpl, accessToken) {
  let response;
  try {
    response = await fetchImpl('https://api.x.com/2/users/me', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  } catch { return null; }
  if (rejectedRedirect('x-reply:user', response)) {
    await response?.body?.cancel?.().catch(() => {});
    return null;
  }
  const payload = await readJson(response);
  const id = payload?.data?.id;
  return typeof id === 'string' && /^\d{1,20}$/.test(id) ? id : null;
}

async function mentions(fetchImpl, accessToken, botId, sinceId) {
  const url = new URL('https://api.x.com/2/users/' + botId + '/mentions');
  url.searchParams.set('max_results', '10');
  url.searchParams.set('tweet.fields', 'author_id');
  if (sinceId) url.searchParams.set('since_id', sinceId);
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  } catch { return null; }
  if (rejectedRedirect('x-reply:mentions', response) || !response?.ok) {
    await response?.body?.cancel?.().catch(() => {});
    return null;
  }
  let payload;
  try { payload = await response.json(); } catch { return null; }
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  return rows.filter(row => typeof row?.id === 'string' && /^\d{1,20}$/.test(row.id) && typeof row.text === 'string');
}

async function runTick(options) {
  const { env, store, fetch: fetchImpl = fetch } = options;
  const now = typeof options.now === 'function' ? options.now() : Number(options.now ?? Date.now());
  if (!xBotEnabled(env)) return { status: 'off', replied: 0 };
  const globalCap = xBotDailyCap(env?.POT_X_BOT_DAILY_CAP);
  if (!globalCap) return { status: 'capped-config', replied: 0 };
  const credentials = xCredentials(env);
  if (!credentials || !store) return { status: 'auth', replied: 0 };
  const owner = crypto.randomUUID();
  const locked = await store.acquire('x-bot:tick', owner, 110, Math.floor(now / 1000));
  if (!locked) return { status: 'busy', replied: 0 };
  try {
    const loaded = await loadRefresh(store, credentials.secret, typeof env.POT_X_BOT_REFRESH_TOKEN === 'string' ? env.POT_X_BOT_REFRESH_TOKEN.trim() : '');
    if (!loaded) return { status: 'auth', replied: 0 };
    if (loaded.lost) return { status: 'refresh-lost', replied: 0 };
    const refreshed = await refreshAccess({ ...credentials, refreshToken: loaded.token, fetchImpl });
    if (!refreshed) return { status: 'auth', replied: 0 };
    const saved = await storeRefresh(store, loaded.hex, refreshed.refreshToken, loaded.raw);
    if (!saved) {
      try { await markRefreshLost(store, loaded.raw); } catch { /* The run still stops before any post. */ }
      return { status: 'refresh-not-stored', replied: 0 };
    }
    const botId = await botUser(fetchImpl, refreshed.accessToken);
    const expectedId = xBotAccountId(env);
    if (!botId || (expectedId && !safeEqual(botId, expectedId))) return { status: 'auth', replied: 0 };
    const since = await store.getState(SINCE_KEY);
    const sinceId = typeof since === 'string' && /^\d{1,20}$/.test(since) ? since : '';
    const rows = await mentions(fetchImpl, refreshed.accessToken, botId, sinceId);
    if (!rows) return { status: 'mentions', replied: 0 };
    const search = options.search || (query => fetchTokenSearch(query, {
      pro: env.POT_COINGECKO_PRO_KEY, demo: env.POT_COINGECKO_DEMO_KEY,
    }, fetchImpl));
    const readReceipt = options.readReceipt || (async mint => {
      const { loadStoredReceipt } = await import('./verdict-receipt.mjs');
      return loadStoredReceipt(store, mint);
    });
    const renderCard = options.renderCard || (async model => {
      const [{ renderVerdictCard }, { proofMarkDataUrl }] = await Promise.all([
        import('./verdict-og.mjs'), import('./brand-image.mjs'),
      ]);
      return renderVerdictCard(model, proofMarkDataUrl);
    });
    let replied = 0;
    let cursor = sinceId;
    const ordered = [...rows].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    for (const tweet of ordered) {
      if (cursor && BigInt(tweet.id) <= BigInt(cursor)) continue;
      const author = typeof tweet.author_id === 'string' ? tweet.author_id : '';
      let stop = false;
      if (author && author !== botId && /^\d{1,20}$/.test(author)) {
        const parsed = parseXMention(tweet.text);
        const opted = parsed ? await xReplyOptedIn(store, author) : false;
        const mint = opted ? await resolveXMention(parsed, search) : null;
        if (parsed && opted && mint) {
          const taken = await takeXReplyCredit(store, author, now);
          if (!taken) {
            cursor = tweet.id;
            await store.putState(SINCE_KEY, cursor);
            continue;
          }
          const model = await readReceipt(store, mint);
          const text = composeXReply(model);
          if (!textHasUrl(text)) {
            const claim = await claimXReply(store, { mentionId: tweet.id, xUserId: author, now, globalCap });
            if (claim !== 'claimed') await restoreXReplyCredit(store, author, now, tweet.id);
            if (claim === 'global-cap') { stop = true; }
            else if (claim === 'claimed') {
              let mediaId = null;
              try {
                const png = await renderCard(model);
                if (png instanceof Uint8Array && png.byteLength >= 8 && png.byteLength <= 5_000_000) {
                  mediaId = await uploadPng(fetchImpl, refreshed.accessToken, png);
                }
              } catch { mediaId = null; }
              if (!mediaId) {
                await releaseXReply(store, { mentionId: tweet.id, xUserId: author, now });
                await restoreXReplyCredit(store, author, now, tweet.id);
                break;
              }
              const posted = await postReply(fetchImpl, refreshed.accessToken, tweet.id, text, mediaId);
              if (posted) replied += 1;
              else {
                await releaseXReply(store, { mentionId: tweet.id, xUserId: author, now });
                await restoreXReplyCredit(store, author, now, tweet.id);
                break;
              }
            }
          } else {
            await restoreXReplyCredit(store, author, now, tweet.id);
          }
        }
      }
      if (stop) break;
      cursor = tweet.id;
      await store.putState(SINCE_KEY, cursor);
    }
    return { status: 'ok', replied };
  } finally {
    await store.release('x-bot:tick', owner).catch(() => {});
  }
}

export async function runXReplyBot(options = {}) {
  try { return await runTick(options); }
  catch { return { status: 'failed', replied: 0 }; }
}
