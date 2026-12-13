import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { sha256 } from '../lib/proof/store.mjs';
import { grantXReplyCredit, X_REPLY_FREE_CREDITS, X_REPLY_PRO_CREDITS, runXReplyBot } from '../lib/proof/x-reply-bot.mjs';

const origin = 'https://proofoftouch.com';
const xUserId = '1330575670313828352';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_RATE_SALT: 'rate-salt-value-16', POT_DEMO: '1' };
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
const { db } = await import(fixtureUrl);
const { getStore } = await import('../lib/proof/runtime.ts');
const route = await import('../app/api/account/x-reply/route.ts');
const { xReplyCredits } = await import('../lib/proof/x-reply-bot.mjs');
after(() => { hook.deregister(); db.database.close(); });
beforeEach(() => db.database.exec('DELETE FROM system_state; DELETE FROM leases'));

async function xSession() {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const now = new Date().toISOString();
  await getStore().putState('session:' + await sha256(token), {
    kind: 'x', xUserId, xHandle: 'proofoftouch', accountId, origin,
    verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  await getStore().putState('account:x:' + xUserId, { id: accountId });
  await getStore().putState('account:profile:' + accountId, {
    id: accountId, displayName: '', primaryWallet: '', wallets: [], createdAt: now, updatedAt: now, xUserId, xHandle: 'proofoftouch',
  });
  return token;
}
function post(token, on, originHeader = origin) {
  const headers = { cookie: 'pot_session=' + token, 'content-type': 'application/x-www-form-urlencoded' };
  if (originHeader) headers.origin = originHeader;
  return route.POST(new Request(origin + '/api/account/x-reply', { method: 'POST', headers, body: 'on=' + on }));
}

test('the reply toggle needs X, rejects a bad Origin, and grants one free credit once', async () => {
  assert.equal(X_REPLY_FREE_CREDITS, 1);
  assert.ok(X_REPLY_PRO_CREDITS > X_REPLY_FREE_CREDITS);
  const stranger = await route.POST(new Request(origin + '/api/account/x-reply', {
    method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'on=1',
  }));
  assert.equal(stranger.status, 404);
  const token = await xSession();
  const missing = await post(token, '1', '');
  assert.equal(missing.status, 403);
  const cross = await post(token, '1', 'https://evil.example');
  assert.equal(cross.status, 403);
  const saved = await post(token, '1');
  assert.equal(saved.status, 303);
  assert.equal(await xReplyCredits(getStore(), xUserId), 1);
  await getStore().run('UPDATE system_state SET value_json=? WHERE key=?', '0', 'x-reply-credit:' + xUserId);
  await post(token, '0');
  await post(token, '1');
  assert.equal(await xReplyCredits(getStore(), xUserId), 0);
  assert.equal(await grantXReplyCredit(getStore(), xUserId, X_REPLY_PRO_CREDITS), 0);
});

test('the reply bot skips people who are not opted in and people with no credit', async () => {
  const { sqliteAdapter } = await import('../services/sqlite.mjs');
  const local = sqliteAdapter();
  local.database.exec(`CREATE TABLE system_state(key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT);
    CREATE TABLE leases(name TEXT PRIMARY KEY, owner TEXT, expires INTEGER)`);
  const { EvidenceStore } = await import('../lib/proof/store.mjs');
  const store = new EvidenceStore(local);
  const mint = '7YXCAWkvEM3EshPxRxynfv9Tie5TSED9DWhr5Exqv88z';
  async function person(id, { opt = false, credits = 0 } = {}) {
    const accountId = crypto.randomUUID();
    const now = new Date().toISOString();
    await store.putState('account:x:' + id, { id: accountId });
    await store.putState('account:profile:' + accountId, {
      id: accountId, displayName: '', primaryWallet: '', wallets: [], createdAt: now, updatedAt: now, xUserId: id, xHandle: 'reader',
    });
    if (opt) await store.putState('x-reply-optin:' + id, true);
    if (credits) await store.putState('x-reply-credit:' + id, credits);
  }
  await person('1001');
  await person('1002', { opt: true, credits: 0 });
  await person('1003', { opt: true, credits: 1 });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const address = String(url);
    calls.push(address);
    if (address === 'https://api.x.com/2/oauth2/token') return Response.json({ access_token: 'access-token-value-1', refresh_token: 'rotated-refresh-token-value' });
    if (address === 'https://api.x.com/2/users/me') return Response.json({ data: { id: '4242' } });
    if (address.startsWith('https://api.x.com/2/users/4242/mentions')) {
      return Response.json({ data: [
        { id: '10', author_id: '1001', text: '🔎 $BONK' },
        { id: '11', author_id: '1002', text: '🔎 $BONK' },
        { id: '12', author_id: '1003', text: '🔎 $BONK' },
      ] });
    }
    if (address.endsWith('/media/upload/initialize')) return Response.json({ data: { id: '555001' } });
    if (address.endsWith('/append') || address.endsWith('/finalize')) return new Response(null, { status: 200 });
    if (address === 'https://api.x.com/2/tweets') return Response.json({ data: { id: '777' } }, { status: 201 });
    return new Response('no', { status: 404 });
  };
  const result = await runXReplyBot({
    env: {
      POT_X_BOT_ENABLED: 'true', POT_X_BOT_DAILY_CAP: '20',
      POT_X_CLIENT_ID: 'x-reply-bot-client', POT_X_CLIENT_SECRET: 'x-reply-bot-client-secret',
      POT_X_BOT_REFRESH_TOKEN: 'seed-refresh-token-value-0001',
    },
    store, fetch: fetchImpl, now: Date.UTC(2026, 11, 6, 12),
    search: async () => ({ kind: 'matches', candidates: [{ mint, symbol: 'BONK', liquidityUsd: 3 }] }),
    readReceipt: async () => ({ label: 'Watch', tone: 'watch', symbol: 'BONK', figures: [], checks: [{ label: 'Watch' }] }),
    renderCard: async () => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1]),
  });
  assert.equal(result.replied, 1);
  assert.equal(await xReplyCredits(store, '1003'), 0);
  assert.equal(await xReplyCredits(store, '1001'), 0);
  local.database.close();
});
