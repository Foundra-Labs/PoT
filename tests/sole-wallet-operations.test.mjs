import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { sha256 } from '../lib/proof/store.mjs';

const admin = '3gdLnLa7NDexMhS8fo3jEwZ4AVuG1GLwr6zd4heCDoD2';
const member = 'So11111111111111111111111111111111111111112';
const origin = 'https://proof.example.test';
const oldUpdater = 'test-only-former-updater-credential-1234567890';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import {sqliteAdapter} from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db=sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER); CREATE TABLE index_jobs(signature TEXT PRIMARY KEY,slot INTEGER,status TEXT,attempts INTEGER,not_before INTEGER,source TEXT)");
  export const env={DB:db,POT_DEV_WALLET:'${admin}'};
  export const fixture={ticks:0};
  export async function tick(){fixture.ticks++;return {status:'test-complete'};}
  export async function rpc(){throw Error('Unexpected RPC read during authorization');}
  export async function markets(){throw Error('Unexpected market read during authorization');}
`);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers' || specifier === '@/lib/proof/tick' ||
      (specifier === './wallet-live' && context.parentURL?.endsWith('/lib/proof/access.ts'))) {
    return { url: fixtureUrl, shortCircuit: true };
  }
  if (specifier.startsWith('@/lib/proof/')) {
    const file = specifier.slice(2) + (/\.(?:mjs|ts)$/.test(specifier) ? '' : '.ts');
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if (['./runtime', './accounts', './access', './scanner-entitlements'].includes(specifier) && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });

const { env, db, fixture } = await import(fixtureUrl);
const runtime = await import('../lib/proof/runtime.ts');
const tick = await import('../app/api/ops/tick/route.ts');
const schedule = await import('../app/api/ops/schedule/route.ts');
const ingest = await import('../app/api/ingest/route.ts');
const mcp = await import('../app/mcp/route.ts');
const {chatPair,updateChatPair} = await import('../lib/proof/chat-research.ts');
after(() => { hook.deregister(); db.database.close(); });
beforeEach(async () => {
  db.database.exec('DELETE FROM system_state; DELETE FROM leases; DELETE FROM index_jobs');
  fixture.ticks = 0;
  env.DB = db;
  env.POT_DEV_WALLET = admin;
  env.POT_UPDATE_TOKEN = oldUpdater;
  env.POT_UPDATE_TOKEN_HASH = await sha256(oldUpdater);
  env.POT_ADMIN_EMAIL = 'test-owner@example.test';
});

const signature = encode58(new Uint8Array(64).fill(7));
const routes = [
  { path: '/api/ops/tick', handler: tick.POST, body: {} },
  { path: '/api/ops/schedule', handler: schedule.POST,
    body: { id: 'test-paused-automation', enabled: false, schedule: 'test-schedule', timezone: 'UTC' } },
  { path: '/api/ingest', handler: ingest.POST, body: { signatures: [{ signature, slot: 12345 }] } },
  { path: '/mcp', handler: mcp.POST,
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'index_tick', arguments: {} } } },
];
function request(route, { cookie = '', requestOrigin = origin, extra = {} } = {}) {
  return new Request(origin + route.path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(requestOrigin == null ? {} : { origin: requestOrigin }),
      ...(cookie ? { cookie } : {}), ...extra }, body: JSON.stringify(route.body),
  });
}
async function signedCookie(address = admin, overrides = {}) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await runtime.getStore().putState('session:' + await sha256(token), {
    address, accountId: 'same-shared-account', origin, verifiedAt: Date.now(), expires: Date.now() + 60000, ...overrides,
  });
  return 'pot_session=' + token;
}
const writes = () => ({
  ticks: fixture.ticks,
  states: db.database.prepare('SELECT key,value_json FROM system_state ORDER BY key').all(),
  jobs: db.database.prepare('SELECT * FROM index_jobs ORDER BY signature').all(),
});
async function denied(options) {
  const before = writes();
  for (const route of routes) {
    const response = await route.handler(request(route, options));
    const result = await response.json();
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    if (route.path === '/mcp') {
      assert.equal(response.status, 200);
      assert.equal(result.result.isError, true);
      assert.match(result.result.content[0].text, /configured admin wallet/);
    } else {
      assert.equal(response.status, 403, route.path);
      assert.match(result.error, /configured admin wallet/);
    }
  }
  assert.deepEqual(writes(), before, 'denied requests cannot run a tick, queue a job, or change schedule metadata');
}

test('operational writes reject anonymous callers, including the former updater and service/email headers', async () => {
  await denied();
  await denied({ extra: { 'x-pot-update-token': oldUpdater, 'OAI-Sites-Authorization': 'Bearer test-only-service-token',
    'oai-authenticated-user-id': 'test-owner', 'oai-authenticated-user-email': env.POT_ADMIN_EMAIL, 'x-wallet-address': admin } });
});

test('a member or linked wallet cannot inherit admin power from its account or caller-supplied roles', async () => {
  const cookie = await signedCookie(member, { admin: true, wallets: [member, admin], primaryWallet: admin });
  await denied({ cookie, extra: { 'x-pot-update-token': oldUpdater, 'x-wallet-address': admin } });
});

test('expired, revoked, malformed and wrong-domain wallet sessions cannot perform operational writes', async () => {
  await denied({ cookie: await signedCookie(admin, { expires: Date.now() - 1 }) });
  await denied({ cookie: await signedCookie(admin, { origin: 'https://different.example.test' }) });
  const revoked = await signedCookie();
  await runtime.getStore().run('DELETE FROM system_state WHERE key=?', 'session:' + await sha256(revoked.slice('pot_session='.length)));
  await denied({ cookie: revoked });
  await denied({ cookie: 'pot_session=forged' });
});

test('a valid admin session still requires the app origin, and missing/invalid admin configuration fails closed', async () => {
  const cookie = await signedCookie();
  await denied({ cookie, requestOrigin: 'https://foreign.example.test' });
  await denied({ cookie, requestOrigin: null });
  env.POT_DEV_WALLET = '';
  await denied({ cookie });
  env.POT_DEV_WALLET = 'not-a-wallet';
  await denied({ cookie });
});

test('authorization rechecks the current configured wallet and the current session on every request', async () => {
  const original = await signedCookie();
  assert.equal(await runtime.authorizeUpdate(request(routes[0], { cookie: original })), true);
  env.POT_DEV_WALLET = member;
  await denied({ cookie: original });
  const replacement = await signedCookie(member);
  assert.equal(await runtime.authorizeUpdate(request(routes[0], { cookie: replacement })), true);
  env.POT_DEV_WALLET = admin;
  await denied({ cookie: replacement });
  // Merely changing the client header back to the admin cannot change the verified session.
  await denied({ cookie: replacement, extra: { 'x-wallet-address': admin } });
});

test('wallet-session storage failures fail closed before any operational side effect', async () => {
  const cookie = await signedCookie();
  env.DB = null;
  await denied({ cookie });
  env.DB = db;
});

test('only the current signed admin session can invoke all four operational mutations', async () => {
  const cookie = await signedCookie();
  // No updater secret is needed or used for a signed admin operation.
  delete env.POT_UPDATE_TOKEN; delete env.POT_UPDATE_TOKEN_HASH; delete env.POT_ADMIN_EMAIL;
  for (const route of routes) {
    const response = await route.handler(request(route, { cookie }));
    const payload = await response.json();
    assert.equal(response.status, 200, route.path);
    if (route.path === '/mcp') assert.equal(payload.result.isError, undefined);
    else assert.equal(payload.error, undefined);
  }
  assert.equal(fixture.ticks, 2);
  const stored = await runtime.getStore().getState('schedule');
  assert.equal(stored.id, 'test-paused-automation');
  assert.equal(stored.enabled, false);
  assert.equal(db.database.prepare('SELECT COUNT(*) count FROM index_jobs').get().count, 1);
});

test('MCP tool discovery states the wallet requirement without requiring admin access', async () => {
  const route = { path: '/mcp', body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } };
  const response = await mcp.POST(request(route, { requestOrigin: null }));
  const payload = await response.json();
  assert.equal(response.status, 200);
  const tool = payload.result.tools.find(item => item.name === 'index_tick');
  assert.match(tool.description, /signed-in session for the configured admin wallet/);
  assert.match(tool.description, /same-origin/);
  assert.equal(fixture.ticks, 0);
});

test('chat research binds only after wallet approval and can be revoked', async () => {
  const chat = new Request(origin+'/mcp',{headers:{'oai-authenticated-user-id':'test-chat'}});
  await assert.rejects(()=>chatPair(new Request(origin+'/mcp')), /Connect the Proof of Touch app/);
  const pending = await chatPair(chat);
  const link = new URL(pending.authorizationUrl).searchParams.get('link');
  assert.equal(pending.wallet,undefined);
  const signed = await signedCookie(admin);
  const browser = new Request(origin+'/api/chat-research',{headers:{cookie:signed}});
  assert.deepEqual(await updateChatPair(new Request(origin+'/api/chat-research'),link,'approve'),{status:'sign_in'});
  assert.equal((await updateChatPair(browser,link)).status,'ready');
  assert.equal((await updateChatPair(browser,link,'approve')).status,'connected');
  assert.equal((await chatPair(chat)).wallet,admin);
  const other = new Request(origin+'/mcp',{headers:{'oai-authenticated-user-id':'other-chat'}});
  assert.equal((await chatPair(other)).wallet,undefined);
  const memberCookie = await signedCookie(member);
  const otherBrowser = new Request(origin+'/api/chat-research',{headers:{cookie:memberCookie}});
  assert.deepEqual(await updateChatPair(otherBrowser,link,'revoke'),{status:'different_wallet'});
  assert.deepEqual(await updateChatPair(browser,link,'revoke'),{status:'revoked'});
  assert.equal((await chatPair(chat)).wallet,undefined);
});
