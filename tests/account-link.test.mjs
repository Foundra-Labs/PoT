import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { phantomBrowseUrl } from '../lib/proof/wallet-open.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { sha256 } from '../lib/proof/store.mjs';

const origin = 'https://proofoftouch.com';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter('file:account-link-' + ${JSON.stringify(crypto.randomUUID())} + '?mode=memory&cache=private');
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_DEMO: '1', POT_RATE_SALT: 'rate-salt-value-16' };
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
const { accountPageHtml } = await import('../lib/proof/account-page.mjs');
const { db } = await import(fixtureUrl);
const { getStore } = await import('../lib/proof/runtime.ts');
const {
  BOTH_PURCHASES, consumeLinkToken, issueLinkToken, linkAccountWallet, linkXAccount, readLinkToken, unlinkSignIn,
} = await import('../lib/proof/accounts.ts');
const start = await import('../app/api/account/link/start/route.ts');
after(() => { hook.deregister(); db.database.close(); });

const xId = '11111111-1111-4111-8111-111111111111';
const walletId = '22222222-2222-4222-8222-222222222222';
const address = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 3));

function profile(id, extra) {
  const now = new Date().toISOString();
  return { id, displayName: '', primaryWallet: '', wallets: [], createdAt: now, updatedAt: now, ...extra };
}

async function xAccount() {
  await getStore().putState('account:profile:' + xId, profile(xId, { xUserId: '424242', xHandle: 'reader' }));
  await getStore().putState('account:x:424242', { id: xId });
}

async function walletAccount(id = walletId) {
  await getStore().putState('account:profile:' + id, profile(id, { primaryWallet: address, wallets: [address] }));
  await getStore().putState('account:wallet:' + address, { id });
}

test('a link token is single use, expires, rejects the wrong account, and is not stored raw', async () => {
  await xAccount();
  const issued = await issueLinkToken(getStore(), xId, 1_000);
  assert.match(issued.token, /^[0-9a-f]{64}$/);
  assert.equal(issued.expires, 1_000 + 10 * 60 * 1000);
  const stored = db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'account-link:%'").all();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].value_json.includes(issued.token), false);
  assert.equal((await readLinkToken(getStore(), issued.token, issued.expires - 1)).accountId, xId);
  await assert.rejects(consumeLinkToken(getStore(), issued.token, walletId, issued.expires - 1), { code: 'account' });
  assert.equal(await consumeLinkToken(getStore(), issued.token, xId, issued.expires - 1), xId);
  await assert.rejects(consumeLinkToken(getStore(), issued.token, xId, issued.expires - 1), { code: 'replay' });
  const stale = await issueLinkToken(getStore(), xId, 1_000);
  await assert.rejects(consumeLinkToken(getStore(), stale.token, '', stale.expires + 1), { code: 'expired' });
  const page = origin + '/account?link=' + issued.token;
  assert.equal(phantomBrowseUrl(page, origin), 'https://phantom.com/ul/browse/' + encodeURIComponent(page) + '?ref=' + encodeURIComponent(origin));
});

test('an empty wallet account merges, a purchased one is refused, and the last sign-in stays', async () => {
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  await getStore().putState('pricing-receipt:' + xId + ':order', { plan: 'credits-20', signature: 'sig' });
  const linked = await linkAccountWallet(xId, address);
  assert.equal(linked.id, xId);
  assert.deepEqual(linked.wallets, [address]);
  assert.equal(linked.xHandle, 'reader');
  assert.equal((await getStore().getState('account:wallet:' + address)).id, xId);
  assert.equal(await getStore().getState('account:profile:' + walletId), null);
  assert.equal((await getStore().getState('pricing-receipt:' + xId + ':order')).signature, 'sig');
  const bought = '33333333-3333-4333-8333-333333333333';
  const other = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 9));
  await getStore().putState('account:profile:' + bought, profile(bought, { primaryWallet: other, wallets: [other] }));
  await getStore().putState('account:wallet:' + other, { id: bought });
  await getStore().putState('pricing-receipt:' + bought + ':order', { plan: 'credits-20' });
  await assert.rejects(linkAccountWallet(xId, other), { code: 'wallet-purchases', message: BOTH_PURCHASES });
  assert.equal((await getStore().getState('account:wallet:' + other)).id, bought);
  const removed = await unlinkSignIn(xId, { kind: 'wallet', address });
  assert.deepEqual(removed.wallets, []);
  await assert.rejects(unlinkSignIn(xId, { kind: 'x' }), { code: 'last-sign-in' });
});

