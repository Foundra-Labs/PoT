import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey, Transaction } from '@solana/web3.js';
import { createRevokeInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { encode58 } from '../lib/proof/core.mjs';
import { buildPricingTransaction } from '../lib/proof/pricing-payment.mjs';
import { buildScanPayment, scanWalletChoices } from '../lib/proof/scan-wallet-payment.mjs';
import { approveWalletTransaction, simulateWalletTransaction, submitWalletTransaction } from '../lib/proof/wallet-transaction.mjs';

// Ephemeral test accounts. All wallet and network operations run in memory.
const payer = Keypair.generate(), wallet = payer.publicKey.toBase58();
const merchant = Keypair.generate().publicKey;
const reference = Keypair.generate().publicKey.toBase58();
const blockhash = Keypair.generate().publicKey.toBase58();
const order = { wallet, receiving: merchant.toBase58(), reference, asset: 'SOL', lamports: 5_000_000 };
const intent = { kind: 'pricing', id: 'order-1' };
const makeTx = () => buildPricingTransaction(order, blockhash);
const unsigned = tx => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');
const sign = tx => { tx.sign(payer); return tx; };
const otherSignature = encode58(new Uint8Array(64).fill(8));

function request(provider, overrides = {}) {
  const transaction = makeTx();
  return { transaction, simulated: unsigned(transaction), provider: { publicKey: wallet, ...provider },
    stillCurrent: () => true, submit: () => assert.fail('unexpected submit'), ...overrides };
}

function registerWallet({ signTransaction, signAndSendTransaction, versions = ['legacy'] }) {
  const scope = new EventTarget();
  const features = {
    'standard:connect': { connect: async () => ({ accounts: [account] }) },
    'standard:events': { on: () => () => {} },
    'solana:signMessage': { signMessage: () => assert.fail('message signing not requested') },
  };
  if (signTransaction) features['solana:signTransaction'] = { supportedTransactionVersions: versions, signTransaction };
  if (signAndSendTransaction) features['solana:signAndSendTransaction'] = { supportedTransactionVersions: ['legacy'], signAndSendTransaction };
  const account = { address: wallet, chains: ['solana:mainnet'], features: Object.keys(features) };
  const candidate = { name: 'Fixture', chains: ['solana:mainnet'], accounts: [account], features };
  scope.addEventListener('wallet-standard:app-ready', event => event.detail.register(candidate));
  return scanWalletChoices(scope, wallet)[0]?.provider;
}

test('review simulates and signs exactly one supported message, then sends only the signed bytes via the app', async t => {
  const mint = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  const usdcAccount = getAssociatedTokenAddressSync(mint, merchant);
  const cases = [
    [intent, makeTx()],
    [intent, buildPricingTransaction({ ...order, asset: 'USDC', usdcAccount, usdcAmount: '5000000' }, blockhash)],
    [{ kind: 'scan', reference }, buildScanPayment({ ...order, plan: 'single', treasury: order.receiving }, blockhash)],
    [{ kind: 'revoke', wallet, account: usdcAccount.toBase58(), delegate: reference },
      new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(createRevokeInstruction(usdcAccount, payer.publicKey))],
  ];
  let expectedIntent, expectedUnsigned, signature, events;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/wallet-transaction');
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.redirect, 'manual');
    const { action, transaction, ...payload } = JSON.parse(options.body);
    assert.deepEqual(payload, expectedIntent);
    events.push(action);
    if (action === 'simulate') {
      assert.equal(transaction, expectedUnsigned);
      return Response.json({ transaction, feeLamports: 5000, potentialRentLamports: 2039280 });
    }
    const returned = Transaction.from(Buffer.from(transaction, 'base64'));
    assert.equal(returned.verifySignatures(), true);
    assert.deepEqual(returned.serializeMessage(), Transaction.from(Buffer.from(expectedUnsigned, 'base64')).serializeMessage());
    assert.equal(encode58(returned.signature), signature);
    return Response.json({ signature });
  });
  for (const [index, [approval, transaction]] of cases.entries()) {
    expectedIntent = approval;
    expectedUnsigned = unsigned(transaction);
    events = [];
    const provider = registerWallet({
      signTransaction(input) {
        events.push('wallet');
        assert.equal(input.account.address, wallet);
        assert.equal(input.chain, 'solana:mainnet');
        assert.equal(Buffer.from(input.transaction).toString('base64'), expectedUnsigned);
        const result = sign(Transaction.from(input.transaction));
        signature = encode58(result.signature);
        return [{ signedTransaction: result.serialize() }];
      },
      signAndSendTransaction: index === 0 ? undefined : () => assert.fail('must prefer signing'),
    });
    assert.equal(provider.canSend(wallet), true, 'supports both sign-only and dual-mode wallets');
    assert.equal(provider.canSign(wallet), true);
    const quote = await simulateWalletTransaction(transaction, approval);
    assert.deepEqual(quote, { transaction: expectedUnsigned, feeLamports: 5000, potentialRentLamports: 2039280 });
    const pending = approveWalletTransaction({
      transaction, simulated: quote.transaction, provider, stillCurrent: () => true,
      submit: signed => submitWalletTransaction(signed, approval),
      onSubmitting(value) { events.push('save'); assert.equal(value, signature); },
    });
    assert.deepEqual(events, ['simulate', 'wallet'], 'wallet is called on the approval tap');
    assert.deepEqual(await pending, { signature });
    assert.deepEqual(events, ['simulate', 'wallet', 'save', 'submit']);
  }
});

