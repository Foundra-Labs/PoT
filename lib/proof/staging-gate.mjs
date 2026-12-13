import { PRODUCTION_ORIGIN } from './site-origins.mjs';

// Staging-only request gate. Inactive unless POT_STAGING_GATE is exactly "1",
// which the private staging deploy sets. The Sites production worker does not.

const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

export function validBasicSecret(value) {
  if (typeof value !== 'string') return false;
  const split = value.indexOf(':');
  if (split < 1) return false;
  const user = value.slice(0, split);
  const password = value.slice(split + 1);
  return /^[A-Za-z0-9._-]{1,64}$/.test(user) && /^[\x21-\x7e]{16,128}$/.test(password);
}

export function validAccessKey(value) {
  return typeof value === 'string' && /^[\x21-\x7e]{24,128}$/.test(value);
}

const loginPath = '/_pot-staging-login';
const cookieName = '__Host-pot-staging';
const sessionSeconds = 3600;
const maxFormBytes = 2048;
const utf8 = new TextEncoder();

export async function stagingGate(request, env) {
  if (!env || env.POT_STAGING_GATE !== '1') return null;
  // The monitor uses GET /api/health. Access bypass or POT_HEALTH_TOKEN covers it.
  // The staging password must not block that path on the staging or demo worker.
  if ((request.method === 'GET' || request.method === 'HEAD') && new URL(request.url).pathname === '/api/health') return null;
  const basic = typeof env.POT_STAGING_BASIC_AUTH === 'string' ? env.POT_STAGING_BASIC_AUTH : '';
  const key = typeof env.POT_STAGING_ACCESS_KEY === 'string' ? env.POT_STAGING_ACCESS_KEY : '';
  if (!validBasicSecret(basic) || (key !== '' && !validAccessKey(key))) {
    return new Response('Staging is unavailable.', { status: 503, headers: privateHeaders });
  }
  const url = new URL(request.url);
  if (url.pathname === loginPath && request.method === 'POST') {
    return login(request, url, basic);
  }
  if ((validAccessKey(key) && safeEqual(request.headers.get('x-pot-staging-key') || '', key))
    || safeEqual(basicCredentials(request), basic)
    || await validSession(request, url.origin, basic)) return null;
  if (request.method === 'GET' && !url.pathname.startsWith('/api/')
    && request.headers.get('accept')?.split(',').some(part => part.split(';')[0].trim() === 'text/html')) {
    return loginPage();
  }
  // API callers can tell an expired staging cookie from a wallet sign-out.
  // Navigation keeps the HTML form. Other requests stay a plain 401.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({
      error: 'staging_session_expired',
      message: 'Staging sign-in expired, reload to sign in again',
    }), {
      status: 401,
      headers: { ...privateHeaders, 'Content-Type': 'application/json; charset=UTF-8' },
    });
  }
  return new Response('Authentication required.', {
    status: 401,
    headers: {
      ...privateHeaders,
      'WWW-Authenticate': 'Basic realm="Proof of Touch staging", charset="UTF-8"',
    },
  });
}

function basicCredentials(request) {
  const header = request.headers.get('authorization') || '';
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header.trim());
  if (!match) return '';
  try { return atob(match[1]); }
  catch { return ''; }
}

function safeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

// This static stylesheet is permitted by its hash in the form's CSP.
const loginStyle = ':root{color-scheme:light dark;font:1rem system-ui,sans-serif;color:CanvasText;background:Canvas}main{max-width:26rem;margin:3rem auto;padding:0 1rem}label{display:grid;gap:.4rem}input,button{font:inherit;padding:.55rem .7rem}input{min-width:0}';

function loginPage(error) {
  const message = error ? '<p role="alert">Sign-in failed. Check your staging username and password.</p>' : '';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Proof of Touch staging sign-in</title><style>${loginStyle}</style></head><body><main><h1>Proof of Touch staging</h1>
${message}<form method="post" action="${loginPath}">
<p><label>Username <input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="64" required></label></p>
<p><label>Password <input type="password" name="password" autocomplete="current-password" maxlength="128" required></label></p>
<button type="submit">Sign in</button></form></main></body></html>`, {
    status: 401,
    headers: {
      ...privateHeaders,
      'Content-Type': 'text/html; charset=UTF-8',
      // Native form POSTs with no-referrer serialize Origin as null. Send only
      // the HTTPS origin so the handler can keep requiring an exact match.
      'Referrer-Policy': 'strict-origin',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; style-src 'sha256-UMqh6QdlraSRNUkORR03fQNw/PiLwlJntRTEhmTrxF8='",
    },
  });
}

async function login(request, url, basic) {
  if (url.protocol !== 'https:' || request.headers.get('origin') !== url.origin) {
    return new Response('Forbidden.', { status: 403, headers: privateHeaders });
  }
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
    return new Response('Unsupported form.', { status: 415, headers: privateHeaders });
  }
  const form = await readLoginForm(request);
  if (!form) return new Response('Invalid sign-in form.', { status: 400, headers: privateHeaders });
  const user = form.getAll('username');
  const password = form.getAll('password');
  if (user.length !== 1 || password.length !== 1
    || !validBasicSecret(user[0] + ':' + password[0])
    || !safeEqual(user[0] + ':' + password[0], basic)) return loginPage(true);

  const expiry = Math.floor(Date.now() / 1000) + sessionSeconds;
  const signer = await sessionKey(basic, ['sign']);
  const value = await crypto.subtle.sign('HMAC', signer, sessionBytes(url.origin, expiry));
  const signature = Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('');
  return new Response(null, {
    status: 303,
    headers: {
      ...privateHeaders,
      Location: url.origin === PRODUCTION_ORIGIN ? '/' : '/?view=credits',
      'Set-Cookie': `${cookieName}=${expiry}.${signature}; Path=/; Max-Age=${sessionSeconds}; Secure; HttpOnly; SameSite=Lax`,
    },
  });
}

async function readLoginForm(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let value = '';
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > maxFormBytes) {
        await reader.cancel();
        return null;
      }
      value += decoder.decode(part.value, { stream: true });
    }
    return new URLSearchParams(value + decoder.decode());
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function sessionBytes(origin, expiry) {
  return utf8.encode(`pot-staging-session-v1\n${origin}\n${expiry}`);
}

function sessionKey(basic, usages) {
  return crypto.subtle.importKey('raw', utf8.encode(basic), { name: 'HMAC', hash: 'SHA-256' }, false, usages);
}

async function validSession(request, origin, basic) {
  const cookies = (request.headers.get('cookie') || '').split(';')
    .map(part => part.trim()).filter(part => part.startsWith(cookieName + '='));
  if (cookies.length !== 1) return false;
  const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(cookies[0].slice(cookieName.length + 1));
  if (!match) return false;
  const expiry = Number(match[1]);
  const now = Math.floor(Date.now() / 1000);
  if (expiry <= now || expiry > now + sessionSeconds) return false;
  const signature = Uint8Array.from(match[2].match(/../g), byte => parseInt(byte, 16));
  const verifier = await sessionKey(basic, ['verify']);
  return crypto.subtle.verify('HMAC', verifier, signature, sessionBytes(origin, expiry));
}
