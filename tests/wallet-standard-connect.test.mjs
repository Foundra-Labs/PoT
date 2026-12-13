import test from 'node:test';
import assert from 'node:assert/strict';
import { SystemInstruction, Transaction } from '@solana/web3.js';
import { encode58 } from '../lib/proof/core.mjs';
import { isDevWallet } from '../lib/proof/account-security.mjs';
import { approveScanPayment, buildScanPayment } from '../lib/proof/scan-wallet-payment.mjs';
import { createWalletSessionGuard, setWalletPaymentApproving, walletPaymentApproving, walletProviders } from '../lib/proof/wallet-session-client.mjs';
import { connectWalletMenu, inWalletBrowser, isAndroidBrowser, isMobileBrowser, walletConnectPlan } from '../lib/proof/wallet-connect.mjs';

const key = byte => encode58(new Uint8Array(32).fill(byte));
const [payer, treasury, reference, blockhash] = [3, 4, 5, 6].map(key);
const dev = payer;
const member = treasury;
const order = { wallet: payer, treasury, reference, lamports: 15_000_000, plan: 'single' };
const signature = encode58(new Uint8Array(64).fill(7));
const next = () => new Promise(resolve => setImmediate(resolve));
const storage = () => { const values = new Map(); return { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }; };

function mockWallet({ name, address, remote = false, signAndSend, onSign }) {
  let accounts = [{ address, chains: ['solana:mainnet'], features: ['solana:signMessage', 'solana:signAndSendTransaction', 'solana:signTransaction'] }];
  const listeners = new Set();
  const wallet = {
    name, chains: ['solana:mainnet'], remote,
    get accounts() { return accounts; },
    features: {
      'standard:connect': { connect: async () => ({ accounts }) },
      'standard:events': {
        on(_event, listener) { listeners.add(listener); return () => listeners.delete(listener); },
      },
      'solana:signMessage': { signMessage: async input => { onSign?.(input); return [{ signature: new Uint8Array(64).fill(2), signedMessage: input.message }]; } },
      'solana:signAndSendTransaction': {
        supportedTransactionVersions: ['legacy', 0],
        signAndSendTransaction: input => signAndSend(input),
      },
    },
    setAccount(nextAddress) {
      accounts = [{ address: nextAddress, chains: ['solana:mainnet'], features: ['solana:signMessage', 'solana:signAndSendTransaction', 'solana:signTransaction'] }];
      for (const listener of [...listeners]) listener({ accounts });
    },
    disconnect() { accounts = []; for (const listener of [...listeners]) listener({ accounts }); },
  };
  return wallet;
}

function register(scope, ...wallets) {
  scope.addEventListener('wallet-standard:app-ready', event => event.detail.register(...wallets));
}

test('one connect button opens the injected wallet and a picker only when several wallets are present', () => {
  const phantom = { id: 'standard:Phantom', name: 'Phantom', remote: false };
  const solflare = { id: 'standard:Solflare', name: 'Solflare', remote: false };
  const mobile = { id: 'standard:Mobile Wallet Adapter', name: 'Mobile Wallet Adapter', remote: true };
  assert.equal(walletConnectPlan([phantom]).action, 'connect');
  assert.equal(walletConnectPlan([phantom]).wallet, phantom);
  assert.equal(walletConnectPlan([phantom, solflare]).action, 'pick');
  assert.deepEqual(walletConnectPlan([phantom, mobile], { inApp: true }), { action: 'connect', wallet: phantom });
  assert.equal(walletConnectPlan([phantom, solflare], { inApp: true }).action, 'pick');
  assert.equal(walletConnectPlan([]).action, 'empty');
  assert.equal(inWalletBrowser({ navigator: { userAgent: 'Mozilla/5.0 Phantom' } }), true);
  assert.equal(inWalletBrowser({ navigator: { userAgent: 'Mozilla/5.0 Solflare' } }), true);
  assert.equal(inWalletBrowser({ navigator: { userAgent: 'Mozilla/5.0' } }), false);
  assert.equal(isAndroidBrowser({ navigator: { userAgent: 'Mozilla/5.0 Android' } }), true);
  assert.equal(isAndroidBrowser({ navigator: { userAgent: 'Mozilla/5.0 iPhone' } }), false);
  assert.equal(isMobileBrowser({ navigator: { userAgent: 'Mozilla/5.0 (iPhone)' } }), true);
});

test('a phone with no injected wallet gets a picker and deep links, never a silent result', () => {
  const empty = connectWalletMenu({ action: 'empty', wallets: [] }, { mobile: true });
  assert.equal(empty.action, 'pick');
  assert.equal(empty.deepLinks, true);
  assert.match(empty.message, /Open this page in Phantom, Solflare, or Backpack/);
  assert.deepEqual(empty.wallets, []);
  const desktop = connectWalletMenu({ action: 'empty', wallets: [] }, { mobile: false });
  assert.equal(desktop.action, 'pick');
  assert.equal(desktop.deepLinks, false);
  assert.match(desktop.message, /No Solana wallet was found/);
  const phantom = { id: 'standard:Phantom', name: 'Phantom', remote: false, provider: { connect() {}, signMessage() {} } };
  const detected = connectWalletMenu({ action: 'connect', wallet: phantom }, { mobile: true });
  assert.equal(detected.deepLinks, false);
  assert.equal(detected.wallets[0].name, 'Phantom');
  const mobileOnly = { id: 'standard:Mobile Wallet Adapter', name: 'Mobile Wallet Adapter', remote: true, provider: { connect() {}, signMessage() {} } };
  const android = connectWalletMenu({ action: 'pick', wallets: [mobileOnly] }, { mobile: true });
  assert.equal(android.deepLinks, true);
  assert.equal(android.wallets[0].remote, true);
});

