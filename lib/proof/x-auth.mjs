// X sign-in: OAuth 2.0 authorization code with PKCE (S256) as a confidential client.
// The client secret is read from the environment at call time and is never logged.
import { shareOrigin } from './site-origins.mjs';
import { sha256 } from './store.mjs';

export const X_AUTHORIZE = 'https://x.com/i/oauth2/authorize';
export const X_TOKEN = 'https://api.x.com/2/oauth2/token';
export const X_USER = 'https://api.x.com/2/users/me';
export const X_SCOPE = 'users.read tweet.read';
export const X_COOKIE = 'pot_x_oauth';
export const X_CONFIRM_COOKIE = 'pot_x_confirm';
export const X_CONFIRM_TTL = 5 * 60 * 1000;
export const X_MAX_AGE = 600;
const encoder = new TextEncoder();

export function xCredentials(env) {
  const id = typeof env?.POT_X_CLIENT_ID === 'string' ? env.POT_X_CLIENT_ID : '';
  const secret = typeof env?.POT_X_CLIENT_SECRET === 'string' ? env.POT_X_CLIENT_SECRET : '';
  if (!id.trim() || !secret.trim()) return null;
  return { id, secret };
}

export function validXIdentity(id, handle) {
  return typeof id === 'string' && /^\d{1,20}$/.test(id)
    && typeof handle === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(handle);
}

export function safeEqual(left, right) {
  const a = encoder.encode(String(left));
  const b = encoder.encode(String(right));
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function randomVerifier() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = bytesToBase64Url(bytes);
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) throw new Error('Could not start sign-in.');
  return verifier;
}

/** S256 challenge: base64url(SHA-256(verifier)), no padding. */
export async function pkceS256(verifier) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return '';
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

export function authorizeUrl({ clientId, redirectUri, state, challenge, scope = X_SCOPE }) {
  const url = new URL(X_AUTHORIZE);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scope);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

function hmacKey(secret, usages) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usages);
}

function cookiePayload(origin, state, expiry) {
  return encoder.encode(`pot-x-oauth-v1\n${origin}\n${state}\n${expiry}`);
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(value) {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export async function sealOauthCookie(secret, origin, state, expiresAt) {
  const expiry = String(Math.floor(expiresAt / 1000));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret, ['sign']), cookiePayload(origin, state, expiry));
  const value = `${state}.${expiry}.${hex(signature)}`;
  return `${X_COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${X_MAX_AGE}`;
}

export function clearOauthCookie() {
  return `${X_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

export function hasOauthCookie(request) {
  const name = X_COOKIE + '=';
  return (request.headers.get('cookie') || '').split(';').some(part => part.trim().startsWith(name));
}

export function confirmCookie(id) {
  return `${X_CONFIRM_COOKIE}=${id}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${X_CONFIRM_TTL / 1000}`;
}

export function clearConfirmCookie() {
  return `${X_CONFIRM_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

export async function consumeConfirm(store, id, now = Date.now()) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id || '')) return null;
  const key = 'x-pending:' + await sha256(id);
  const raw = await store.first('SELECT value_json FROM system_state WHERE key=?', key);
  if (!raw?.value_json) return null;
  let row = null;
  try { row = JSON.parse(raw.value_json); } catch { row = null; }
  const deleted = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, raw.value_json);
  if (deleted.meta.changes !== 1 || !row || !(row.expires > now)) return null;
  if (typeof row.xUserId !== 'string' || typeof row.xHandle !== 'string') return null;
  return { id: row.xUserId, username: row.xHandle, ...(row.avatar ? { avatar: row.avatar } : {}) };
}

