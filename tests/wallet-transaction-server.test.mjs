import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { beforeEach, after } from 'node:test';
import { Keypair, Transaction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { encode58 } from '../lib/proof/core.mjs';
import { buildPricingOrder, savePricingOrder } from '../lib/proof/pricing.mjs';
import { buildPricingTransaction } from '../lib/proof/pricing-payment.mjs';
import { buildScanPayment } from '../lib/proof/scan-wallet-payment.mjs';
import { PRODUCTION_ORIGIN as origin } from '../lib/proof/site-origins.mjs';
import { sha256 } from '../lib/proof/store.mjs';
import { approveWalletTransaction, simulateWalletTransaction, submitWalletTransaction } from '../lib/proof/wallet-transaction.mjs';
import { buildRevokeTransaction } from '../lib/proof/wallet-health.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const address = () => Keypair.generate().publicKey.toBase58();
const payer = Keypair.generate();
const wallet = payer.publicKey.toBase58();
const receiving = address();
const accountId = crypto.randomUUID();
const db = sqliteAdapter('file:wallet-review-' + crypto.randomUUID() + '?mode=memory&cache=private');
db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)');
const fixture = 'data:text/javascript,' + encodeURIComponent('export const env = {}; export const rpc = (...args) => env.testRpc(...args); export const readRpc = rpc;');
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (['cloudflare:workers', '@/lib/proof/rpc-transport.mjs', './wallet-live'].includes(specifier)) {
    return { url: fixture, shortCircuit: true };
  }
  const alias = specifier.startsWith('@/');
  if (alias || (specifier.startsWith('./') && context.parentURL?.includes('/lib/proof/') && !specifier.endsWith('.mjs'))) {
    const file = alias ? '../' + specifier.slice(2) : specifier;
    return { url: new URL(file.endsWith('.mjs') ? file : file + '.ts', alias ? import.meta.url : context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { env } = await import(fixture);
const { getStore } = await import('../lib/proof/runtime.ts');
const { POST } = await import('../app/api/wallet-transaction/route.ts');
const { releaseUnpaidInvoice } = await import('../lib/proof/scan-checkout.ts');
after(() => { hooks.deregister(); db.database.close(); });

const token = crypto.randomUUID() + crypto.randomUUID();
const unsigned = tx => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');
const signed = tx => { tx.sign(payer); return tx.serialize().toString('base64'); };
const sent = () => calls.filter(([method]) => method === 'sendTransaction');
let calls, rpc, store;
beforeEach(async () => {
  db.database.exec('DELETE FROM system_state; DELETE FROM leases');
  calls = [];
  rpc = {
    getSignaturesForAddress: () => [],
    simulateTransaction: () => ({ value: { err: null } }),
    getFeeForMessage: () => ({ value: 5000 }),
    getAccountInfo: () => ({ value: null }),
    getMinimumBalanceForRentExemption: () => 2039280,
    sendTransaction: ([bytes]) => encode58(Transaction.from(Buffer.from(bytes, 'base64')).signature),
  };
  Object.assign(env, {
    DB: db, POT_RATE_SALT: 'rate-limit-fixture-salt', POT_RECEIVING_WALLET: receiving, POT_DEMO: '0',
    testRpc: async (method, params) => { calls.push([method, params]); return rpc[method](params); },
  });
  store = getStore();
  await store.putState('session:' + await sha256(token), { kind: 'wallet', address: wallet, accountId, origin, expires: Date.now() + 60000 });
  await store.putState('account:wallet:' + wallet, { id: accountId });
  await store.putState('account:profile:' + accountId, { id: accountId, primaryWallet: wallet, wallets: [wallet] });
});

async function post(body, opts = {}) {
  const headers = { 'content-type': 'application/json', origin, ...(opts.guest ? {} : { cookie: 'pot_session=' + token }), ...opts.headers };
  const response = await POST(new Request(origin + '/api/wallet-transaction', { method: 'POST', headers, body: JSON.stringify(body) }));
  assert.match(response.headers.get('cache-control'), /no-store/);
  return { status: response.status, data: await response.json() };
}

async function pricing(rail = 'SOL') {
  const order = buildPricingOrder({ accountId, plan: 'credits-20', rail, priceUsd: 100, receiving, payer: wallet });
  await savePricingOrder(store, order);
  const tx = buildPricingTransaction(order, address());
  return { order, tx, input: { kind: 'pricing', id: order.id, action: 'simulate', transaction: unsigned(tx) } };
}

test('SOL review checks a saved order, estimates fees, then forwards only the signed bytes with preflight', async () => {
  const { tx, input } = await pricing();
  const simulation = await post(input);
  assert.deepEqual(simulation, { status: 200, data: { transaction: input.transaction, feeLamports: 5000 } });
  assert.deepEqual(calls.find(([m]) => m === 'simulateTransaction')[1], [input.transaction, {
    commitment: 'confirmed', encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false,
  }]);
  assert.deepEqual(calls.find(([m]) => m === 'getFeeForMessage')[1], [tx.serializeMessage().toString('base64'), { commitment: 'confirmed' }]);
  assert.equal(sent().length, 0);
  const submission = { ...input, action: 'submit', transaction: signed(tx) };
  const result = await post(submission);
  assert.deepEqual(result, { status: 200, data: { signature: encode58(tx.signature) } });
  assert.deepEqual(sent(), [['sendTransaction', [submission.transaction, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 }]]]);
  assert.equal((await post(submission)).status, 409);
  assert.equal(sent().length, 1);
});

test('USDC includes possible account creation rent only when needed and uses the simulated network fee', async () => {
  const { input, tx } = await pricing('USDC');
  rpc.simulateTransaction = () => ({ value: { fee: 7000, err: null } });
  const initial = await post(input);
  assert.deepEqual(initial.data, { feeLamports: 7000, transaction: input.transaction, potentialRentLamports: 2039280 });
  rpc.getAccountInfo = () => ({ value: { owner: TOKEN_PROGRAM_ID.toBase58() } });
  assert.deepEqual((await post(input)).data, { feeLamports: 7000, transaction: input.transaction });
  assert.equal(calls.some(([m]) => m === 'getFeeForMessage'), false);
  const result = await post({ ...input, action: 'submit', transaction: signed(tx) });
  assert.deepEqual(result, { status: 200, data: { signature: encode58(tx.signature) } });
});

test('saved scan invoices use the same exact transfer and are unavailable after settlement', async () => {
  const scan = { account: accountId, wallet, plan: 'single', treasury: receiving, lamports: 15000000, reference: address() };
  const key = 'scan-invoice:' + accountId + ':' + wallet + ':single';
  await store.putState(key, scan);
  const tx = buildScanPayment(scan, address());
  const input = { kind: 'scan', action: 'simulate', reference: scan.reference, transaction: unsigned(tx) };
  assert.equal((await post(input)).status, 200);
  assert.equal((await post({ ...input, action: 'submit', transaction: signed(tx) })).status, 200);
  const cancelOwner = crypto.randomUUID();
  assert.equal(await store.acquire('chain-scan:' + accountId, cancelOwner, 30), true);
  await assert.rejects(releaseUnpaidInvoice(scan, cancelOwner), /still pending/);
  assert.ok(await store.getState(key));
  await store.release('chain-scan:' + accountId, cancelOwner);
  await store.run('DELETE FROM system_state WHERE key=?', key);
  assert.equal((await post(input)).status, 409);
  assert.equal(sent().length, 1);
});

for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
  test('public revoke rechecks the exact approval and accepts one signed ' + program.toBase58().slice(0, 6) + ' revoke', async () => {
    const account = address(), delegate = address(), programId = program.toBase58();
    const info = { owner: wallet, delegate, delegatedAmount: { amount: '10' } };
    rpc.getAccountInfo = () => ({ value: { owner: programId, data: { parsed: { info } } } });
    const { transaction } = buildRevokeTransaction({ owner: wallet, tokenAccount: account, programId, recentBlockhash: address() });
    const input = { kind: 'revoke', action: 'simulate', wallet, account, delegate, transaction };
    assert.equal((await post(input, { guest: true })).status, 200);
    const submission = { ...input, action: 'submit', transaction: signed(Transaction.from(Buffer.from(transaction, 'base64'))) };
    info.delegate = address();
    assert.equal((await post(submission, { guest: true })).status, 409);
    info.delegate = delegate;
    info.delegatedAmount.amount = '0';
    assert.equal((await post(submission, { guest: true })).status, 409);
    info.delegatedAmount.amount = '10';
    assert.equal((await post(submission, { guest: true })).status, 200);
    assert.equal(sent().length, 1);
  });
}

test('the POST route serves buyers before Pro and requires an active session and matching site for payment', async () => {
  assert.equal(workspaceGate('/api/wallet-transaction', 'POST', new URLSearchParams()), null);
  assert.equal(workspaceGate('/api/wallet-transaction', 'GET', new URLSearchParams()), 'full');
  const { input, order } = await pricing();
  assert.equal((await post(input, { headers: { origin: '' } })).status, 403);
  assert.equal((await post(input, { guest: true })).status, 401);
  assert.equal((await post({ ...input, transaction: 'a'.repeat(4000) })).status, 400);
  await savePricingOrder(store, { ...order, expires: Date.now() - 1 });
  assert.equal((await post(input)).status, 409);
  await savePricingOrder(store, { ...order, accountId: crypto.randomUUID() });
  assert.equal((await post(input)).status, 409);
  await savePricingOrder(store, order);
  env.POT_RECEIVING_WALLET = address();
  assert.equal((await post(input)).status, 409);
  assert.equal(calls.length, 0);
});

test('changed quotes, unsigned submissions and stale approval inputs are never forwarded', async () => {
  const { input, order, tx } = await pricing();
  const wrongAmount = buildPricingTransaction({ ...order, lamports: order.lamports + 1 }, tx.recentBlockhash);
  assert.equal((await post({ ...input, transaction: unsigned(wrongAmount) })).status, 409);
  assert.equal((await post({ ...input, action: 'submit' })).status, 400);
  const submitted = await post({ ...input, action: 'submit', transaction: signed(wrongAmount) });
  assert.equal(submitted.status, 409);
  assert.equal(submitted.data.notSubmitted, true);
  assert.equal(calls.length, 0);
});

test('simulation and network failures produce safe errors, never a signature or RPC logs', async () => {
  const { input } = await pricing();
  rpc.simulateTransaction = () => ({ value: { err: 'InsufficientFundsForFee', logs: ['private debug detail'] } });
  const failure = await post(input);
  assert.equal(failure.status, 422);
  assert.match(failure.data.error, /network fee/);
  assert.doesNotMatch(JSON.stringify(failure), /private debug detail/);
  rpc.simulateTransaction = () => ({ value: { err: null } });
  rpc.getFeeForMessage = () => ({ value: null });
  assert.equal((await post(input)).status, 503);
  assert.equal(sent().length, 0);
});

test('a definite preflight refusal permits a fresh review but never triggers another send', async () => {
  const { input, tx } = await pricing();
  rpc.sendTransaction = () => { throw Object.assign(Error('preflight'), { code: 'RPC_-32002' }); };
  const result = await post({ ...input, action: 'submit', transaction: signed(tx) });
  assert.equal(result.status, 422);
  assert.equal(result.data.notSubmitted, true);
  assert.equal((await post(input)).status, 200);
  assert.equal(sent().length, 1);
});

test('a prior payment, concurrent checkout, or lost submission response never causes another send', async () => {
  const { order, input, tx } = await pricing();
  rpc.getSignaturesForAddress = () => [{ err: null }];
  const prior = await post(input);
  assert.equal(prior.status, 409);
  assert.equal(prior.data.notSubmitted, undefined);
  rpc.getSignaturesForAddress = () => [];
  rpc.sendTransaction = () => { throw Error('unconfirmed'); };
  const first = { ...input, action: 'submit', transaction: signed(tx) };
  const next = { ...input, action: 'submit', transaction: signed(buildPricingTransaction(order, address())) };
  const results = await Promise.all([post(first), post(next)]);
  assert.deepEqual(results.map(r => r.status).sort(), [409, 503]);
  assert.equal(results.some(r => r.data.notSubmitted), false);
  assert.equal((await post(first)).status, 409);
  assert.equal(sent().length, 1);
});

test('public alpha routes only exact wallet POSTs, permits pricing and keeps private scan purchases closed', async () => {
  env.POT_DEMO = '1';
  const url = origin + '/api/wallet-transaction';
  const request = new Request(url, { method: 'POST' });
  assert.equal(publicAlphaRequest(request, env), request);
  assert.equal(publicAlphaRequest(new Request(url), env).status, 404);
  assert.equal(publicAlphaRequest(new Request(url + '?foo=1', { method: 'POST' }), env).status, 404);
  const { input } = await pricing();
  assert.equal((await post(input)).status, 200);
  assert.equal((await post({ ...input, kind: 'scan' })).status, 403);
  delete env.POT_RATE_SALT;
  assert.equal((await post(input)).status, 200);
  assert.equal((await post({ ...input, kind: 'revoke' })).status, 503);
});

test('the browser helpers complete a mock public-alpha checkout and stop an expired order before broadcasting', async t => {
  env.POT_DEMO = '1';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/wallet-transaction');
    const request = new Request(origin + url, { ...options, headers: { ...options.headers, origin, cookie: 'pot_session=' + token } });
    return POST(publicAlphaRequest(request, env));
  });
  for (const expiresDuringReview of [false, true]) {
    const { order, tx } = await pricing();
    const intent = { kind: 'pricing', id: order.id };
    const simulation = await simulateWalletTransaction(tx, intent);
    assert.equal(simulation.feeLamports, 5000);
    if (expiresDuringReview) await savePricingOrder(store, { ...order, expires: Date.now() - 100 });
    const approving = approveWalletTransaction({
      provider: { publicKey: wallet, signTransaction: transaction => { transaction.sign(payer); return transaction; } },
      transaction: tx, simulated: simulation.transaction, stillCurrent: () => true,
      submit: bytes => submitWalletTransaction(bytes, intent),
    });
    if (expiresDuringReview) await assert.rejects(approving, { uncertain: false });
    else assert.deepEqual(await approving, { signature: encode58(tx.signature) });
  }
  assert.equal(sent().length, 1);
});

test('a paid pricing receipt is returned to status checking without another simulation or send', async () => {
  const { input, order } = await pricing();
  await store.putState('pricing-receipt:' + accountId + ':' + order.id, { signature: 'existing-receipt' });
  const result = await post(input);
  assert.equal(result.status, 409);
  assert.equal(result.data.notSubmitted, undefined);
  assert.equal(calls.length, 0);
});