test('the account page offers a wallet link and states what is stored', async () => {
  const signedOut = accountPageHtml({ signedIn: false });
  assert.equal(signedOut.includes('coming soon'), false);
  assert.match(signedOut, /Link a wallet to the X account you use for replies/);
  const xOnly = accountPageHtml({
    signedIn: true, account: { displayName: 'Ada' }, plan: { tier: 'Free' }, credits: { balance: 1 },
    identities: { x: { handle: 'reader' }, wallets: [] },
  });
  assert.match(xOnly, /data-wallet-link[^>]*>Connect wallet/);
  assert.match(xOnly, /data-wallet-link[^>]*data-x-handoff/);
  const walletOnly = accountPageHtml({
    signedIn: true, account: { displayName: 'Ada' }, plan: { tier: 'Free' }, credits: { balance: 1 },
    identities: { wallets: [{ address, signedIn: true }] },
  });
  assert.match(walletOnly, /data-wallet-link[^>]*>Connect wallet/);
  assert.doesNotMatch(walletOnly, /data-x-handoff/);
  assert.match(xOnly, /Connect X|@reader/);
  assert.equal(xOnly.includes('Sign in with either one'), false);
  assert.match(xOnly, /Linking stores your X handle and wallet address with your account\./);
  const both = accountPageHtml({
    signedIn: true, account: { displayName: 'Ada' }, plan: { tier: 'Free' }, credits: { balance: 1 },
    identities: { x: { handle: 'reader' }, wallets: [{ address, signedIn: true }] },
  });
  assert.match(both, /Sign in with either one\. Your plan, credits and receipts are the same\./);
  assert.match(both, /@reader/);
  assert.equal(both.includes('Link this wallet to @'), false);
  assert.equal(both.includes('@handle'), false);
  const asking = accountPageHtml({
    signedIn: true, account: { displayName: 'Ada' }, plan: { tier: 'Free' }, credits: { balance: 1 },
    identities: { x: { handle: 'reader' }, wallets: [] },
  }, { linkHandle: 'reader' });
  assert.match(asking, /Link this wallet to @reader\?/);
  assert.equal(accountPageHtml({ signedIn: false }, { linkHandle: '' }).includes('Link this wallet to @'), false);
  assert.equal(accountPageHtml({ signedIn: false }, { linkHandle: 'not a handle' }).includes('Link this wallet to @'), false);
  assert.match(both, new RegExp(address.slice(0, 4) + '…' + address.slice(-4)));
  assert.match(both, /data-wallet-link[^>]*>Connect wallet/);
  const demo = { POT_DEMO: '1' };
  const token = 'ab'.repeat(32);
  assert.equal(publicAlphaRequest(new Request(origin + '/account?link=' + token), demo) instanceof Response, false);
  assert.equal(publicAlphaRequest(new Request(origin + '/api/account/link/start', { method: 'POST' }), demo) instanceof Response, false);
  const sessionToken = crypto.randomUUID() + crypto.randomUUID();
  await getStore().putState('session:' + await sha256(sessionToken), {
    kind: 'x', xUserId: '424242', xHandle: 'reader', accountId: xId, origin,
    verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  const response = await start.POST(new Request(origin + '/api/account/link/start', {
    method: 'POST', headers: { origin, cookie: 'pot_session=' + sessionToken },
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.match(body.token, /^[0-9a-f]{64}$/);
  const saved = db.database.prepare("SELECT value_json FROM system_state WHERE key LIKE 'account-link:%'").all().map(row => row.value_json).join('\n');
  assert.equal(saved.includes(body.token), false);
});

test('one purchase merges into that account, an expired order does not count, and the scan lease is taken first', async () => {
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  const orderId = crypto.randomUUID();
  const now = Date.now();
  await getStore().putState('pricing-order:' + orderId, { accountId: walletId, asset: 'USDC', expires: now - 25 * 60 * 60 * 1000, status: 'waiting' });
  const expired = await linkAccountWallet(xId, address);
  assert.equal(expired.id, xId);
  assert.equal(await getStore().getState('account:profile:' + walletId), null);
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  await getStore().putState('pricing-order:' + orderId, { accountId: walletId, asset: 'USDC', expires: now - 60 * 60 * 1000, status: 'waiting' });
  await assert.rejects(linkAccountWallet(xId, address), { code: 'wallet-has-purchases' });
  const intoWallet = await linkXAccount(walletId, '424242', 'reader');
  assert.equal(intoWallet.id, walletId);
  assert.equal(intoWallet.xHandle, 'reader');
  assert.equal(await getStore().getState('account:profile:' + xId), null);
  assert.equal((await getStore().getState('account:x:424242')).id, walletId);
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  await getStore().putState('pricing-receipt:' + xId + ':order', { plan: 'credits-20' });
  await getStore().putState('pricing-receipt:' + walletId + ':paid', { plan: 'credits-20' });
  await assert.rejects(linkAccountWallet(xId, address), { code: 'wallet-purchases', message: BOTH_PURCHASES });
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  const owner = crypto.randomUUID();
  assert.equal(await getStore().acquire('chain-scan:' + walletId, owner, 60), true);
  await assert.rejects(linkAccountWallet(xId, address), { status: 429 });
  assert.equal((await getStore().getState('account:wallet:' + address)).id, walletId);
  assert.equal(await getStore().getState('account:profile:' + walletId) === null, false);
  await getStore().release('chain-scan:' + walletId, owner);
});

test('a wallet session merges into the X account that has purchases, and the other way keeps the wallet account', async () => {
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  await getStore().putState('pricing-receipt:' + xId + ':order', { plan: 'credits-20' });
  const walletFirst = await linkXAccount(walletId, '424242', 'reader');
  assert.equal(walletFirst.id, xId);
  assert.deepEqual(walletFirst.wallets, [address]);
  assert.equal(await getStore().getState('account:profile:' + walletId), null);
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  await getStore().putState('pricing-receipt:' + walletId + ':order', { plan: 'credits-20' });
  await assert.rejects(linkAccountWallet(xId, address), { code: 'wallet-has-purchases' });
  assert.equal((await getStore().getState('account:wallet:' + address)).id, walletId);
  assert.equal((await getStore().getState('account:profile:' + xId)).xHandle, 'reader');
});

test('a forced link from a signed-out wallet cannot finish without the consent line and the same token', async () => {
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  const issued = await issueLinkToken(getStore(), xId);
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const victim = encode58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const challenge = await import('../app/api/auth/wallet/challenge/route.ts');
  const verify = await import('../app/api/auth/wallet/verify/route.ts');
  const ask = (token) => challenge.POST(new Request(origin + '/api/auth/wallet/challenge', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ address: victim, link: token }),
  }));
  const first = await (await ask(issued.token)).json();
  const statement = 'Link this wallet to X account @reader. Only sign if you started this from that account.';
  assert.ok(first.message.includes(statement));
  const signature = [...new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(first.message)))];
  const postVerify = (nonce, message, sig, token) => verify.POST(new Request(origin + '/api/auth/wallet/verify', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ address: victim, nonce, signature: sig, signedMessage: message, purpose: 'link', link: token }),
  }));
  const wrong = await postVerify(first.nonce, first.message, signature, 'ab'.repeat(32));
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).error, 'token');
  assert.equal(await getStore().getState('account:wallet:' + victim), null);
  const second = await (await ask(issued.token)).json();
  const again = [...new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(second.message)))];
  const stripped = second.message.replace(statement, 'Link this wallet.');
  const refused = await postVerify(second.nonce, stripped, again, issued.token);
  assert.equal(refused.status, 400);
  assert.notEqual((await refused.json()).error, undefined);
  const third = await (await ask(issued.token)).json();
  const signed = [...new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(third.message)))];
  const ok = await postVerify(third.nonce, third.message, signed, issued.token);
  assert.equal(ok.status, 200);
  assert.equal((await getStore().getState('account:wallet:' + victim)).id, xId);
});

test('a forced token link against a wallet with purchases is refused', async () => {
  db.database.exec('DELETE FROM system_state');
  await xAccount();
  await walletAccount();
  await getStore().putState('pricing-receipt:' + walletId + ':order', { plan: 'credits-20' });
  const issued = await issueLinkToken(getStore(), xId);
  const challenge = await import('../app/api/auth/wallet/challenge/route.ts');
  const response = await challenge.POST(new Request(origin + '/api/auth/wallet/challenge', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ address, link: issued.token }),
  }));
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.message, 'This wallet already has purchases. Sign in with this wallet, then tap Link X.');
  assert.equal(body.error, 'wallet-has-purchases');
  await assert.rejects(linkAccountWallet(xId, address), {
    code: 'wallet-has-purchases',
    message: 'This wallet already has purchases. Sign in with this wallet, then tap Link X.',
  });
  assert.equal((await getStore().getState('account:wallet:' + address)).id, walletId);
  assert.equal((await getStore().getState('account:profile:' + xId)).xHandle, 'reader');
  assert.equal((await getStore().getState('account:profile:' + walletId)).wallets.length, 1);
});
