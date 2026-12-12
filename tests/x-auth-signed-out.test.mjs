import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';

const clientId = 'runtime-x-client';
const clientSecret = 'runtime-x-secret';
const accessToken = 'runtime-x-access-token';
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
  };
`);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: fixtureUrl, shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,' + encodeURIComponent(
    'export const NextResponse={next(){return new Response(null,{status:200,headers:{"x-middleware-next":"1"}})},json(body,init){return Response.json(body,init)}};'), shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const file = /\.(?:mjs|ts|tsx|js)$/.test(rest) ? rest : rest + '.ts';
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:mjs|ts|tsx|js|json)$/.test(specifier)
    && (context.parentURL?.includes('/lib/proof/') || context.parentURL?.endsWith('/middleware.ts'))) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { env, db } = await import(fixtureUrl);
const start = await import('../app/api/auth/x/route.ts');
const callback = await import('../app/api/auth/x/callback/route.ts');
const { middleware } = await import('../middleware.ts');
const { accountForWallet } = await import('../lib/proof/accounts.ts');
const { getStore } = await import('../lib/proof/runtime.ts');
const { sha256 } = await import('../lib/proof/store.mjs');
after(() => { hook.deregister(); db.database.close(); });
beforeEach(() => {
  db.database.exec('DELETE FROM system_state; DELETE FROM leases');
  globalThis.fetch = async (url) => {
    if (String(url) === 'https://api.x.com/2/oauth2/token') return Response.json({ token_type: 'bearer', access_token: accessToken });
    if (new URL(String(url)).pathname === '/2/users/me') return Response.json({ data: { id: '4242', username: 'signedout' } });
    return new Response('no', { status: 404 });
  };
});

function sessions() {
  return db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'session:%'").all().map(row => JSON.parse(row.value_json));
}
async function passed(path) {
  const request = new Request(origin + path);
  const gated = await middleware(request);
  assert.equal(gated.headers.get('x-middleware-next'), '1', path);
  assert.notEqual(gated.status, 401, path);
  if (gated.headers.get('content-type')?.includes('json')) {
    assert.notEqual((await gated.json()).error, 'Sign in with your Solana wallet to continue.');
  }
  const demo = publicAlphaRequest(request, env);
  assert.equal(demo instanceof Response, false, path);
  return demo;
}

test('a signed-out visitor is redirected to X instead of being asked for a wallet', async () => {
  assert.equal(workspaceGate('/api/auth/x', 'GET', new URLSearchParams()), null);
  assert.equal(workspaceGate('/api/auth/x/callback', 'GET', new URLSearchParams('code=a&state=b')), null);
  assert.equal(workspaceGate('/api/investigate', 'GET', new URLSearchParams()), 'full');
  const request = await passed('/api/auth/x');
  const response = await start.GET(request);
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin, 'https://x.com');
  assert.equal(location.pathname, '/i/oauth2/authorize');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.match(location.searchParams.get('code_challenge') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(location.searchParams.get('redirect_uri'), 'https://proofoftouch.com/api/auth/x/callback');
  assert.equal(response.headers.get('location').includes(clientSecret), false);
});

test('a signed-out callback signs in an X account', async () => {
  const started = await start.GET(await passed('/api/auth/x'));
  const state = new URL(started.headers.get('location')).searchParams.get('state');
  const oauth = started.headers.get('set-cookie').split(';')[0];
  const callbackUrl = '/api/auth/x/callback?code=runtime-code&state=' + state;
  await passed(callbackUrl);
  const response = await callback.GET(new Request(origin + callbackUrl, { headers: { cookie: oauth } }));
  assert.equal(response.status, 303);
  assert.match(response.headers.get('location'), /^https:\/\/proofoftouch\.com\/account$/);
  const [signed] = sessions();
  assert.equal(signed.kind, 'x');
  assert.equal(signed.xUserId, '4242');
  assert.equal(signed.xHandle, 'signedout');
  assert.equal(JSON.stringify(signed).includes(accessToken), false);
});

test('a wallet session still links the X account', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const address = encode58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const account = await accountForWallet(address);
  const token = crypto.randomUUID() + crypto.randomUUID();
  await getStore().putState('session:' + await sha256(token), {
    address, accountId: account.id, origin, verifiedAt: Date.now(), expires: Date.now() + 86400000,
  });
  const cookie = 'pot_session=' + token;
  const started = await start.GET(new Request(origin + '/api/auth/x', { headers: { cookie } }));
  const state = new URL(started.headers.get('location')).searchParams.get('state');
  const oauth = started.headers.get('set-cookie').split(';')[0];
  const response = await callback.GET(new Request(origin + '/api/auth/x/callback?code=runtime-code&state=' + state, { headers: { cookie: oauth } }));
  assert.match(response.headers.get('location'), /x=linked/);
  assert.equal(response.headers.getSetCookie().some(item => item.startsWith('pot_session=')), false);
  const profile = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('account:profile:' + account.id).value_json);
  assert.equal(profile.xUserId, '4242');
  assert.equal(profile.primaryWallet, address);
});
