import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { sha256 } from '../lib/proof/store.mjs';
import { legacySigners, phantomProvider, signatureBytes, signSiwsOrMessage } from '../lib/proof/wallet-sign.mjs';

const origin = 'https://proofoftouch.com';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter('file:multi-wallet-' + ${JSON.stringify(crypto.randomUUID())} + '?mode=memory&cache=private');
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_RATE_SALT: 'rate-salt-value-16', POT_DEMO: '1' };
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
const { db } = await import(fixtureUrl);
const challenge = await import('../app/api/auth/wallet/challenge/route.ts');
const verify = await import('../app/api/auth/wallet/verify/route.ts');
const start = await import('../app/api/account/link/start/route.ts');
const { session } = await import('../lib/proof/access.ts');
const { getStore } = await import('../lib/proof/runtime.ts');
after(() => { hook.deregister(); db.database.close(); });

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { address: encode58(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)), privateKey };
}
function signatureFor(privateKey, message) {
  return [...sign(null, Buffer.from(message), privateKey)];
}
function post(route, path, body, cookie = '') {
  const headers = { origin, 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  return route.POST(new Request(origin + path, { method: 'POST', headers, body: JSON.stringify(body) }));
}

const sample = Uint8Array.from({ length: 64 }, (_, index) => index);

test('signature bytes accept every wallet return shape and reject anything that is not 64 bytes', () => {
  assert.deepEqual(signatureBytes([{ signature: sample }]), [...sample]);
  assert.deepEqual(signatureBytes({ signature: sample }), [...sample]);
  assert.deepEqual(signatureBytes(sample), [...sample]);
  assert.deepEqual(signatureBytes([...sample]), [...sample]);
  assert.deepEqual(signatureBytes(encode58(sample)), [...sample]);
  assert.deepEqual(signatureBytes(Buffer.from(sample).toString('base64')), [...sample]);
  assert.equal(signatureBytes(sample.subarray(0, 63)), null);
  assert.equal(signatureBytes(Uint8Array.from({ length: 65 }, () => 1)), null);
  assert.equal(signatureBytes('not a signature'), null);
  assert.equal(signatureBytes({ signature: [1, 2, 3] }), null);
});

test('signIn falls back to signMessage, stops on rejection, and asks once when the signed message differs', async () => {
  const message = 'Sign in to Proof of Touch';
  const input = { nonce: 'abc' };
  let prompts = 0;
  let messages = 0;
  const matched = await signSiwsOrMessage({
    features: { 'solana:signIn': { signIn: async () => [{ signature: sample, signedMessage: new TextEncoder().encode(message) }] } },
    signMessage: async () => { messages += 1; return sample; },
  }, { address: 'wallet', message, input, approveAgain: async () => { prompts += 1; return true; } });
  assert.deepEqual(matched, [...sample]);
  assert.equal(messages, 0);
  assert.equal(prompts, 0);

  const fallback = await signSiwsOrMessage({
    features: { 'solana:signIn': { signIn: async () => { throw new Error('wallet timed out'); } } },
    signMessage: async () => { messages += 1; return { signature: sample }; },
  }, { address: 'wallet', message, input });
  assert.deepEqual(fallback, [...sample]);
  assert.equal(messages, 1);

  await assert.rejects(signSiwsOrMessage({
    features: { 'solana:signIn': { signIn: async () => { throw Object.assign(new Error('User rejected'), { code: 4001 }); } } },
    signMessage: async () => { messages += 1; return sample; },
  }, { address: 'wallet', message, input }), /Sign-in was cancelled/);
  await assert.rejects(signSiwsOrMessage({
    signIn: async () => { throw new Error('User declined the request'); },
    signMessage: async () => { messages += 1; return sample; },
  }, { address: 'wallet', message, input }), /Sign-in was cancelled/);
  assert.equal(messages, 1);

  let again = 0;
  const resigned = await signSiwsOrMessage({
    signIn: async () => ({ signature: sample, signedMessage: 'a different challenge' }),
    signMessage: async () => { messages += 1; return [sample]; },
  }, {
    address: 'wallet', message, input,
    approveAgain: async () => { again += 1; return true; },
  });
  assert.equal(again, 1);
  assert.deepEqual(resigned, [...sample]);
  await assert.rejects(signSiwsOrMessage({
    signIn: async () => ({ signature: sample, signedMessage: 'a different challenge' }),
    signMessage: async () => { messages += 1; return sample; },
  }, { address: 'wallet', message, input, approveAgain: async () => false }), /Sign-in was cancelled/);
});

test('Phantom is only window.phantom.solana, and the other injected wallets still sign in', () => {
  const solana = { isPhantom: true, signMessage() {} };
  assert.equal(phantomProvider({ solana }), null);
  assert.equal(legacySigners({ solana }).length, 0);
  const phantom = { isPhantom: true, name: 'Phantom', signMessage() {} };
  assert.equal(phantomProvider({ phantom: { solana: phantom } }), phantom);
  const scope = {
    solflare: { signMessage() {} },
    backpack: { signMessage() {} },
    okxwallet: { solana: { signMessage() {} } },
    coinbaseSolana: { signMessage() {} },
    braveSolana: { signMessage() {} },
  };
  assert.deepEqual(legacySigners(scope).map(wallet => wallet.name), ['Solflare', 'Backpack', 'OKX', 'Coinbase', 'Brave']);
});

test('an X session keeps its cookie when a wallet is attached, and a wallet session can start an X link', async () => {
  const xId = crypto.randomUUID();
  const now = new Date().toISOString();
  await getStore().putState('account:profile:' + xId, {
    id: xId, displayName: '', primaryWallet: '', wallets: [], createdAt: now, updatedAt: now, xUserId: '424242', xHandle: 'reader',
  });
  await getStore().putState('account:x:424242', { id: xId });
  const token = crypto.randomUUID() + crypto.randomUUID();
  await getStore().putState('session:' + await sha256(token), {
    kind: 'x', xUserId: '424242', xHandle: 'reader', accountId: xId, origin,
    verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  const cookie = 'pot_session=' + token;
  const wallet = keypair();
  const issued = await (await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address, purpose: 'link' }, cookie)).json();
  assert.match(issued.message, /Link this wallet to X account @reader/);
  const ok = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: issued.nonce, signature: signatureFor(wallet.privateKey, issued.message),
    signedMessage: issued.message, purpose: 'link',
  }, cookie);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).linked, true);
  assert.equal(ok.headers.get('set-cookie'), null);
  const still = await session(new Request(origin + '/account', { headers: { cookie } }));
  assert.equal(still.kind, 'x');
  assert.equal(still.accountId, xId);
  assert.equal((await getStore().getState('account:wallet:' + wallet.address)).id, xId);
  assert.equal((await getStore().getState('account:profile:' + xId)).wallets[0], wallet.address);
  const profiles = db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'account:profile:%'").get().n;
  assert.equal(profiles, 1);

  const walletId = crypto.randomUUID();
  const member = keypair();
  await getStore().putState('account:profile:' + walletId, {
    id: walletId, displayName: '', primaryWallet: member.address, wallets: [member.address], createdAt: now, updatedAt: now,
  });
  await getStore().putState('account:wallet:' + member.address, { id: walletId });
  const walletToken = crypto.randomUUID() + crypto.randomUUID();
  await getStore().putState('session:' + await sha256(walletToken), {
    kind: 'wallet', address: member.address, accountId: walletId, origin,
    verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  const linked = await start.POST(new Request(origin + '/api/account/link/start', {
    method: 'POST', headers: { origin, 'content-type': 'application/json', cookie: 'pot_session=' + walletToken }, body: '{}',
  }));
  assert.equal(linked.status, 200);
  assert.match((await linked.json()).token, /^[0-9a-f]{64}$/);
  const kept = await session(new Request(origin + '/account', { headers: { cookie: 'pot_session=' + walletToken } }));
  assert.equal(kept.kind, 'wallet');
  assert.equal(kept.address, member.address);
});

