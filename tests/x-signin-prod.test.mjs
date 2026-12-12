import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';
import { sealOauthCookie, X_SIGNIN_FAILED } from '../lib/proof/x-auth.mjs';
import { sha256 } from '../lib/proof/store.mjs';

const clientId = 'prod-x-client';
const clientSecret = 'prod-x-client-secret';
const accessToken = 'prod-x-access-token';
const refreshToken = 'prod-x-refresh-token';
const authCode = 'prod-x-auth-code';
const origin = 'https://proofoftouch.com';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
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
const { randomVerifier } = await import('../lib/proof/x-auth.mjs');
const callback = await import('../app/api/auth/x/callback/route.ts');
const confirm = await import('../app/api/auth/x/confirm/route.ts');
const logs = [];
const originals = ['log', 'info', 'warn', 'error', 'debug'].map(name => [name, console[name]]);
for (const [name] of originals) console[name] = (...args) => logs.push(args.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join(' '));
after(() => {
  hook.deregister();
  db.database.close();
  for (const [name, fn] of originals) console[name] = fn;
});

function applyProdMigrations() {
  const journal = JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'));
  const tags = journal.entries.map(entry => entry.tag);
  assert.deepEqual(tags, ['0000_clammy_shatterstar', '0001_arcade_rounds', '0002_site_activity', '0003_scan_attempts']);
  const files = readdirSync(new URL('../drizzle/', import.meta.url)).filter(name => name.endsWith('.sql')).sort();
  assert.deepEqual(files, tags.map(tag => tag + '.sql'));
  for (const tag of tags) {
    const sql = readFileSync(new URL('../drizzle/' + tag + '.sql', import.meta.url), 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) {
      const text = statement.trim();
      if (text) db.database.exec(text);
    }
  }
}
applyProdMigrations();

beforeEach(() => {
  db.database.exec("DELETE FROM system_state; DELETE FROM leases");
  try { db.database.exec('DROP TRIGGER IF EXISTS block_account_write'); } catch { /* not created yet */ }
  env.POT_X_CLIENT_ID = clientId;
  env.POT_X_CLIENT_SECRET = clientSecret;
  env.POT_RATE_SALT = 'rate-salt-value-16';
  logs.length = 0;
});

async function seedState() {
  const state = randomVerifier();
  const verifier = randomVerifier();
  await getStore().putState('x-oauth:' + await sha256(state), { verifier, expires: Date.now() + 600_000 });
  return { state, verifier };
}
function callbackRequest(state, code = authCode) {
  return new Request(origin + '/api/auth/x/callback?code=' + code + '&state=' + state);
}
function mockX(mode = 'ok') {
  globalThis.fetch = async (url, init) => {
    const address = String(url);
    if (address === 'https://api.x.com/2/oauth2/token') {
      if (mode === 'token') return new Response('no', { status: 401 });
      const body = init.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init.body || ''));
      mockX.lastAuth = init.headers.Authorization;
      mockX.lastRedirect = body.get('redirect_uri');
      return Response.json({ access_token: accessToken, refresh_token: refreshToken });
    }
    if (new URL(address).pathname === '/2/users/me') {
      if (mode === 'profile') return new Response('no', { status: 503 });
      return Response.json({ data: { id: '1330575670313828352', username: 'proofoftouch', profile_image_url: 'https://pbs.twimg.com/profile_images/1/a.jpg' } });
    }
    return new Response('no', { status: 404 });
  };
}

function confirmCookie(response) {
  return response.headers.getSetCookie().find(item => item.startsWith('pot_x_confirm=')).split(';')[0];
}
function postConfirm(cookie, { originHeader, cancel = false } = {}) {
  const headers = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
  if (originHeader) headers.origin = originHeader;
  return confirm.POST(new Request(origin + '/api/auth/x/confirm', {
    method: 'POST', headers, body: cancel ? 'cancel=1' : '',
  }));
}