export function readConfirmId(request) {
  const name = X_CONFIRM_COOKIE + '=';
  const cookies = (request.headers.get('cookie') || '').split(';').map(part => part.trim()).filter(part => part.startsWith(name));
  if (cookies.length !== 1) return '';
  const value = cookies[0].slice(name.length);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : '';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

/** Dark confirm step. Continue and Cancel share one button style. */
export function confirmPage(handle, avatar = '') {
  const name = escapeHtml(handle);
  const image = xAvatarUrl(avatar);
  const portrait = image ? `<img src="${escapeHtml(image)}" alt="" width="64" height="64">` : '';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in</title><style>html{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#090D0C;color:#EEF4EF;font:16px/1.45 system-ui,sans-serif}main{width:min(100% - 32px,28rem)}img{display:block;width:64px;height:64px;border-radius:999px;margin-bottom:12px}a{color:#EEF4EF}button{min-height:44px;min-width:8rem;margin:12px 8px 0 0;padding:0 14px;border:1px solid #2A3330;border-radius:999px;background:#151C1A;color:#EEF4EF;font:inherit;font-weight:600}</style></head><body><main>${portrait}<h1>Sign in to Proof of Touch as @${name}?</h1><p>Only continue if you just started signing in with X on this device.</p><p><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></p><form method="post" action="/api/auth/x/confirm"><button type="submit">Continue</button><button type="submit" name="cancel" value="1">Cancel</button></form></main></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function couldntLinkPage() {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Couldn't link</title><style>html{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#090D0C;color:#EEF4EF;font:16px/1.45 system-ui,sans-serif}main{width:min(100% - 32px,28rem)}a{color:#EEF4EF}</style></head><body><main><h1>Couldn't link, try again</h1><p><a href="/">Back to Proof of Touch</a></p></main></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * @param {Request} request
 * @param {string} secret
 * @param {string} origin
 * @param {number} [now]
 * @returns {Promise<{ error: 'missing' } | { state: string, expired: boolean }>}
 */
export async function readOauthCookie(request, secret, origin, now = Date.now()) {
  const name = X_COOKIE + '=';
  const cookies = (request.headers.get('cookie') || '').split(';').map(part => part.trim()).filter(part => part.startsWith(name));
  if (cookies.length !== 1) return { error: 'missing' };
  const match = /^([A-Za-z0-9_-]{43})\.(\d{10})\.([a-f0-9]{64})$/.exec(cookies[0].slice(name.length));
  if (!match) return { error: 'missing' };
  const [, state, expiry, signature] = match;
  const verified = await crypto.subtle.verify('HMAC', await hmacKey(secret, ['verify']), hexToBytes(signature), cookiePayload(origin, state, expiry));
  if (!verified) return { error: 'missing' };
  return { state, expired: Number(expiry) * 1000 <= now };
}

const loginErrors = {
  missing: 'Sign-in could not be verified. Try again.',
  mismatch: 'Sign-in could not be verified. Try again.',
  reused: 'This sign-in link was already used. Try again.',
  expired: 'Sign-in expired. Try again.',
  denied: 'X sign-in was cancelled.',
  state: 'That sign-in link is no longer valid. Try again.',
  token: 'X sign-in could not be completed. Try again.',
  profile: 'X did not return an account. Try again.',
  store: 'We could not save this sign-in. Try again.',
  conflict: 'This X account already has its own Proof of Touch account. Sign out, then sign in with X.',
  purchases: "Both accounts have purchases, so they can't be merged automatically.",
  different: 'This session is already tied to a different X account. Sign out, then sign in with that X account.',
  limited: 'Too many sign-in attempts. Wait a minute and try again.',
};

export function xLoginMessage(code) {
  return typeof code === 'string' && Object.hasOwn(loginErrors, code) ? loginErrors[code] : '';
}

/** Registered callback. Host, the request URL, and other headers are ignored. */
export function callbackUrl(origin = shareOrigin()) {
  return origin + '/api/auth/x/callback';
}

export const X_SIGNIN_FAILED = "X sign-in didn't complete. Please try again.";

/** Browser-navigated auth routes. text/plain makes iOS Safari download bot.txt. */
export function htmlNotFound() {
  const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found</title><style>html{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#090D0C;color:#EEF4EF;font:16px/1.45 system-ui,sans-serif}main{max-width:28rem;padding:24px}a{color:#EEF4EF}</style></head><body><main><h1>Not found</h1><p>This page is not available.</p><p><a href="/">Back to Proof of Touch</a></p></main></body></html>';
  return new Response(html, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function notConfigured() {
  return htmlNotFound();
}

/**
 * Post-login redirect. Host, the request URL, and other headers are ignored.
 * @param {{ error?: string, linked?: boolean, failed?: boolean, cookies?: string[], origin?: string }} [options]
 */
export function loginRedirect({ error = '', linked = false, failed = false, cookies = [], origin = shareOrigin() } = {}) {
  const query = failed ? '' : error && loginErrors[error] ? 'x_error=' + error : linked ? 'x=linked' : '';
  const headers = new Headers();
  headers.set('Location', failed ? origin + '/?signin=failed' : origin + '/account' + (query ? '?' + query : ''));
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  headers.append('Set-Cookie', clearOauthCookie());
  return new Response(null, { status: 303, headers });
}

/**
 * @param {{ first: Function, run: Function }} store
 * @param {string} state
 * @param {number} [now]
 * @returns {Promise<{ error: 'missing' | 'reused' | 'expired' } | { verifier: string, accountId: string | null }>}
 */
export async function consumeOauthState(store, state, now = Date.now()) {
  if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) return { error: 'missing' };
  const key = 'x-oauth:' + await sha256(state);
  const raw = await store.first('SELECT value_json FROM system_state WHERE key=?', key);
  if (!raw?.value_json) return { error: 'reused' };
  let row;
  try { row = JSON.parse(raw.value_json); } catch { row = null; }
  const verifier = row?.verifier;
  const usable = typeof verifier === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(verifier) && Number.isFinite(row.expires);
  if (!usable || row.expires <= now) {
    await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, raw.value_json);
    return { error: usable ? 'expired' : 'missing' };
  }
  const consumed = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, raw.value_json);
  if (consumed.meta.changes !== 1) return { error: 'reused' };
  const accountId = typeof row.accountId === 'string' && /^[0-9a-f-]{36}$/i.test(row.accountId) ? row.accountId : null;
  return { verifier, accountId };
}

/** X documents Basic base64(client_id:client_secret), with neither part URL-encoded. */
function basicAuthorization(id, secret) {
  return 'Basic ' + btoa(String(id) + ':' + String(secret));
}

function publicTokenField(value, secrets) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
  if (!text || /[?#]|:\/\/|(?:^|[\s&#])(?:code|state)=/i.test(text)) return '';
  if (secrets.some(secret => secret && text.includes(secret))) return '';
  return text;
}

function locationHost(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value);
    if (url.username || url.password || (url.protocol !== 'https:' && url.protocol !== 'http:')) return '';
    return url.host;
  } catch { return ''; }
}

/** A 3xx or an opaque redirect is a failure. The log is the status and the Location host. */
export function rejectedRedirect(label, response) {
  if (!response) return false;
  const status = Number(response.status);
  const opaque = response.type === 'opaqueredirect';
  const redirected = opaque || (Number.isFinite(status) && (status === 0 || (status >= 300 && status < 400)));
  if (!redirected) return false;
  let host = '';
  try { host = locationHost(response.headers?.get?.('location')); } catch { host = ''; }
  let logged = 0;
  if (Number.isFinite(status)) logged = status;
  console.error(label, logged, host);
  return true;
}

export async function exchangeCode({ id, secret, code, redirectUri, verifier, fetchImpl = fetch }) {
  const secrets = [id, secret, code, verifier, redirectUri];
  let response = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetchImpl(X_TOKEN, {
        method: 'POST',
        headers: {
          Authorization: basicAuthorization(id, secret),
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
      break;
    } catch (error) {
      response = null;
      const name = publicTokenField(error?.name, secrets) || 'Error';
      const message = publicTokenField(error?.message, secrets);
      console.error('x-signin:token', 0, name, message);
      if (attempt === 1) return null;
    }
  }
  if (!response) return null;
  if (response.status >= 300 && response.status < 400) {
    const host = publicTokenField(locationHost(response.headers.get('location')), secrets);
    console.error('x-signin:token', response.status, host);
    await response.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!response.ok) {
    let error = '';
    let description = '';
    try {
      const payload = await response.json();
      error = publicTokenField(payload?.error, secrets);
      description = publicTokenField(payload?.error_description, secrets);
    } catch {
      await response?.body?.cancel?.().catch(() => {});
    }
    console.error('x-signin:token', response.status || 0, error, description);
    return null;
  }
  let payload;
  try { payload = await response.json(); } catch { return null; }
  const token = payload?.access_token;
  if (typeof token !== 'string' || token.length < 1 || token.length > 4096) return null;
  return token;
}

/** https profile image on pbs.twimg.com only. Query strings are dropped. */
export function xAvatarUrl(value) {
  if (typeof value !== 'string' || value.length > 400) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hostname !== 'pbs.twimg.com') return '';
    if (!url.pathname.startsWith('/profile_images/') || url.pathname.includes('..')) return '';
    return url.origin + url.pathname;
  } catch { return ''; }
}

export async function readXUser(accessToken, fetchImpl = fetch) {
  const url = new URL(X_USER);
  url.searchParams.set('user.fields', 'profile_image_url');
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  } catch { return null; }
  if (!response || (response.status >= 300 && response.status < 400) || !response.ok) {
    await response?.body?.cancel?.().catch(() => {});
    return null;
  }
  let payload;
  try { payload = await response.json(); } catch { return null; }
  const id = payload?.data?.id;
  const username = payload?.data?.username;
  if (!validXIdentity(id, username)) return null;
  const avatar = xAvatarUrl(payload?.data?.profile_image_url);
  return avatar ? { id, username, avatar } : { id, username };
}
