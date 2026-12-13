import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';

async function keypair() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  return { ...pair, address: encode58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))) };
}
const owner = await keypair(), member = await keypair(), other = await keypair();
const origin = 'https://proof.example.test';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import {sqliteAdapter} from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db=sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env={DB:db,POT_DEV_WALLET:'${owner.address}',POT_RECEIVING_WALLET:'${owner.address}',POT_RATE_SALT:'rate-salt-value-16'};
  const unexpected=()=>{throw Error('A wallet sign-in must not call a market, identity, or RPC provider');};
  export const labelReport=unexpected,lookupNames=unexpected,identityQuery=unexpected,configuredRpc=unexpected,
    researchIdentity=unexpected,withPublicResearch=unexpected,rpcRequest=unexpected,portfolio=unexpected,
    assessMint=unexpected,exploreWallet=unexpected,profile=unexpected,rpc=unexpected,markets=unexpected;
`);
const unrelated = new Set(['identity-live', 'identity.mjs', 'rpc-config', 'research', 'live', 'wallet-live']);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers' ||
      (specifier.startsWith('@/lib/proof/') && unrelated.has(specifier.slice('@/lib/proof/'.length))) ||
      (specifier === './wallet-live' && context.parentURL?.endsWith('/lib/proof/access.ts'))) {
    return { url: fixtureUrl, shortCircuit: true };
  }
  if (specifier.startsWith('@/lib/proof/')) {
    const file = specifier.slice(2) + (/\.(?:mjs|ts)$/.test(specifier) ? '' : '.ts');
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if (['./runtime', './accounts', './access'].includes(specifier) && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const route = await import('../app/api/wallet/route.ts');
const account = await import('../app/api/account/route.ts');
const { session } = await import('../lib/proof/access.ts');
const { walletAdmin } = await import('../lib/proof/accounts.ts');
const { getStore } = await import('../lib/proof/runtime.ts');
const { db, env } = await import(fixtureUrl);
after(() => { hook.deregister(); db.database.close(); });
beforeEach(() => {
  db.database.exec('DELETE FROM system_state; DELETE FROM leases');
  env.POT_DEV_WALLET = owner.address;
  env.POT_RECEIVING_WALLET = owner.address;
});

function post(body, { cookie = '', requestOrigin = origin, extraHeaders = {} } = {}) {
  return new Request(origin + '/api/wallet', { method: 'POST',
    headers: { 'content-type': 'application/json', origin: requestOrigin, ...(cookie ? { cookie } : {}), ...extraHeaders },
    body: JSON.stringify(body),
  });
}
const get = cookie => new Request(origin + '/api/account?summary=1', { headers: cookie ? { cookie } : {} });
const sessionCount = () => db.database.prepare("SELECT COUNT(*) count FROM system_state WHERE key LIKE 'session:%'").get().count;
async function challenge(pair, { purpose = 'signin', cookie = '', extra = {} } = {}) {
  const response = await route.POST(post({ action: 'challenge', address: pair.address, purpose, ...extra }, { cookie }));
  assert.equal(response.status, 200, await response.clone().text());
  const data = await response.json();
  assert.equal(typeof data.nonce, 'string');
  assert.ok(data.message.includes('Wallet: ' + pair.address));
  assert.ok(data.message.startsWith(origin));
  assert.match(data.message, /No transaction or spending approval\./);
  return data;
}
async function signature(pair, message) {
  return Array.from(new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(message))));
}
async function signIn(pair, options = {}) {
  const proof = await challenge(pair, options);
  const response = await route.POST(post({ action: 'verify', nonce: proof.nonce, signature: await signature(pair, proof.message) }, options));
  assert.equal(response.status, 200, await response.clone().text());
  const setCookie = response.headers.get('set-cookie');
  assert.ok(setCookie);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=86400']) assert.ok(setCookie.includes(flag));
  return { cookie: setCookie.split(';')[0], response, proof };
}

test('admin challenge discloses its administrative scope and a real signature creates the admin session', async () => {
  const { cookie, proof } = await signIn(owner);
  assert.match(proof.message, /Administrator sign-in/);
  assert.match(proof.message, /support, data connections, and operational updates/);
  assert.equal(proof.message.includes('Read-only account access'), false);
  const saved = await session(get(cookie));
  assert.equal(saved.address, owner.address);
  assert.equal(saved.origin, origin);
  assert.equal(await walletAdmin(get(cookie)), true);
  assert.deepEqual(await (await account.GET(get(cookie))).json(), { signedIn: true, address: owner.address, admin: true });
  assert.equal(await getStore().getState('challenge:' + proof.nonce), null);
});

test('a member cannot spoof the admin wallet through challenge or verify fields and headers', async () => {
  assert.equal(env.POT_RECEIVING_WALLET, env.POT_DEV_WALLET);
  const proof = await challenge(member, { extra: { admin: true, wallet: owner.address, treasury: owner.address } });
  assert.match(proof.message, /Member account sign-in/);
  assert.equal(proof.message.includes('Administrator sign-in'), false);
  const response = await route.POST(post({ action: 'verify', nonce: proof.nonce,
    signature: await signature(member, proof.message), address: owner.address, wallet: owner.address, admin: true,
    role: 'admin', treasury: owner.address }, { extraHeaders: { 'x-wallet-address': owner.address,
    'oai-authenticated-user-id': 'test-owner', 'oai-authenticated-user-email': 'test-owner@example.test' } }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.equal((await session(get(cookie))).address, member.address);
  assert.equal(await walletAdmin(get(cookie)), false);
  assert.deepEqual(await (await account.GET(get(cookie))).json(), { signedIn: true, address: member.address, admin: false });
});

test('linking the admin wallet associates accounts without changing the active member session or granting its role', async () => {
  const { cookie } = await signIn(member);
  const proof = await challenge(owner, { purpose: 'link', cookie });
  assert.match(proof.message, /wallet association/);
  assert.match(proof.message, /Linked wallets do not inherit administrator access/);
  assert.equal(proof.message.includes('Administrator sign-in'), false);
  assert.ok(proof.message.includes('Signed-in wallet: ' + member.address));
  const response = await route.POST(post({ action: 'verify', nonce: proof.nonce,
    signature: await signature(owner, proof.message), purpose: 'signin', admin: true }, { cookie }));
  assert.equal(response.status, 200);
  const linked = await response.json();
  assert.equal(linked.linked, true);
  assert.ok(linked.account.wallets.includes(member.address));
  assert.ok(linked.account.wallets.includes(owner.address));
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal((await session(get(cookie))).address, member.address);
  assert.equal(await walletAdmin(get(cookie)), false);
  const adminLogin = await signIn(owner, { cookie });
  assert.equal(await walletAdmin(get(adminLogin.cookie)), true);
  assert.equal(await session(get(cookie)), null, 'a later actual sign-in revokes the previous member session');
});

test('forged verification and replayed admin proof cannot issue or replace a session', async () => {
  const proof = await challenge(owner);
  const forged = await route.POST(post({ action: 'verify', nonce: proof.nonce, signature: await signature(member, proof.message) }));
  assert.equal(forged.status, 400);
  assert.equal(forged.headers.get('set-cookie'), null);
  assert.equal(sessionCount(), 0);
  assert.ok(await getStore().getState('challenge:' + proof.nonce), 'invalid signatures cannot consume the owner proof');
  const body = { action: 'verify', nonce: proof.nonce, signature: await signature(owner, proof.message) };
  const verified = await route.POST(post(body));
  assert.equal(verified.status, 200);
  const cookie = verified.headers.get('set-cookie').split(';')[0];
  assert.equal(sessionCount(), 1);
  const replay = await route.POST(post(body, { cookie }));
  assert.equal(replay.status, 400);
  assert.equal(replay.headers.get('set-cookie'), null);
  assert.equal(sessionCount(), 1);
  assert.equal(await walletAdmin(get(cookie)), true);
});

test('logout revokes persisted admin authority and rejects cross-origin attempts before changing it', async () => {
  const { cookie } = await signIn(owner);
  const foreign = await route.POST(post({ action: 'logout' }, { cookie, requestOrigin: 'https://foreign.example.test' }));
  assert.equal(foreign.status, 403);
  assert.equal(await walletAdmin(get(cookie)), true);
  const logout = await route.POST(post({ action: 'logout' }, { cookie }));
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(await session(get(cookie)), null);
  assert.equal(await walletAdmin(get(cookie)), false);
  assert.equal(sessionCount(), 0);
});

test('signing in with another wallet revokes the old admin session and returns a member session', async () => {
  const adminLogin = await signIn(owner);
  const memberLogin = await signIn(member, { cookie: adminLogin.cookie });
  assert.equal(await session(get(adminLogin.cookie)), null);
  assert.equal(await walletAdmin(get(memberLogin.cookie)), false);
  assert.equal((await session(get(memberLogin.cookie))).address, member.address);
  assert.equal(sessionCount(), 1);
});

test('wallet linking requires the initiating signed session and cannot be completed after switching wallets', async () => {
  const anonymous = await route.POST(post({ action: 'challenge', purpose: 'link', address: other.address }));
  assert.equal(anonymous.status, 401);
  const first = await signIn(member);
  const proof = await challenge(other, { purpose: 'link', cookie: first.cookie });
  const replacement = await signIn(owner, { cookie: first.cookie });
  const response = await route.POST(post({ action: 'verify', nonce: proof.nonce,
    signature: await signature(other, proof.message) }, { cookie: replacement.cookie }));
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(await getStore().getState('account:wallet:' + other.address), null);
  assert.equal((await session(get(replacement.cookie))).address, owner.address);
});

test('on staging the dev wallet session is Lax so Phantom keeps it, and admin still requires that session', async () => {
  env.POT_STAGING_GATE = '1';
  try {
    const proof = await challenge(owner);
    const response = await route.POST(post({ action: 'verify', nonce: proof.nonce, signature: await signature(owner, proof.message) }));
    assert.equal(response.status, 200);
    const setCookie = response.headers.get('set-cookie');
    assert.match(setCookie, /SameSite=Lax/);
    assert.equal(setCookie.includes('SameSite=Strict'), false);
    const cookie = setCookie.split(';')[0];
    assert.equal((await (await account.GET(get(cookie))).json()).admin, true);
    assert.deepEqual(await (await account.GET(get())).json(), { signedIn: false, address: null, admin: false });
    const memberProof = await challenge(member);
    const memberResponse = await route.POST(post({ action: 'verify', nonce: memberProof.nonce, signature: await signature(member, memberProof.message) }));
    const memberCookie = memberResponse.headers.get('set-cookie').split(';')[0];
    assert.equal((await (await account.GET(get(memberCookie))).json()).admin, false);
    const spoof = await account.GET(new Request(origin + '/api/account?summary=1', { headers: { cookie: memberCookie, 'x-wallet-address': owner.address } }));
    assert.equal((await spoof.json()).admin, false);
  } finally {
    delete env.POT_STAGING_GATE;
  }
});