test('a matching oauth cookie creates the session, and a mismatch does not', async () => {
  mockX('ok');
  const matched = await seedState();
  const cookie = (await sealOauthCookie(clientSecret, origin, matched.state, Date.now() + 600_000)).split(';')[0];
  const direct = await callback.GET(new Request(origin + '/api/auth/x/callback?code=' + authCode + '&state=' + matched.state, { headers: { cookie } }));
  assert.equal(direct.status, 303);
  assert.match(direct.headers.get('location'), /\/account$/);
  assert.ok(direct.headers.getSetCookie().some(item => item.startsWith('pot_session=')));
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%'").get().n, 1);

  db.database.exec('DELETE FROM system_state; DELETE FROM leases');
  logs.length = 0;
  const other = await seedState();
  const wrong = await callback.GET(new Request(origin + '/api/auth/x/callback?code=' + authCode + '&state=' + 'b'.repeat(43), { headers: { cookie: (await sealOauthCookie(clientSecret, origin, other.state, Date.now() + 600_000)).split(';')[0] } }));
  assert.equal(wrong.headers.get('location'), origin + '/account?x_error=state');
  assert.match(logs.join('\n'), /x-signin:state/);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%'").get().n, 0);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'x-oauth:%'").get().n, 1);
});

test('no oauth cookie shows a confirm page and does not sign in until a same-origin POST', async () => {
  const names = db.database.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
  for (const table of ['system_state', 'leases']) assert.ok(names.includes(table), table);
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const address = encode58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const walletAccount = crypto.randomUUID();
  const walletToken = crypto.randomUUID() + crypto.randomUUID();
  const now = new Date().toISOString();
  await getStore().putState('account:wallet:' + address, { id: walletAccount });
  await getStore().putState('account:profile:' + walletAccount, {
    id: walletAccount, displayName: '', primaryWallet: address, wallets: [address], createdAt: now, updatedAt: now,
  });
  await getStore().putState('session:' + await sha256(walletToken), {
    address, accountId: walletAccount, origin, verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  const { state } = await seedState();
  mockX('ok');
  const held = await callback.GET(new Request(origin + '/api/auth/x/callback?code=' + authCode + '&state=' + state, {
    headers: { cookie: 'pot_session=' + walletToken },
  }));
  assert.match(await held.text(), /Couldn't link, try again/);
  assert.equal(held.headers.get('set-cookie'), null);
  const kept = JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key=?").get('session:' + await sha256(walletToken)).value_json);
  assert.equal(kept.address, address);
  assert.equal(kept.kind, undefined);
  db.database.prepare("DELETE FROM system_state WHERE key LIKE 'session:%'").run();
  const response = await callback.GET(callbackRequest(state));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), null);
  assert.equal(response.headers.get('content-security-policy'), "frame-ancestors 'none'");
  const html = await response.text();
  assert.match(html, /Sign in to Proof of Touch as @proofoftouch\?/);
  assert.match(html, /Only continue if you just started signing in with X on this device/);
  assert.match(html, /src="https:\/\/pbs\.twimg\.com\/profile_images\/1\/a\.jpg"/);
  assert.match(html, /Continue/);
  assert.match(html, /Cancel/);
  assert.equal(html.includes(accessToken), false);
  const pendingLine = response.headers.getSetCookie().find(item => item.startsWith('pot_x_confirm='));
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=300']) assert.ok(pendingLine.includes(flag), flag);
  const pendingCookie = pendingLine.split(';')[0];
  const pendingId = pendingCookie.slice('pot_x_confirm='.length);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%' AND value_json LIKE '%\"kind\":\"x\"%'").get().n, 0);
  const stored = db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'x-pending:%'").get().value_json;
  for (const secret of [accessToken, refreshToken, clientSecret, authCode, pendingId]) assert.equal(stored.includes(secret), false, secret);
  assert.equal(logs.join('\n').includes(pendingId), false);
  assert.equal(JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key=?").get('account:profile:' + walletAccount).value_json).xUserId, undefined);

  const missingOrigin = await postConfirm(pendingCookie);
  assert.equal(missingOrigin.status, 403);
  const cross = await postConfirm(pendingCookie, { originHeader: 'https://evil.example' });
  assert.equal(cross.status, 403);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'x-pending:%'").get().n, 1);

  const done = await postConfirm(pendingCookie, { originHeader: origin });
  assert.equal(done.status, 303);
  assert.match(done.headers.get('location'), /\/account$/);
  assert.ok(done.headers.getSetCookie().some(item => item.startsWith('pot_session=')));
  const signed = JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'session:%' AND value_json LIKE '%\"kind\":\"x\"%'").get().value_json);
  assert.equal(signed.xHandle, 'proofoftouch');
  assert.equal(JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key=?").get('account:profile:' + walletAccount).value_json).xUserId, undefined);
  const replay = await postConfirm(pendingCookie, { originHeader: origin });
  assert.equal(replay.headers.get('location'), origin + '/?signin=failed');
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/confirm', { method: 'POST' }), { POT_DEMO: '1' }) instanceof Response, false);
  assert.equal(workspaceGate('/api/auth/x/confirm', 'POST', new URLSearchParams()), null);
});

test('a confirm entry expires and Cancel discards it', async () => {
  mockX('ok');
  const { state } = await seedState();
  const response = await callback.GET(callbackRequest(state));
  const cookie = confirmCookie(response);
  const row = db.database.prepare("SELECT key, value_json FROM system_state WHERE key LIKE 'x-pending:%'").get();
  const value = JSON.parse(row.value_json);
  value.expires = Date.now() - 1000;
  db.database.prepare('UPDATE system_state SET value_json=? WHERE key=?').run(JSON.stringify(value), row.key);
  const expired = await postConfirm(cookie, { originHeader: origin });
  assert.equal(expired.headers.get('location'), origin + '/?signin=failed');
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%' AND value_json LIKE '%\"kind\":\"x\"%'").get().n, 0);

  const again = await seedState();
  const fresh = await callback.GET(callbackRequest(again.state));
  const freshCookie = confirmCookie(fresh);
  const cancelled = await postConfirm(freshCookie, { originHeader: origin, cancel: true });
  assert.equal(cancelled.status, 303);
  assert.equal(cancelled.headers.get('location'), origin + '/');
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'x-pending:%'").get().n, 0);
  assert.equal(mockX.lastAuth, 'Basic ' + btoa(clientId + ':' + clientSecret));
});