test('a sign-in proof cannot merge a wallet into an active X session', async () => {
  db.database.exec('DELETE FROM system_state');
  const xId = crypto.randomUUID();
  const walletId = crypto.randomUUID();
  const now = new Date().toISOString();
  await getStore().putState('account:profile:' + xId, {
    id: xId, displayName: '', primaryWallet: '', wallets: [], createdAt: now, updatedAt: now, xUserId: '424242', xHandle: 'reader',
  });
  await getStore().putState('account:x:424242', { id: xId });
  const token = crypto.randomUUID() + crypto.randomUUID();
  await getStore().putState('session:' + await sha256(token), {
    kind: 'x', xUserId: '424242', xHandle: 'reader', accountId: xId, origin,
    verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  const wallet = keypair();
  await getStore().putState('account:profile:' + walletId, {
    id: walletId, displayName: '', primaryWallet: wallet.address, wallets: [wallet.address], createdAt: now, updatedAt: now,
  });
  await getStore().putState('account:wallet:' + wallet.address, { id: walletId });
  const cookie = 'pot_session=' + token;
  const issued = await (await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address, purpose: 'signin' }, cookie)).json();
  assert.equal(issued.message.includes('@reader'), false);
  assert.equal(JSON.stringify(issued.input).includes(xId), false);
  const refused = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: issued.nonce, signature: signatureFor(wallet.privateKey, issued.message),
    signedMessage: issued.message, purpose: 'signin',
  }, cookie);
  assert.equal(refused.status, 409);
  const body = await refused.json();
  assert.equal(body.error, 'link_required');
  assert.match(body.message, /Confirm linking this wallet/);
  assert.equal(refused.headers.get('set-cookie'), null);
  const still = await session(new Request(origin + '/account', { headers: { cookie } }));
  assert.equal(still.kind, 'x');
  assert.equal(still.accountId, xId);
  assert.equal((await getStore().getState('account:wallet:' + wallet.address)).id, walletId);
  assert.deepEqual((await getStore().getState('account:profile:' + xId)).wallets, []);
  assert.equal((await getStore().getState('account:profile:' + walletId)).id, walletId);
});