test('simulation requires the reviewed bytes and a valid fee, and exposes the server’s display error', async t => {
  const transaction = makeTx(), bytes = unsigned(transaction);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Insufficient SOL for the network fee.' }, { status: 422 }));
  await assert.rejects(simulateWalletTransaction(transaction, intent), /Insufficient SOL/);
  for (const data of [{ transaction: bytes }, { transaction: 'changed', feeLamports: 5000 },
    { transaction: bytes, feeLamports: -1 }, { transaction: bytes, feeLamports: 5000, potentialRentLamports: 1.5 }]) {
    fetch.mock.mockImplementation(async () => Response.json(data));
    await assert.rejects(simulateWalletTransaction(transaction, intent), /Unable to simulate/);
  }
  fetch.mock.mockImplementation(async () => Response.json({ transaction: bytes, feeLamports: 5000 }));
  assert.equal((await simulateWalletTransaction(transaction, intent)).potentialRentLamports, 0);
});

test('an unreviewed, changed, disconnected or stale request cannot open the wallet', async () => {
  let calls = 0;
  const provider = { signTransaction: () => { calls++; } };
  for (const change of [{ simulated: '' }, { simulated: undefined }, { stillCurrent: () => false },
    { transaction: buildPricingTransaction({ ...order, lamports: 777 }, blockhash) },
    { provider: { ...provider, publicKey: merchant } }]) {
    await assert.rejects(approveWalletTransaction(request(provider, change)), { uncertain: false });
  }
  assert.equal(calls, 0);
});

test('a possible prior payment requires a status check while a definite simulation refusal does not', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Check your receipt.' }, { status: 409 }));
  await assert.rejects(simulateWalletTransaction(makeTx(), intent), { uncertain: true, message: 'Check your receipt.' });
  fetch.mock.mockImplementation(async () => Response.json({ error: 'Checkout expired.', notSubmitted: true }, { status: 409 }));
  await assert.rejects(simulateWalletTransaction(makeTx(), intent), error => !error.uncertain && error.message === 'Checkout expired.');
});

test('signing errors never trigger fallback, and an account switch or changed signed message stops submission', async () => {
  let sent = 0;
  for (const signTransaction of [
    () => { throw Error('interrupted'); },
    tx => tx,
    tx => { tx.recentBlockhash = reference; return sign(tx); },
    tx => { sign(tx); tx.signature[0] ^= 1; return tx; },
    function (tx) { this.publicKey = merchant; return sign(tx); },
  ]) {
    const options = request({ signTransaction, signAndSendTransaction: () => { sent++; } }, { submit: () => { sent++; } });
    await assert.rejects(approveWalletTransaction(options), { uncertain: false });
  }
  assert.equal(sent, 0);
});

test('send-only wallets retain preflight on mainnet and are called synchronously exactly once', async () => {
  let calls = 0;
  const provider = registerWallet({
    versions: [0], signTransaction: () => assert.fail('legacy signing unsupported'),
    signAndSendTransaction(input) {
      calls++;
      assert.deepEqual(input.options, { skipPreflight: false, preflightCommitment: 'confirmed' });
      assert.equal(input.chain, 'solana:mainnet');
      assert.equal(input.account.address, wallet);
      return [{ signature: new Uint8Array(64).fill(8) }];
    },
  });
  const pending = approveWalletTransaction(request({}, { provider }));
  assert.equal(calls, 1);
  assert.deepEqual(await pending, { signature: otherSignature });
  assert.equal(calls, 1);
});

test('wallet cancellation and ambiguous broadcasts have distinct outcomes', async () => {
  const cancel = () => { throw Object.assign(Error(), { code: '4001' }); };
  for (const provider of [{ signTransaction: cancel }, { signAndSendTransaction: cancel }]) {
    await assert.rejects(approveWalletTransaction(request(provider)), { code: 4001, uncertain: false });
  }
  for (const send of [() => undefined, () => ({ signature: '1'.repeat(64) }), () => { throw Error('timeout'); }]) {
    await assert.rejects(approveWalletTransaction(request({ signAndSendTransaction: send })), { uncertain: true });
  }
});

test('only an explicit server refusal releases a signed attempt, ambiguous responses retain its real signature', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Quote expired.', notSubmitted: true }, { status: 409 }));
  const submit = signed => submitWalletTransaction(signed, intent);
  await assert.rejects(approveWalletTransaction(request({ signTransaction: sign }, { submit })), { uncertain: false, message: 'Quote expired.' });
  for (const failed of [() => { throw Error('timeout'); }, () => Response.json({ signature: otherSignature }),
    () => Response.json({ notSubmitted: true }, { status: 503 }), () => Response.json({}, { status: 409 })]) {
    fetch.mock.mockImplementation(failed);
    let saved;
    await assert.rejects(approveWalletTransaction(request({ signTransaction: sign }, { submit, onSubmitting: sig => { saved = sig; } })),
      error => error.uncertain === true && !!saved && error.signature === saved);
  }
});
