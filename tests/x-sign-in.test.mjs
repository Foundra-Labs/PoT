import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { encode58 } from '../lib/proof/core.mjs';
import { exchangeCode, pkceS256, safeEqual, xCredentials, xLoginMessage, X_SCOPE } from '../lib/proof/x-auth.mjs';

const clientId = 'x-sign-in-test-client';
const clientSecret = 'x-sign-in-test-secret';
const accessToken = 'x-sign-in-test-access-token';
const refreshToken = 'x-sign-in-test-refresh-token';
const authCode = 'x-sign-in-test-code';
const origin = 'https://proofoftouch.com';
const sensitive = [clientSecret, accessToken, refreshToken, authCode];
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_RATE_SALT: 'rate-salt-value-16', POT_X_CLIENT_ID: '${clientId}', POT_X_CLIENT_SECRET: '${clientSecret}' };
`);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: fixtureUrl, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const file = /\.(?:mjs|ts|tsx|js|css)$/.test(rest) ? rest : rest + '.ts';
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:mjs|ts|tsx|js|json|css)$/.test(specifier)
    && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const start = await import('../app/api/auth/x/route.ts');
const callback = await import('../app/api/auth/x/callback/route.ts');
const account = await import('../app/api/account/route.ts');
const pricing = await import('../app/api/pricing/route.ts');
const { env, db } = await import(fixtureUrl);
const { getStore } = await import('../lib/proof/runtime.ts');
const { accountForWallet, walletAdmin } = await import('../lib/proof/accounts.ts');
const { workspaceEntitlement } = await import('../lib/proof/scanner-entitlements.ts');
const { sha256 } = await import('../lib/proof/store.mjs');
const logs = [];
const originals = {};
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  originals[level] = console[level];
  console[level] = (...args) => {
    logs.push(args.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join(' '));
    originals[level](...args);
  };
}
const calls = [];
const originalFetch = globalThis.fetch;
after(() => {
  hook.deregister();
  db.database.close();
  globalThis.fetch = originalFetch;
  for (const level of Object.keys(originals)) console[level] = originals[level];
});
beforeEach(() => {
  db.database.exec('DELETE FROM system_state; DELETE FROM leases');
  env.POT_X_CLIENT_ID = clientId;
  env.POT_X_CLIENT_SECRET = clientSecret;
  env.POT_RATE_SALT = 'rate-salt-value-16';
  delete env.POT_STAGING_GATE;
  delete env.POT_STAGING_ORIGIN;
  delete env.POT_RECEIVING_WALLET;
  calls.length = 0;
  logs.length = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body?.toString?.() || '' });
    if (String(url) === 'https://api.x.com/2/oauth2/token') {
      return Response.json({ token_type: 'bearer', access_token: accessToken, refresh_token: refreshToken });
    }
    if (new URL(String(url)).pathname === '/2/users/me') {
      return Response.json({ data: { id: '991122', name: 'Should Not Store', username: 'proofuser', description: 'do-not-store' } });
    }
    return new Response('no', { status: 404 });
  };
});

function assertClean(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of sensitive) assert.equal(text.includes(secret), false, label + ' contains ' + secret);
  assert.equal(text.includes('offline.access'), false, label);
}
function storedText() {
  return db.database.prepare('SELECT key, value_json FROM system_state').all().map(row => row.key + '=' + row.value_json).join('\n');
}
function sessions() {
  return db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'session:%'").all().map(row => JSON.parse(row.value_json));
}
async function begin(cookie = '') {
  const response = await start.GET(new Request(origin + '/api/auth/x', { headers: cookie ? { cookie } : {} }));
  const location = response.headers.get('location') || '';
  const setCookie = response.headers.get('set-cookie') || '';
  return { response, location, url: location ? new URL(location) : null, oauth: setCookie.split(';')[0], setCookie };
}
function callbackRequest(params, cookie) {
  const url = new URL(origin + '/api/auth/x/callback');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return new Request(url, { headers: { cookie } });
}
async function walletSession() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const address = encode58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const linked = await accountForWallet(address);
  const token = crypto.randomUUID() + crypto.randomUUID();
  const verifiedAt = Date.now();
  await getStore().putState('session:' + await sha256(token), {
    address, accountId: linked.id, origin, verifiedAt, expires: verifiedAt + 86400000,
  });
  return { address, account: linked, cookie: 'pot_session=' + token };
}

test('PKCE S256 matches the public challenge vector', async () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  assert.equal(await pkceS256(verifier), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  assert.equal(await pkceS256('short'), '');
  assert.equal(safeEqual('same-state', 'same-state'), true);
  assert.equal(safeEqual('same-state', 'same-statf'), false);
  assert.equal(safeEqual('short', 'much-longer-state'), false);
  assert.equal(X_SCOPE, 'users.read tweet.read');
  assert.equal(X_SCOPE.includes('offline.access'), false);
});

test('a spoofed Host cannot change the OAuth callback or the post-login redirect', async () => {
  const response = await start.GET(new Request('https://evil.example/api/auth/x', { headers: { host: 'evil.example' } }));
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.searchParams.get('redirect_uri'), 'https://proofoftouch.com/api/auth/x/callback');
  assert.equal(location.href.includes('evil.example'), false);
  const state = location.searchParams.get('state');
  const oauth = response.headers.get('set-cookie').split(';')[0];
  const back = await callback.GET(new Request('https://evil.example/api/auth/x/callback?code=' + authCode + '&state=' + state, {
    headers: { host: 'evil.example', cookie: oauth },
  }));
  const next = back.headers.get('location');
  assert.equal(new URL(next).origin, 'https://proofoftouch.com');
  assert.match(next, /^https:\/\/proofoftouch\.com\/account$/);
  assert.equal(next.includes('evil.example'), false);
  assert.equal(sessions()[0].origin, 'https://proofoftouch.com');
  assert.equal(await walletAdmin(new Request('https://proofoftouch.com/api/account', { headers: { cookie: back.headers.getSetCookie().find(cookie => cookie.startsWith('pot_session=')).split(';')[0] } })), false);
});

test('staging OAuth keeps the callback, session and walletless invoice on staging', async () => {
  env.POT_STAGING_GATE = '1';
  const staging = 'https://staging.example';
  env.POT_STAGING_ORIGIN = staging;
  const receiving = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  env.POT_RECEIVING_WALLET = encode58(new Uint8Array(await crypto.subtle.exportKey('raw', receiving.publicKey)));
  const response = await start.GET(new Request(staging + '/api/auth/x', { headers: { host: 'evil.example' } }));
  assert.equal(response.status, 302);
  const login = new URL(response.headers.get('location'));
  const callbackUri = staging + '/api/auth/x/callback';
  assert.equal(login.searchParams.get('redirect_uri'), callbackUri);
  const state = login.searchParams.get('state');
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const result = await callback.GET(new Request(callbackUri + '?' + new URLSearchParams({ state, code: authCode }), {
    headers: { cookie },
  }));
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('location'), staging + '/account');
  assert.equal(new URLSearchParams(calls[0].body).get('redirect_uri'), callbackUri);
  assert.equal(sessions()[0].origin, staging);
  const sessionCookie = result.headers.getSetCookie().find(value => value.startsWith('pot_session=')).split(';')[0];
  const order = await pricing.POST(new Request(staging + '/api/pricing', {
    method: 'POST',
    headers: { origin: staging, cookie: sessionCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ plan: 'credits-20', rail: 'USDC' }),
  }));
  assert.equal(order.status, 200);
  const opened = await order.json();
  assert.equal(opened.asset, 'USDC');
  assert.equal(opened.status, 'waiting');
  assert.match(opened.payUrl, /^solana:/);
});

test('authorize uses the exact scope, PKCE, and a signed short-lived cookie', async () => {
  const { response, location, url, setCookie } = await begin();
  assert.equal(response.status, 302);
  assert.equal(url.origin + url.pathname, 'https://x.com/i/oauth2/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), clientId);
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/api/auth/x/callback');
  assert.equal(url.searchParams.get('scope'), 'users.read tweet.read');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const row = db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'x-oauth:%'").get();
  const saved = JSON.parse(row.value_json);
  assert.equal(url.searchParams.get('code_challenge'), await pkceS256(saved.verifier));
  assert.ok(saved.expires > Date.now() + 540000 && saved.expires < Date.now() + 660000);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=600']) assert.ok(setCookie.includes(flag), flag);
  assert.equal(setCookie.includes(saved.verifier), false);
  assertClean(location, 'authorize');
  assertClean(setCookie, 'cookie');
  assert.equal(calls.length, 0);
});

test('missing, mismatched, reused, and expired state create no session', async () => {
  const missing = await callback.GET(callbackRequest({ code: authCode, state: 'a'.repeat(43) }, ''));
  assert.equal(missing.status, 303);
  assert.match(missing.headers.get('location'), /\/account\?x_error=state$/);
  assert.match(logs.join('\n'), /x-signin:state/);
  assert.equal(sessions().length, 0);
  assert.equal(calls.length, 0);

  const started = await begin();
  const state = started.url.searchParams.get('state');
  const mismatch = await callback.GET(callbackRequest({ code: authCode, state: 'b'.repeat(43) }, started.oauth));
  assert.match(mismatch.headers.get('location'), /\/account\?x_error=state$/);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'x-oauth:%'").get().n, 1);
  assert.equal(sessions().length, 0);
  assert.equal(calls.length, 0);

  const reusedStart = await begin();
  const reusedState = reusedStart.url.searchParams.get('state');
  const first = await callback.GET(callbackRequest({ code: authCode, state: reusedState }, reusedStart.oauth));
  assert.equal(first.status, 303);
  assert.match(first.headers.get('location'), /\/account$/);
  assert.equal(sessions().length, 1);
  const again = await callback.GET(callbackRequest({ code: authCode, state: reusedState }, reusedStart.oauth));
  assert.match(again.headers.get('location'), /\/account\?x_error=state$/);
  assert.equal(sessions().length, 1);

  const expired = await begin();
  const expiredState = expired.url.searchParams.get('state');
  const row = db.database.prepare("SELECT key, value_json FROM system_state WHERE key LIKE 'x-oauth:%' ORDER BY updated_at DESC").get();
  const value = JSON.parse(row.value_json);
  value.expires = Date.now() - 1000;
  db.database.prepare('UPDATE system_state SET value_json=? WHERE key=?').run(JSON.stringify(value), row.key);
  const stale = await callback.GET(callbackRequest({ code: authCode, state: expiredState }, expired.oauth));
  assert.match(stale.headers.get('location'), /\/account\?x_error=state$/);
  assert.equal(sessions().length, 1);
  for (const response of [missing, mismatch, again, stale]) {
    assertClean(response.headers.get('location'), 'location');
    assertClean(response.headers.get('set-cookie'), 'set-cookie');
  }
  assert.equal(state.length, 43);
});

test('a bad oauth cookie confirms instead of failing', async () => {
  const { sealOauthCookie, randomVerifier } = await import('../lib/proof/x-auth.mjs');
  async function stored() {
    db.database.exec('DELETE FROM system_state; DELETE FROM leases');
    calls.length = 0;
    const state = randomVerifier();
    await getStore().putState('x-oauth:' + await sha256(state), { verifier: randomVerifier(), expires: Date.now() + 600000 });
    return state;
  }
  const expiredState = await stored();
  const expiredCookie = (await sealOauthCookie(clientSecret, origin, expiredState, Date.now() - 5000)).split(';')[0];
  const expired = await callback.GET(callbackRequest({ code: authCode, state: expiredState }, expiredCookie));
  assert.equal(expired.status, 200);
  assert.match(await expired.text(), /Only continue if you just started signing in with X/);
  assert.equal(calls.length, 2);
  assert.equal(sessions().length, 0);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'x-oauth:%'").get().n, 0);

  const badState = await stored();
  const badCookie = (await sealOauthCookie('wrong-secret-value', origin, badState, Date.now() + 600000)).split(';')[0];
  assert.equal((await callback.GET(callbackRequest({ code: authCode, state: badState }, badCookie))).status, 200);
  assert.equal(sessions().length, 0);

  const junkState = await stored();
  assert.equal((await callback.GET(callbackRequest({ code: authCode, state: junkState }, 'pot_x_oauth=not-a-cookie'))).status, 200);

  const mismatchState = await stored();
  const otherCookie = (await sealOauthCookie(clientSecret, origin, randomVerifier(), Date.now() + 600000)).split(';')[0];
  const mismatch = await callback.GET(callbackRequest({ code: authCode, state: mismatchState }, otherCookie));
  assert.equal(mismatch.status, 200);
  assert.match(await mismatch.text(), /Sign in to Proof of Touch as @proofuser/);
  assert.equal(sessions().length, 0);

  const linkedState = await stored();
  const wallet = await walletSession();
  const blocked = await callback.GET(callbackRequest({ code: authCode, state: linkedState }, wallet.cookie + '; pot_x_oauth=not-a-cookie'));
  assert.match(await blocked.text(), /Couldn't link, try again/);
  assert.equal(calls.length, 0);
});

test('each provider failure redirects without a session or stored token', async () => {
  async function fail(name, setup) {
    calls.length = 0;
    const started = await begin();
    const state = started.url.searchParams.get('state');
    setup();
    const response = await callback.GET(callbackRequest({ code: authCode, state, ...setup.params }, started.oauth));
    assert.equal(response.status, 303, name);
    assert.match(response.headers.get('location'), new RegExp('/account\\?x_error=' + name + '$'), name);
    assert.match(logs.join('\n'), new RegExp('x-signin:' + name), name);
    assert.equal(sessions().length, 0, name);
    assertClean(response.headers.get('location'), name);
    assertClean(await response.text(), name);
    assert.equal(storedText().includes(accessToken), false, name);
    assert.equal(storedText().includes(clientSecret), false, name);
    return response;
  }
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response('no', { status: 401 });
  };
  await fail('denied', Object.assign(() => {}, { params: { error: 'access_denied', code: '' } }));
  assert.equal(calls.length, 0);
  db.database.exec('DELETE FROM system_state');
  await fail('token', Object.assign(() => {}, { params: {} }));
  db.database.exec('DELETE FROM system_state');
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url) });
    if (String(url).endsWith('/oauth2/token')) return Response.json({ access_token: accessToken, refresh_token: refreshToken });
    return new Response('no', { status: 503 });
  };
  await fail('profile', Object.assign(() => {}, { params: {} }));
  assert.equal(logs.join('\n').includes(accessToken), false);
  assert.equal(logs.join('\n').includes(clientSecret), false);
});

test('a successful sign-in stores only the X id and handle', async () => {
  const started = await begin();
  const state = started.url.searchParams.get('state');
  const verifier = JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'x-oauth:%'").get().value_json).verifier;
  const response = await callback.GET(callbackRequest({ code: authCode, state }, started.oauth));
  assert.equal(response.status, 303);
  assert.match(response.headers.get('location'), /\/account$/);
  const cookies = response.headers.getSetCookie();
  const sessionCookie = cookies.find(cookie => cookie.startsWith('pot_session='));
  assert.ok(sessionCookie);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(sessionCookie.includes(flag), flag);
  assert.equal(sessionCookie.includes('Domain='), false);
  assert.equal(sessionCookie.includes('SameSite=Strict'), false);
  assert.ok(cookies.some(cookie => cookie.startsWith('pot_x_oauth=') && cookie.includes('Max-Age=0')));
  const [signed] = sessions();
  assert.deepEqual(Object.keys(signed).sort(), ['accountId', 'expires', 'kind', 'origin', 'verifiedAt', 'xHandle', 'xUserId']);
  assert.equal(signed.xUserId, '991122');
  assert.equal(signed.xHandle, 'proofuser');
  assert.equal(signed.kind, 'x');
  const profile = JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key = ?").get('account:profile:' + signed.accountId).value_json);
  assert.equal(profile.xUserId, '991122');
  assert.equal(profile.xHandle, 'proofuser');
  assert.deepEqual(JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key = ?").get('account:x:991122').value_json), { id: signed.accountId });
  const tokenCall = calls.find(call => call.url === 'https://api.x.com/2/oauth2/token');
  assert.equal(tokenCall.init.headers.Authorization, 'Basic ' + btoa(clientId + ':' + clientSecret));
  assert.equal(tokenCall.body.includes('client_secret'), false);
  assert.equal(tokenCall.body.includes(verifier), true);
  const userCall = calls.find(call => new URL(String(call.url)).pathname === '/2/users/me');
  assert.equal(new URL(userCall.url).searchParams.get('user.fields'), 'profile_image_url');
  assert.equal(userCall.init.headers.Authorization, 'Bearer ' + accessToken);
  const dump = storedText();
  for (const secret of [clientSecret, accessToken, refreshToken, authCode, verifier, 'Should Not Store', 'do-not-store']) {
    assert.equal(dump.includes(secret), false, secret);
  }
  assertClean(response.headers.get('location'), 'success location');
  assertClean(cookies.join('\n'), 'success cookies');
  assert.equal(logs.join('\n').includes(clientSecret), false);
  assert.equal(logs.join('\n').includes(accessToken), false);
  assert.equal(xLoginMessage('denied'), 'X sign-in was cancelled.');
  assert.equal(xLoginMessage(authCode), '');
});

test('an existing paid or Pro account can be linked to the X id and resumed', async () => {
  const wallet = await walletSession();
  await getStore().putState('scan-credit:' + wallet.account.id + ':receipt', 4);
  await getStore().putState('scan-month:' + wallet.account.id + ':pass', Date.now() + 86400000);
  const started = await begin(wallet.cookie);
  const state = started.url.searchParams.get('state');
  const saved = JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'x-oauth:%'").get().value_json);
  assert.equal(saved.accountId, wallet.account.id);
  const linked = await callback.GET(callbackRequest({ code: authCode, state }, started.oauth));
  assert.match(linked.headers.get('location'), /x=linked/);
  assert.equal(linked.headers.getSetCookie().some(cookie => cookie.startsWith('pot_session=')), false);
  assert.equal(sessions().length, 1);
  const profile = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('account:profile:' + wallet.account.id).value_json);
  assert.equal(profile.xUserId, '991122');
  assert.equal(profile.xHandle, 'proofuser');
  assert.equal(profile.primaryWallet, wallet.address);
  const resumed = await begin();
  const resume = await callback.GET(callbackRequest({ code: authCode, state: resumed.url.searchParams.get('state') }, resumed.oauth));
  const xCookie = resume.headers.getSetCookie().find(cookie => cookie.startsWith('pot_session=')).split(';')[0];
  const summary = await (await account.GET(new Request(origin + '/api/account?summary=1&credits=1&work=1', { headers: { cookie: xCookie } }))).json();
  assert.equal(summary.signedIn, true);
  assert.equal(summary.address, null);
  assert.equal(summary.admin, false);
  assert.equal(summary.paidCredits, 4);
  assert.equal(summary.basis, 'pass');
  assert.equal(summary.tools, true);
  assert.equal(summary.charts, true);
  const entitlement = await workspaceEntitlement(new Request(origin + '/api/account', { headers: { cookie: xCookie } }));
  assert.equal(entitlement.accountId, wallet.account.id);
  assert.equal(entitlement.basis, 'pass');
  assert.equal(storedText().includes(accessToken), false);
  assert.equal(storedText().includes(clientSecret), false);
});

test('a fresh X id still links, and conflict or different keep their own reasons', async () => {
  const conflictCopy = 'This X account already has its own Proof of Touch account. Sign out, then sign in with X.';
  const differentCopy = 'This session is already tied to a different X account. Sign out, then sign in with that X account.';
  assert.equal(xLoginMessage('conflict'), conflictCopy);
  assert.equal(xLoginMessage('different'), differentCopy);
  async function finish(cookie) {
    const started = await begin(cookie);
    return callback.GET(callbackRequest({ code: authCode, state: started.url.searchParams.get('state') }, started.oauth));
  }
  const fresh = await walletSession();
  const linked = await finish(fresh.cookie);
  assert.equal(linked.status, 303);
  assert.match(linked.headers.get('location'), /\/account\?x=linked$/);
  const freshProfile = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('account:profile:' + fresh.account.id).value_json);
  assert.equal(freshProfile.xUserId, '991122');
  assert.equal(freshProfile.xHandle, 'proofuser');
  assert.equal(logs.join('\n').includes('x-signin:store'), false);

  await getStore().putState('pricing-receipt:' + fresh.account.id + ':order', { plan: 'credits-20', signature: 'paid' });
  const other = await walletSession();
  logs.length = 0;
  const merged = await finish(other.cookie);
  assert.equal(merged.status, 303);
  assert.match(merged.headers.get('location'), /\/account\?x=linked$/);
  assert.equal(await getStore().getState('account:profile:' + other.account.id), null);
  const kept = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('account:profile:' + fresh.account.id).value_json);
  assert.ok(kept.wallets.includes(other.address));
  const moved = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('session:' + await sha256(other.cookie.split('=')[1])).value_json);
  assert.equal(moved.accountId, fresh.account.id);
  const payer = await walletSession();
  await getStore().putState('pricing-receipt:' + payer.account.id + ':order', { plan: 'credits-20', signature: 'also-paid' });
  logs.length = 0;
  const conflict = await finish(payer.cookie);
  assert.equal(conflict.status, 303);
  assert.match(conflict.headers.get('location'), /\/account\?x_error=purchases$/);
  assert.match(logs.join('\n'), /x-signin:purchases/);
  assert.equal(xLoginMessage('purchases'), "Both accounts have purchases, so they can't be merged automatically.");
  assert.equal(logs.join('\n').includes('x-signin:store'), false);
  assert.equal(logs.join('\n').includes('991122'), false);
  assert.equal(logs.join('\n').includes(conflictCopy), false);
  assertClean(conflict.headers.get('location'), 'conflict');
  const payerProfile = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('account:profile:' + payer.account.id).value_json);
  assert.equal(payerProfile.xUserId, undefined);

  db.database.prepare("DELETE FROM system_state WHERE key='account:x:991122'").run();
  const holder = await walletSession();
  const held = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('account:profile:' + holder.account.id).value_json);
  held.xUserId = '111';
  held.xHandle = 'othername';
  await getStore().putState('account:profile:' + holder.account.id, held);
  logs.length = 0;
  const different = await finish(holder.cookie);
  assert.equal(different.status, 303);
  assert.match(different.headers.get('location'), /\/account\?x_error=different$/);
  assert.match(logs.join('\n'), /x-signin:different/);
  assert.equal(logs.join('\n').includes('x-signin:store'), false);
  assert.equal(logs.join('\n').includes('991122'), false);
  assert.equal(logs.join('\n').includes(differentCopy), false);
  assertClean(different.headers.get('location'), 'different');
  const still = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('account:profile:' + holder.account.id).value_json);
  assert.equal(still.xUserId, '111');
});

test('the button is hidden and the routes are off when either env value is unset', async () => {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const stub = 'export const Wallet = () => null;';
  const compiled = ts.transpileModule(readFileSync(new URL('../components/sign-in-choices.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])lucide-react\1/, `from "data:text/javascript;base64,${Buffer.from(stub).toString('base64')}"`);
  const view = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  const hidden = renderToStaticMarkup(createElement(view.SignInChoices, { xSignIn: false, busy: false, onWallet() {} }));
  const shown = renderToStaticMarkup(createElement(view.SignInChoices, { xSignIn: true, busy: false, onWallet() {} }));
  assert.equal(hidden.includes('Sign in with X'), false);
  assert.equal(hidden.includes('/api/auth/x'), false);
  assert.equal(hidden.includes('disabled'), false);
  assert.match(shown, /Sign in with X/);
  assert.match(shown, /href="\/api\/auth\/x"/);
  assert.match(readFileSync(new URL('../app/workspace.css', import.meta.url), 'utf8'), /\.sign-in-choices>:is\(a,button\)\{[^}]*min-height:44px/);
  assert.equal((await (await account.GET(new Request(origin + '/api/account'))).json()).xSignIn, true);
  for (const [id, secret] of [['', clientSecret], [clientId, ''], ['   ', clientSecret], [clientId, '   '], [undefined, clientSecret]]) {
    if (id === undefined) delete env.POT_X_CLIENT_ID;
    else env.POT_X_CLIENT_ID = id;
    env.POT_X_CLIENT_SECRET = secret;
    assert.equal(xCredentials(env), null);
    const open = await start.GET(new Request(origin + '/api/auth/x'));
    const back = await callback.GET(new Request(origin + '/api/auth/x/callback?code=' + authCode + '&state=abc'));
    assert.equal(open.status, 404);
    assert.equal(back.status, 404);
    const body = await open.text() + await back.text();
    assert.equal(body.includes(clientSecret), false);
    assert.equal(body.includes('POT_X_CLIENT'), false);
    const page = await (await account.GET(new Request(origin + '/api/account'))).json();
    assert.equal(page.xSignIn, false);
    assert.equal(page.signedIn, false);
  }
});

test('the token request uses raw Basic auth and logs only the status and error fields', async () => {
  const id = 'id+/=';
  const secret = 'se cret?&';
  const code = 'auth-code-value';
  const verifier = 'v'.repeat(43);
  logs.length = 0;
  let authorization = '';
  const ok = await exchangeCode({
    id, secret, code, redirectUri: origin + '/api/auth/x/callback', verifier,
    fetchImpl: async (_url, init) => {
      authorization = init.headers.Authorization;
      return Response.json({ access_token: 'short-token' });
    },
  });
  assert.equal(ok, 'short-token');
  assert.equal(authorization, 'Basic ' + btoa(id + ':' + secret));
  assert.notEqual(authorization, 'Basic ' + btoa(encodeURIComponent(id) + ':' + encodeURIComponent(secret)));
  logs.length = 0;
  const failed = await exchangeCode({
    id, secret, code, redirectUri: origin + '/api/auth/x/callback', verifier,
    fetchImpl: async () => Response.json({
      error: 'invalid_client', error_description: 'Unauthorized ' + code, access_token: 'should-not-log',
    }, { status: 401 }),
  });
  assert.equal(failed, null);
  const line = logs.join('\n');
  assert.match(line, /x-signin:token 401 invalid_client/);
  for (const secretValue of [code, secret, id, verifier, 'should-not-log']) assert.equal(line.includes(secretValue), false, secretValue);
});

test('a token exchange TypeError is logged without secrets and retried once', async () => {
  const id = 'id+/=';
  const secret = 'se cret?&';
  const code = 'auth-code-value';
  const verifier = 'v'.repeat(43);
  let calls = 0;
  let redirect = '';
  logs.length = 0;
  const failed = await exchangeCode({
    id, secret, code, redirectUri: origin + '/api/auth/x/callback', verifier,
    fetchImpl: async (_url, init) => {
      calls += 1;
      redirect = init.redirect;
      throw new TypeError('network failed https://api.x.com/2/oauth2/token?code=' + code + ' ' + secret);
    },
  });
  assert.equal(failed, null);
  assert.equal(calls, 2);
  assert.equal(redirect, 'manual');
  const line = logs.join('\n');
  assert.match(line, /x-signin:token 0 TypeError/);
  for (const secretValue of [code, secret, id, verifier, 'api.x.com', '?', origin]) assert.equal(line.includes(secretValue), false, secretValue);
});

test('a token redirect logs the status and the Location host only', async () => {
  let calls = 0;
  logs.length = 0;
  const failed = await exchangeCode({
    id: clientId, secret: clientSecret, code: authCode, redirectUri: origin + '/api/auth/x/callback', verifier: 'v'.repeat(43),
    fetchImpl: async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: { Location: 'https://evil.example/oauth/token?code=' + authCode + '&state=abc' } });
    },
  });
  assert.equal(failed, null);
  assert.equal(calls, 1);
  const line = logs.join('\n');
  assert.match(line, /x-signin:token 302 evil\.example$/m);
  for (const secretValue of [authCode, 'oauth/token', '?', 'state=', clientSecret]) assert.equal(line.includes(secretValue), false, secretValue);
});

test('X OAuth logs omit the request URL and the code and state query', async () => {
  const handlers = [
    '../app/api/auth/x/route.ts',
    '../app/api/auth/x/callback/route.ts',
    '../app/api/auth/x/confirm/route.ts',
    '../app/api/auth/x/logout/route.ts',
    '../app/api/auth/x/bot/route.ts',
    '../app/api/auth/x/bot/callback/route.ts',
    '../lib/proof/x-auth.mjs',
  ];
  for (const file of handlers) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const call of text.match(/console\.(?:log|info|warn|error|debug)\((?:[^;]|;(?!\s*\n))*/g) || []) {
      assert.equal(/request\.url|searchParams|\bcode\b|\bstate\b|\?/.test(call), false, file + ' ' + call);
    }
  }
  const code = 'oauth-code-should-not-log';
  const state = 'a'.repeat(43);
  logs.length = 0;
  const failed = await callback.GET(new Request(origin + '/api/auth/x/callback?code=' + code + '&state=' + state + '&error_description=nope'));
  assert.equal(failed.status, 303);
  const callbackLog = logs.join('\n');
  for (const secretValue of [code, state, 'error_description', origin + '/api/auth/x/callback', '?']) {
    assert.equal(callbackLog.includes(secretValue), false, secretValue);
  }
  logs.length = 0;
  const leaked = origin + '/api/auth/x/callback?code=' + code + '&state=' + state;
  assert.equal(await exchangeCode({
    id: clientId, secret: clientSecret, code, redirectUri: origin + '/api/auth/x/callback', verifier: 'v'.repeat(43),
    fetchImpl: async () => Response.json({ error: 'invalid_request', error_description: leaked }, { status: 400 }),
  }), null);
  const tokenLog = logs.join('\n');
  assert.match(tokenLog, /x-signin:token 400 invalid_request/);
  for (const secretValue of [code, state, leaked, '?', clientSecret]) assert.equal(tokenLog.includes(secretValue), false, secretValue);
});

test('prefetch does not start X sign-in, and no page prefetches the route', async () => {
  const response = await start.GET(new Request(origin + '/api/auth/x', { headers: { 'next-router-prefetch': '1' } }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'x-oauth:%'").get().n, 0);
  const purpose = await start.GET(new Request(origin + '/api/auth/x', { headers: { purpose: 'prefetch' } }));
  assert.equal(purpose.status, 204);
  function files(dir, out = []) {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === '.next') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) files(path, out);
      else if (/\.(?:tsx|ts|jsx|js|mjs|html)$/.test(name)) out.push(path);
    }
    return out;
  }
  const root = new URL('..', import.meta.url);
  for (const path of [...files(new URL('app/', root).pathname), ...files(new URL('components/', root).pathname), ...files(new URL('lib/', root).pathname)]) {
    const text = readFileSync(path, 'utf8');
    if (!text.includes('/api/auth/x')) continue;
    assert.equal(/from\s+['"]next\/link['"]/.test(text), false, path);
    assert.equal(/router\.prefetch\s*\(/.test(text), false, path);
    assert.equal(/<Link\b[\s\S]{0,200}href=["'][^"']*\/api\/auth\/x/.test(text), false, path);
    assert.equal(/rel=["']prefetch["'][\s\S]{0,200}\/api\/auth\/x/.test(text), false, path);
    assert.equal(/\/api\/auth\/x[^"'<\n]{0,80}rel=["']prefetch["']/.test(text), false, path);
  }
});
