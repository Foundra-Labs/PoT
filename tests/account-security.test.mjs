import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { canonicalJson } from '../lib/proof/store.mjs';
import { adminAccessProblem, consumeWalletProof, isDevWallet, isOperatorWallet } from '../lib/proof/account-security.mjs';

async function proof(purpose = 'signin') {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const address = encode58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const nonce = crypto.randomUUID(), origin = 'https://proof.example.test';
  const challenge = { address, message: origin + '\nNonce: ' + nonce + '\n' + purpose, origin, purpose, expires: Date.now() + 300000, ...(purpose === 'link' ? { requestingWallet: 'active-wallet', accountId: 'account-1' } : {}) };
  const signature = Array.from(new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(challenge.message))));
  let saved = challenge;
  const store = { async getState() { return saved; }, async run(sql, key, value) {
    const changed = saved && value === canonicalJson(saved); if (changed) saved = null;
    return { meta: { changes: changed ? 1 : 0 } };
  } };
  return { store, challenge, input: { nonce, signature, origin } };
}

test('a valid wallet proof is consumed once and replay is rejected', async () => {
  const { store, challenge, input } = await proof();
  assert.equal((await consumeWalletProof(store, input)).address, challenge.address);
  await assert.rejects(consumeWalletProof(store, input), /invalid wallet proof/);
});
test('wrong domains, forged signatures, expired challenges and a changed linking session cannot authenticate', async () => {
  const { store, input, challenge } = await proof('link');
  await assert.rejects(consumeWalletProof(store, { ...input, currentWallet: 'different-wallet' }), /invalid wallet proof/);
  await assert.rejects(consumeWalletProof(store, { ...input, currentWallet: 'active-wallet', origin: 'https://evil.test' }), /invalid wallet proof/);
  await assert.rejects(consumeWalletProof(store, { ...input, currentWallet: 'active-wallet', signature: Array(64).fill(0) }), /invalid wallet proof/);
  await assert.rejects(consumeWalletProof(store, { ...input, currentWallet: 'active-wallet' }, challenge.expires + 1), /invalid wallet proof/);
  assert.equal((await consumeWalletProof(store, { ...input, currentWallet: 'active-wallet' })).purpose, 'link');
});
test('only the exact configured dev wallet is an admin; missing configuration fails closed', () => {
  const dev = '3qywYFmCbouvC2EDKbe7FSDxgjYFPcJ1V2nYtSvKAmCV';
  assert.equal(isDevWallet(dev, dev), true);
  assert.equal(isDevWallet(dev, ' \n' + dev + '\n '), true);
  assert.equal(isDevWallet('So11111111111111111111111111111111111111112', dev), false);
  assert.equal(isDevWallet(dev, ''), false);
  assert.equal(isDevWallet(dev, '   '), false);
  assert.equal(isDevWallet('@ProofOfTouch', dev), false);
  assert.equal(isDevWallet(dev.slice(0, -1) + 'x', dev), false);
  const staging = adminAccessProblem(401, { error: 'staging_session_expired' });
  assert.equal(staging.kind, 'staging');
  assert.equal(staging.message, 'Staging sign-in expired, reload to sign in again');
  assert.equal(adminAccessProblem(401, { error: 'Sign in with the dev wallet to open the admin panel. The wallet signs a message, not a transaction.' }).kind, 'signin');
  assert.equal(adminAccessProblem(403, { error: 'This wallet has member access.' }).kind, 'wallet');
  assert.equal(adminAccessProblem(200, { admin: true }), null);
  assert.equal(isOperatorWallet(dev, { POT_DEV_WALLET: dev, POT_DEMO: '1' }), false);
  assert.equal(isOperatorWallet(dev, { POT_DEV_WALLET: dev }), true);
});
