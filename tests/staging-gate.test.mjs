import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stagingGate, validAccessKey, validBasicSecret } from '../lib/proof/staging-gate.mjs';

const secret = 'staging-user:' + 'a'.repeat(16);
const key = 'k'.repeat(24);
const on = { POT_STAGING_GATE: '1', POT_STAGING_BASIC_AUTH: secret, POT_STAGING_ACCESS_KEY: key };
const request = (headers = {}) => new Request('https://staging.internal/', { headers });

test('the staging gate stays off unless POT_STAGING_GATE is exactly 1', async () => {
  assert.equal(await stagingGate(request(), {}), null);
  assert.equal(await stagingGate(request(), { POT_STAGING_GATE: 'true', POT_STAGING_BASIC_AUTH: secret }), null);
  assert.equal(validBasicSecret(secret), true);
  assert.equal(validBasicSecret('user:short'), false);
  assert.equal(validAccessKey(key), true);
  assert.equal(validAccessKey('short-key'), false);
});

test('a configured staging gate rejects anonymous requests and accepts basic auth or the secret header', async () => {
  const denied = await stagingGate(request(), on);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), 'Basic realm="Proof of Touch staging", charset="UTF-8"');
  assert.equal(denied.headers.get('cache-control'), 'private, no-store');
  assert.equal(denied.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal((await stagingGate(request({ authorization: 'Basic ' + btoa('staging-user:' + 'b'.repeat(16)) }), on)).status, 401);
  assert.equal(await stagingGate(request({ authorization: 'Basic ' + btoa(secret) }), on), null);
  assert.equal(await stagingGate(request({ 'x-pot-staging-key': key }), on), null);
  assert.equal((await stagingGate(request({ 'x-pot-staging-key': 'k'.repeat(23) + 'z' }), on)).status, 401);
});

test('the staging gate fails closed when its secret is missing or malformed', async () => {
  assert.equal((await stagingGate(request({ authorization: 'Basic ' + btoa(secret) }), { POT_STAGING_GATE: '1' })).status, 503);
  assert.equal((await stagingGate(request(), { POT_STAGING_GATE: '1', POT_STAGING_BASIC_AUTH: 'user:short', POT_STAGING_ACCESS_KEY: key })).status, 503);
  assert.equal((await stagingGate(request({ 'x-pot-staging-key': key }), { POT_STAGING_GATE: '1', POT_STAGING_BASIC_AUTH: secret, POT_STAGING_ACCESS_KEY: 'bad key' })).status, 503);
});

test('the worker applies the staging gate before the application', () => {
  const source = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const gate = source.indexOf('stagingGate(');
  const app = source.indexOf('runWithMarketRequestContext(');
  assert.ok(gate > 0 && app > gate);
});

const origin = 'https://staging.internal';
const loginPath = '/_pot-staging-login';
const postLogin = ({ url = origin, from = origin, body = new URLSearchParams({
  username: 'staging-user', password: 'a'.repeat(16),
}), type = 'application/x-www-form-urlencoded' } = {}) => new Request(url + loginPath, {
  method: 'POST', headers: { origin: from, 'content-type': type }, body,
});

test('an unauthenticated HTML navigation shows a form instead of relying on a browser dialog', async () => {
  const res = await stagingGate(request({ accept: 'text/html,application/xhtml+xml' }), on);
  assert.equal(res.status, 401);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin');
  assert.match(res.headers.get('content-security-policy'), /form-action 'self'/);
  assert.equal(res.headers.get('www-authenticate'), null);
  const html = await res.text();
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  const style = /<style>([^<]+)<\/style>/.exec(html)?.[1];
  assert.ok(style);
  assert.ok(res.headers.get('content-security-policy').includes(`'sha256-${createHash('sha256').update(style).digest('base64')}'`));
  assert.match(html, /<form method="post" action="\/_pot-staging-login">/);
  assert.match(html, /<input type="password"/);
  assert.ok(!html.includes(secret));
  const api = await stagingGate(new Request(origin + '/api/chain-scans', { headers: { accept: 'text/html' } }), on);
  assert.equal(api.status, 401);
  assert.match(api.headers.get('content-type'), /^application\/json/);
  assert.equal(api.headers.get('www-authenticate'), null);
  assert.deepEqual(await api.json(), {
    error: 'staging_session_expired',
    message: 'Staging sign-in expired, reload to sign in again',
  });
});