test('each callback failure names the reason and logs only a short code', async () => {
  const cases = [
    ['state', async () => callback.GET(callbackRequest('a'.repeat(43)))],
    ['token', async () => { mockX('token'); const { state } = await seedState(); return callback.GET(callbackRequest(state)); }],
    ['profile', async () => { mockX('profile'); const { state } = await seedState(); return callback.GET(callbackRequest(state)); }],
    ['store', async () => {
      mockX('ok');
      db.database.exec(`CREATE TRIGGER block_account_write BEFORE INSERT ON system_state
        WHEN NEW.key LIKE 'account:%' OR NEW.key LIKE 'session:%'
        BEGIN SELECT RAISE(ABORT, 'blocked'); END`);
      const { state } = await seedState();
      const cookie = (await sealOauthCookie(clientSecret, origin, state, Date.now() + 600_000)).split(';')[0];
      return callback.GET(new Request(origin + '/api/auth/x/callback?code=' + authCode + '&state=' + state, { headers: { cookie } }));
    }],
  ];
  for (const [code, run] of cases) {
    logs.length = 0;
    db.database.exec('DELETE FROM system_state; DELETE FROM leases');
    try { db.database.exec('DROP TRIGGER IF EXISTS block_account_write'); } catch { /* absent */ }
    const response = await run();
    assert.equal(response.status, 303, code);
    assert.equal(response.headers.get('location'), origin + '/account?x_error=' + code, code);
    assert.match(logs.join('\n'), new RegExp('x-signin:' + code), code);
    const text = logs.join('\n');
    for (const secret of [clientSecret, accessToken, refreshToken, authCode]) assert.equal(text.includes(secret), false, code + ' ' + secret);
    assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%'").get().n, 0, code);
  }
  const page = readFileSync(new URL('../app/public-alpha/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /role="alert">\{X_SIGNIN_FAILED\}/);
  assert.equal(X_SIGNIN_FAILED, "X sign-in didn't complete. Please try again.");
  const routed = publicAlphaRequest(new Request(origin + '/?signin=failed'), { POT_DEMO: '1' });
  assert.equal(routed.url, origin + '/public-alpha?signin=failed');
});
