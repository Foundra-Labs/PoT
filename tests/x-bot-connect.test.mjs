import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { openSecret } from '../lib/proof/private-vault.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { sha256 } from '../lib/proof/store.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';
import { botRefreshKey } from '../lib/proof/x-reply-bot.mjs';
import { pkceS256 } from '../lib/proof/x-auth.mjs';

const X_BOT_SCOPE = 'tweet.read tweet.write users.read offline.access media.write';

const clientId = 'bot-connect-client';
const clientSecret = 'bot-connect-client-secret';
const brandId = '424242';
const otherId = '999999';
const accessToken = 'bot-access-token-value';
const refreshToken = 'bot-refresh-token-value';
const origin = 'https://proofoftouch.com';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = {
    DB: db,
    POT_DEMO: '1',
    POT_RATE_SALT: 'rate-salt-value-16',
    POT_X_CLIENT_ID: '${clientId}',
    POT_X_CLIENT_SECRET: '${clientSecret}',
    POT_X_BOT_USER_ID: '${brandId}',
  };
`);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: fixtureUrl, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const file = /\.(?:mjs|ts|tsx|js)$/.test(rest) ? rest : rest + '.ts';
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:mjs|ts|tsx|js|json)$/.test(specifier)
    && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { env, db } = await import(fixtureUrl);
const { getStore } = await import('../lib/proof/runtime.ts');
const start = await import('../app/api/auth/x/bot/route.ts');
const callback = await import('../app/api/auth/x/bot/callback/route.ts');
const logs = [];
const originals = ['log', 'info', 'warn', 'error', 'debug'].map(name => [name, console[name]]);
for (const [name] of originals) console[name] = (...args) => logs.push(args.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join(' '));
let consentId = brandId;
after(() => {
  hook.deregister();
  db.database.close();
  for (const [name, fn] of originals) console[name] = fn;
});
beforeEach(() => {
  db.database.exec('DELETE FROM system_state; DELETE FROM leases');
  env.POT_X_CLIENT_ID = clientId;
  env.POT_X_CLIENT_SECRET = clientSecret;
  env.POT_X_BOT_USER_ID = brandId;
  env.POT_RATE_SALT = 'rate-salt-value-16';
  consentId = brandId;
  logs.length = 0;
  globalThis.fetch = async (url, init) => {
    const address = String(url);
    if (address.startsWith('https://api.x.com/2/oauth2/token')) {
      return Response.json({ token_type: 'bearer', access_token: accessToken, refresh_token: refreshToken });
    }
    if (new URL(address).pathname === '/2/users/me') {
      return Response.json({ data: { id: consentId, username: 'proofbot' } });
    }
    return new Response('no', { status: 404, body: init ? '' : '' });
  };
});

async function sessionCookie(body) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const now = Date.now();
  await getStore().putState('session:' + await sha256(token), {
    origin, verifiedAt: now, expires: now + 86_400_000, accountId: crypto.randomUUID(), ...body,
  });
  return 'pot_session=' + token;
}
function ask(cookie = '') {
  return new Request(origin + '/api/auth/x/bot', { headers: { cookie, host: 'evil.example' } });
}
async function begin() {
  const response = await start.GET(ask(await sessionCookie({ kind: 'x', xUserId: brandId, xHandle: 'proofbot' })));
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  const row = db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'x-bot-oauth:%'").get();
  return { response, location, verifier: JSON.parse(row.value_json).verifier };
}

test('only the brand X session can start connect', async () => {
  const source = readFileSync(new URL('../lib/proof/x-bot-connect.mjs', import.meta.url), 'utf8');
  assert.match(source, /signed\.xUserId === expected/);
  assert.equal(source.includes('POT_SUPPORT_READ_TOKEN'), false);
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const address = encode58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const wallet = await sessionCookie({ address });
  const other = await sessionCookie({ kind: 'x', xUserId: otherId, xHandle: 'other' });
  const brand = await sessionCookie({ kind: 'x', xUserId: brandId, xHandle: 'proofbot' });
  for (const request of [ask(), ask(wallet), ask(other)]) {
    const response = await start.GET(request);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('content-disposition'), null);
    assert.match(await response.text(), /Not found/);
    assert.notEqual(response.status, 401);
  }
  env.POT_X_BOT_USER_ID = '';
  assert.equal((await start.GET(ask(brand))).status, 404);
  delete env.POT_X_BOT_USER_ID;
  assert.equal((await start.GET(ask(brand))).status, 404);
  env.POT_X_BOT_USER_ID = brandId;
  const response = await start.GET(ask(brand));
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.searchParams.get('scope'), X_BOT_SCOPE);
  assert.equal(location.searchParams.get('redirect_uri'), 'https://proofoftouch.com/api/auth/x/bot/callback');
  assert.equal(location.href.includes('evil.example'), false);
});

test('connect uses the exact scopes, PKCE S256, and a fixed redirect even with a spoofed host', async () => {
  const { location, verifier } = await begin();
  assert.equal(location.origin + location.pathname, 'https://x.com/i/oauth2/authorize');
  assert.equal(location.searchParams.get('scope'), X_BOT_SCOPE);
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(location.searchParams.get('code_challenge'), await pkceS256(verifier));
  assert.equal(location.searchParams.get('redirect_uri'), 'https://proofoftouch.com/api/auth/x/bot/callback');
  assert.equal(location.href.includes('evil.example'), false);
  assert.equal(location.href.includes(clientSecret), false);
});

test('oauth state is single use, and a brand mismatch stores nothing', async () => {
  await db.database.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)').run('x-bot:refresh', JSON.stringify({ lost: true }), new Date().toISOString());
  const { location, verifier } = await begin();
  const state = location.searchParams.get('state');
  consentId = otherId;
  const mismatch = await callback.GET(new Request('https://evil.example/api/auth/x/bot/callback?code=bot-code-1&state=' + state, { headers: { host: 'evil.example' } }));
  assert.equal(mismatch.status, 404);
  assert.equal((await mismatch.text()).includes(refreshToken), false);
  assert.equal(JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key='x-bot:refresh'").get().value_json).lost, true);
  const replay = await callback.GET(new Request(origin + '/api/auth/x/bot/callback?code=bot-code-1&state=' + state));
  assert.equal(replay.status, 404);
  assert.equal(db.database.prepare("SELECT key FROM system_state WHERE key LIKE 'x-bot-oauth:%'").get(), undefined);
  assert.equal(verifier.length >= 43, true);
});

test('a matching brand account seals the refresh token, clears lost, and returns no token', async () => {
  await db.database.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)').run('x-bot:refresh', JSON.stringify({ lost: true }), new Date().toISOString());
  const { location } = await begin();
  const state = location.searchParams.get('state');
  let redirectUri = '';
  globalThis.fetch = async (url, init) => {
    const address = String(url);
    if (address.startsWith('https://api.x.com/2/oauth2/token')) {
      redirectUri = new URLSearchParams(init.body).get('redirect_uri');
      return Response.json({ access_token: accessToken, refresh_token: refreshToken });
    }
    if (new URL(address).pathname === '/2/users/me') return Response.json({ data: { id: brandId, username: 'proofbot' } });
    return new Response('no', { status: 404 });
  };
  const response = await callback.GET(new Request('https://evil.example/api/auth/x/bot/callback?code=bot-code-2&state=' + state, { headers: { host: 'evil.example' } }));
  assert.equal(response.status, 200);
  assert.equal(redirectUri, 'https://proofoftouch.com/api/auth/x/bot/callback');
  const body = await response.text();
  assert.match(body, /X reply bot connected/);
  for (const secret of [accessToken, refreshToken, clientSecret]) {
    assert.equal(body.includes(secret), false, secret);
    assert.equal(logs.join('\n').includes(secret), false, secret);
  }
  const row = JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key='x-bot:refresh'").get().value_json);
  assert.equal(row.lost, undefined);
  assert.equal(await openSecret(row, await botRefreshKey(clientSecret), 'x-bot-refresh'), refreshToken);
  const again = await callback.GET(new Request(origin + '/api/auth/x/bot/callback?code=bot-code-2&state=' + state));
  assert.equal(again.status, 404);
});

test('the demo allowlist and workspace gate let only these operator routes through', () => {
  const demo = { POT_DEMO: '1' };
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/bot'), demo) instanceof Response, false);
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/bot/callback?code=abcdefgh&state=' + 'a'.repeat(43)), demo) instanceof Response, false);
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/bot?token=1'), demo).status, 404);
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/bot/extra'), demo).status, 404);
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/logout', { method: 'POST' }), demo) instanceof Response, false);
  assert.equal(workspaceGate('/api/auth/x/bot', 'GET', new URLSearchParams()), null);
  assert.equal(workspaceGate('/api/auth/x/bot/callback', 'GET', new URLSearchParams('code=a&state=b')), null);
  assert.equal(workspaceGate('/api/auth/x/logout', 'POST', new URLSearchParams()), null);
  assert.equal(workspaceGate('/api/auth/x/confirm', 'POST', new URLSearchParams()), null);
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/confirm', { method: 'POST' }), demo) instanceof Response, false);
  assert.equal(workspaceGate('/api/auth/x/bot', 'POST', new URLSearchParams()), 'full');
});