test('an API request gets a JSON staging expiry and a page navigation still gets the form', async () => {
  const page = await stagingGate(new Request(origin + '/?view=credits', { headers: { accept: 'text/html,application/xhtml+xml' } }), on);
  assert.equal(page.status, 401);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.match(await page.text(), /<form method="post" action="\/_pot-staging-login">/);
  for (const [method, path] of [['GET', '/api/chain-scans'], ['POST', '/api/wallet'], ['GET', '/api/account?summary=1']]) {
    const api = await stagingGate(new Request(origin + path, { method, headers: { accept: '*/*', 'content-type': 'application/json' } }), on);
    assert.equal(api.status, 401);
    assert.match(api.headers.get('content-type'), /^application\/json/);
    assert.equal(api.headers.get('www-authenticate'), null);
    assert.equal(api.headers.get('cache-control'), 'private, no-store');
    const body = await api.json();
    assert.equal(body.error, 'staging_session_expired');
    assert.match(body.message, /reload/i);
    assert.equal(JSON.stringify(body).includes(secret), false);
  }
  const asset = await stagingGate(new Request(origin + '/favicon.ico'), on);
  assert.equal(asset.status, 401);
  assert.match(asset.headers.get('www-authenticate'), /^Basic /);
  assert.equal(await asset.text(), 'Authentication required.');
  assert.equal(await stagingGate(new Request(origin + '/api/chain-scans'), {}), null);
});

test('a valid form issues an origin-bound, short-lived session without disclosing the password', async () => {
  const res = await stagingGate(postLogin(), on);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/?view=credits');
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /^__Host-pot-staging=\d{10}\.[a-f0-9]{64}; Path=\/; Max-Age=3600; Secure; HttpOnly; SameSite=Lax$/);
  assert.ok(!setCookie.includes(secret));
  const cookie = setCookie.split(';')[0];
  assert.equal(await stagingGate(request({ cookie }), on), null);
  for (const value of [cookie.slice(0,-1) + (cookie.endsWith('0') ? '1' : '0'), cookie + '; ' + cookie]) {
    assert.equal((await stagingGate(request({ cookie: value }), on)).status, 401);
  }
  const wrongHost = new Request('https://other.internal/', { headers: { cookie } });
  assert.equal((await stagingGate(wrongHost, on)).status, 401);
  const rotated = { ...on, POT_STAGING_BASIC_AUTH: 'staging-user:' + 'r'.repeat(16) };
  assert.equal((await stagingGate(request({ cookie }), rotated)).status, 401);
});

test('expired sessions are rejected', async (t) => {
  const clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const res = await stagingGate(postLogin(), on);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  t.mock.method(Date, 'now', () => clock + 3600000 + 1);
  const expired = await stagingGate(request({ cookie }), on);
  assert.equal(expired.status, 401);
  assert.equal(await expired.text(), 'Authentication required.');
  const api = await stagingGate(new Request(origin + '/api/chain-scans', { headers: { cookie } }), on);
  assert.equal(api.status, 401);
  assert.equal((await api.json()).error, 'staging_session_expired');
});

test('bad credentials, cross-origin and malformed submissions issue no session', async () => {
  for (const [input, status] of [
    [postLogin({ from: 'https://other.internal' }), 403],
    [postLogin({ from: 'null' }), 403],
    [new Request(origin + loginPath, { method: 'POST' }), 403],
    [postLogin({ url: 'http://staging.internal', from: 'http://staging.internal' }), 403],
    [postLogin({ type: 'application/json' }), 415],
    [postLogin({ body: 'x'.repeat(2049) }), 400],
    [postLogin({ body: 'username=staging-user&password=incorrect' }), 401],
    [postLogin({ body: 'username=staging-user&username=second&password=' + 'a'.repeat(16) }), 401],
  ]) {
    const res = await stagingGate(input, on);
    assert.equal(res.status, status);
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.equal(await stagingGate(postLogin(), {}), null);
});

test('the staging password does not block GET /api/health', async () => {
  assert.equal(await stagingGate(new Request(origin + '/api/health'), on), null);
  assert.equal(await stagingGate(new Request(origin + '/api/health', { method: 'HEAD' }), on), null);
  const posted = await stagingGate(new Request(origin + '/api/health', { method: 'POST' }), on);
  assert.equal(posted.status, 401);
});


test('branded private sign-in opens Home instead of checkout', async () => {
  const branded = 'https://proofoftouch.com';
  const res = await stagingGate(postLogin({ url: branded, from: branded }), on);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/');
  assert.match(res.headers.get('set-cookie'), /__Host-pot-staging=/);
  assert.equal((await stagingGate(postLogin({ url: branded, from: origin }), on)).status, 403);
});