test('public sign-in does not call the routes that 404 in public alpha', () => {
  const signIn = readFileSync(new URL('../components/wallet-sign-in.tsx', import.meta.url), 'utf8');
  const boundary = readFileSync(new URL('../components/wallet-session-boundary.tsx', import.meta.url), 'utf8');
  const picker = readFileSync(new URL('../components/wallet-picker.tsx', import.meta.url), 'utf8');
  for (const source of [signIn, boundary, picker]) {
    assert.equal(source.includes("'/api/wallet'"), false);
    assert.equal(source.includes('"/api/wallet"'), false);
    assert.equal(source.includes('/api/account?'), false);
    assert.equal(source.includes("'/api/account'"), false);
  }
  assert.match(boundary, /\/api\/account\/me/);
  assert.match(boundary, /\/api\/auth\/logout/);
  assert.equal(signIn.includes('window.confirm'), false);
  assert.match(signIn, /Sign to link/);
  const page = readFileSync(new URL('../lib/proof/account-page.mjs', import.meta.url), 'utf8');
  assert.match(page, /data-wallet-purpose="link"/);
  assert.match(signIn, /sessionNeedsLink/);
  assert.match(signIn, /link_required/);
  const desk = readFileSync(new URL('../components/pricing-desk.tsx', import.meta.url), 'utf8');
  assert.match(desk, /\/api\/account\/me/);
  assert.equal(desk.includes('/api/account?summary=1&credits=1'), false);
  assert.match(picker, /purpose: linking \? 'link' : 'signin'/);
  assert.match(picker, /signedMessage: challenge.message/);
  assert.match(page, /Connect X/);
  assert.match(page, /Continue with Phantom/);
  assert.match(page, /Sign in with Phantom/);
});
