// Brand-account connect for the X reply bot. Tokens are never logged or returned.
import { session } from './access.ts';
import { shareOrigin } from './site-origins.mjs';
import { canonicalJson, sha256 } from './store.mjs';
import {
  X_TOKEN, authorizeUrl, htmlNotFound, pkceS256, randomVerifier, readXUser, rejectedRedirect, safeEqual, xCredentials,
} from './x-auth.mjs';
import { saveBotRefresh, xBotAccountId } from './x-reply-bot.mjs';

export const X_BOT_SCOPE = 'tweet.read tweet.write users.read offline.access media.write';
export const X_BOT_STATE_TTL = 10 * 60 * 1000;
const STATE_PREFIX = 'x-bot-oauth:';

export function botCallbackUrl() {
  return shareOrigin() + '/api/auth/x/bot/callback';
}

/** The signed-in X user must be exactly POT_X_BOT_USER_ID. Anything else is refusal. */
export async function brandSessionAllowed(request, env) {
  const expected = env?.POT_X_BOT_USER_ID;
  if (typeof expected !== 'string' || expected.length < 1) return false;
  const signed = await session(request);
  if (!signed || signed.kind !== 'x' || typeof signed.xUserId !== 'string') return false;
  return signed.xUserId === expected;
}

export function botNotFound() {
  return htmlNotFound();
}

export function connectedPage() {
  return new Response('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Connected</title></head><body><p>X reply bot connected.</p></body></html>', {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=UTF-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function botConnectReady(env) {
  return Boolean(xCredentials(env) && xBotAccountId(env));
}

export async function saveBotOauthState(store, state, verifier, now = Date.now()) {
  const expires = now + X_BOT_STATE_TTL;
  const key = STATE_PREFIX + await sha256(state);
  const inserted = await store.run(
    'INSERT INTO system_state(key,value_json,updated_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM system_state WHERE key=?)',
    key, canonicalJson({ verifier, expires }), new Date(now).toISOString(), key);
  return inserted.meta.changes === 1 ? expires : null;
}

/** Delete the state on first read. A second read, or a row past its TTL, yields nothing. */
export async function consumeBotOauthState(store, state, now = Date.now()) {
  if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) return null;
  const key = STATE_PREFIX + await sha256(state);
  const raw = await store.first('SELECT value_json FROM system_state WHERE key=?', key);
  if (!raw?.value_json) return null;
  let row;
  try { row = JSON.parse(raw.value_json); } catch { row = null; }
  const verifier = row?.verifier;
  const usable = typeof verifier === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(verifier) && Number.isFinite(row.expires);
  const deleted = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, raw.value_json);
  if (deleted.meta.changes !== 1 || !usable || row.expires <= now) return null;
  return verifier;
}

function usableSecret(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 4096 && !/\s/.test(value);
}

export async function exchangeBotCode({ id, secret, code, redirectUri, verifier, fetchImpl = fetch }) {
  let response;
  try {
    response = await fetchImpl(X_TOKEN, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + btoa(encodeURIComponent(id) + ':' + encodeURIComponent(secret)),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  } catch { return null; }
  if (rejectedRedirect('x-bot:token', response) || !response?.ok) {
    await response?.body?.cancel?.().catch(() => {});
    return null;
  }
  let payload;
  try { payload = await response.json(); } catch { return null; }
  const accessToken = payload?.access_token;
  const refreshToken = payload?.refresh_token;
  if (!usableSecret(accessToken) || !usableSecret(refreshToken)) return null;
  return { accessToken, refreshToken };
}

export function botAuthorizeUrl({ clientId, state, challenge }) {
  return authorizeUrl({
    clientId, redirectUri: botCallbackUrl(), state, challenge, scope: X_BOT_SCOPE,
  });
}

export async function finishBotConnect({ store, env, code, state, fetchImpl = fetch, now = Date.now() }) {
  const credentials = xCredentials(env);
  const accountId = xBotAccountId(env);
  if (!credentials || !accountId) return botNotFound();
  const verifier = await consumeBotOauthState(store, state, now);
  if (!verifier) return botNotFound();
  const exchanged = await exchangeBotCode({
    id: credentials.id, secret: credentials.secret, code, redirectUri: botCallbackUrl(), verifier, fetchImpl,
  });
  if (!exchanged) return botNotFound();
  const user = await readXUser(exchanged.accessToken, fetchImpl);
  if (!user || !safeEqual(user.id, accountId)) return botNotFound();
  const saved = await saveBotRefresh(store, credentials.secret, exchanged.refreshToken);
  if (!saved) return botNotFound();
  return connectedPage();
}

export { randomVerifier, pkceS256 };