test('a mock standard wallet connects, signs the sign-in message, and is admin only for the exact dev key', async () => {
  const scope = new EventTarget();
  const signed = [];
  register(scope, mockWallet({ name: 'Phantom', address: dev, onSign: input => signed.push(input) }));
  const [choice] = walletProviders(scope);
  const connected = await choice.provider.connect();
  assert.equal(String(connected.publicKey), dev);
  const message = new TextEncoder().encode('Sign in to Proof of Touch');
  const result = await choice.provider.signMessage(message);
  assert.equal(signed.length, 1);
  assert.equal(signed[0].account.address, dev);
  assert.equal(Buffer.from(signed[0].message).toString(), 'Sign in to Proof of Touch');
  assert.equal(result.signature.length, 64);
  assert.equal(isDevWallet(connected.publicKey, dev), true);
  assert.equal(isDevWallet(connected.publicKey, ' \n' + dev + '\n '), true);
  const other = new EventTarget();
  register(other, mockWallet({ name: 'Solflare', address: member }));
  const memberWallet = walletProviders(other)[0];
  assert.equal(String((await memberWallet.provider.connect()).publicKey), member);
  assert.equal(isDevWallet(member, dev), false);
});

test('pay calls signAndSendTransaction before the returned promise yields', async () => {
  const scope = new EventTarget(), events = [];
  let release;
  register(scope, mockWallet({
    name: 'Backpack', address: payer,
    signAndSend(input) {
      events.push('wallet');
      assert.equal(input.chain, 'solana:mainnet');
      assert.equal(input.account.address, payer);
      const tx = Transaction.from(input.transaction);
      assert.equal(tx.recentBlockhash, blockhash);
      assert.equal(tx.feePayer.toBase58(), payer);
      assert.equal(SystemInstruction.decodeTransfer(tx.instructions[1]).lamports, BigInt(order.lamports));
      return new Promise(resolve => { release = () => resolve([{ signature: new Uint8Array(64).fill(7) }]); });
    },
  }));
  const provider = walletProviders(scope)[0].provider;
  assert.equal(provider.publicKey, payer);
  const pending = storage();
  const simulated = buildScanPayment(order, blockhash).serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');
  const promise = approveScanPayment({ order, blockhash, simulated, provider, storage: pending, stillCurrent: () => true });
  events.push('returned');
  assert.deepEqual(events, ['wallet', 'returned']);
  assert.equal(walletPaymentApproving(), true);
  release();
  assert.equal(await promise, signature);
  assert.equal(walletPaymentApproving(), false);
  assert.equal(Transaction.from(buildScanPayment(order, blockhash).serialize({ requireAllSignatures: false, verifySignatures: false })).recentBlockhash, blockhash);
});

test('an account switch or disconnect from a standard wallet ends the session, and approval pauses both', async () => {
  const calls = { logouts: 0 };
  const guard = createWalletSessionGuard({
    logout: async () => { calls.logouts++; return {}; },
    onBlock() {}, onClear() {}, onError() {}, onRefresh() {}, notify() {}, saveHint() {},
  });
  const scope = new EventTarget();
  const wallet = mockWallet({ name: 'Jupiter', address: dev, signAndSend: () => assert.fail('no payment') });
  register(scope, wallet);
  const choice = walletProviders(scope)[0];
  guard.bind(choice.provider, dev, choice.id);
  wallet.setAccount(dev);
  await next();
  assert.equal(calls.logouts, 0);
  setWalletPaymentApproving(true);
  wallet.setAccount(member);
  wallet.disconnect();
  await next();
  assert.equal(calls.logouts, 0);
  setWalletPaymentApproving(false);
  wallet.setAccount(member);
  await next();
  assert.equal(calls.logouts, 1);
  guard.stop();

  const again = createWalletSessionGuard({
    logout: async () => { calls.logouts++; return {}; },
    onBlock() {}, onClear() {}, onError() {}, onRefresh() {}, notify() {}, saveHint() {},
  });
  const fresh = new EventTarget();
  const coinbase = mockWallet({ name: 'Coinbase Wallet', address: dev, signAndSend: () => assert.fail('no payment') });
  register(fresh, coinbase);
  const selected = walletProviders(fresh)[0];
  again.bind(selected.provider, dev, selected.id);
  coinbase.disconnect();
  await next();
  assert.equal(calls.logouts, 2);
  again.stop();
  setWalletPaymentApproving(false);
});
