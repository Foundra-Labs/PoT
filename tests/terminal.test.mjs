import test from 'node:test';
import assert from 'node:assert/strict';
import { encode58, PUMP_PROGRAM } from '../lib/proof/core.mjs';
import { readActivity, positionsFor, cohortsFor, sharedFunding, paymentsAfterSale, walletCaseSignatures, tradeFlowFor } from '../lib/proof/terminal.mjs';
const wallet = 'trader', mint = 'mint';
const balance = amount => ({ owner: wallet, mint, uiTokenAmount: { amount: String(amount), decimals: 0 } });
function transaction({ instruction, before = 0, after = 100, native = -1e9, err = null, signer = true }) {
  return { slot: 10, blockTime: 1735689600, transaction: { message: { accountKeys: [{ pubkey: wallet, signer }], instructions: instruction ? [instruction] : [] } }, meta: { err, preBalances: [5e9], postBalances: [5e9 + native - 5000], fee: 5000, preTokenBalances: [balance(before)], postTokenBalances: [balance(after)] } };
}
const pumpBuy = { programId: PUMP_PROGRAM, accounts: ['global','fee',mint,'curve','vault','ata',wallet], data: encode58(Uint8Array.from([102,6,61,18,1,218,235,234])) };
test('decoded Pump entry retains the signature and fee-adjusted SOL movement', () => {
  const tx = transaction({ instruction: pumpBuy });
  const { events, signedByWallet } = readActivity([{ signature: 'buy', tx }, { signature: 'buy', tx }], { wallet });
  assert.equal(events[0].side, 'buy');
  assert.equal(events[0].status, 'observed');
  assert.deepEqual(events[0].quote, { asset: 'SOL', amount: 1, direction: 'spent' });
  assert.equal(events[0].signature, 'buy');
  assert.equal(signedByWallet, 1);
});
test('failed, read-only and unrelated balance increases do not produce trades', () => {
  const { events } = readActivity([
    { signature: 'failed', tx: transaction({ instruction: pumpBuy, err: {} }) },
    { signature: 'reference', tx: transaction({ before: 100, after: 100, signer: false, native: 0 }) },
    { signature: 'received', tx: transaction({ native: 0 }) },
  ], { wallet });
  assert.deepEqual(events.map(row => [row.side, row.signature]), [['receive','received']]);
});
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const quoteBalance = amount => ({ owner: wallet, mint: usdc, uiTokenAmount: { amount: String(amount), decimals: 6 }, accountIndex: 1 });
const discriminator = hex => encode58(Buffer.from(hex, 'hex'));

test('PumpSwap instruction identifies its quote mint even when SOL also changes', () => {
  const instruction = {
    programId: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
    accounts: ['pool', wallet, 'global', mint, usdc], data: discriminator('c2ab1c46684d5b2f'),
  };
  const tx = transaction({ instruction, native: -2000000 });
  tx.meta.preTokenBalances.push(quoteBalance(10000000));
  tx.meta.postTokenBalances.push(quoteBalance(7000000));
  const { events } = readActivity([{ signature: 'swap', tx }], { wallet });
  assert.equal(events[0].side, 'buy');
  assert.equal(events[0].venue, 'PumpSwap');
  assert.equal(events[0].status, 'observed');
  assert.deepEqual(events[0].quote, { asset: 'USDC', amount: 3, direction: 'spent' });
});

test('a Jupiter route needs this signer as transfer authority and the changed token account as a leg', () => {
  const instruction = {
    programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
    accounts: [wallet, 'source', 'destination', usdc, mint], data: discriminator('bb64facc31c4af14'),
  };
  const tx = transaction({ instruction, native: 0 });
  tx.transaction.message.accountKeys.push({ pubkey: 'source' }, { pubkey: 'destination' });
  tx.meta.preTokenBalances = [{ ...balance(0), accountIndex: 2 }, quoteBalance(10000000)];
  tx.meta.postTokenBalances = [{ ...balance(100), accountIndex: 2 }, quoteBalance(8000000)];
  const activity = () => readActivity([{ signature: 'route', tx }], { wallet }).events[0];
  assert.equal(activity().side, 'buy');
  assert.equal(activity().status, 'inferred');
  assert.deepEqual(activity().quote, { asset: 'USDC', amount: 2, direction: 'spent' });
  instruction.accounts[0] = 'another-signer';
  assert.equal(activity().side, 'receive');
  instruction.accounts[0] = wallet;
  instruction.accounts[2] = 'unrelated-token-account';
  assert.equal(activity().side, 'receive');
});

test('PumpSwap multi-hop routes use the wallet settlement and cancel intermediate quote legs', () => {
  const wrappedSol = 'So11111111111111111111111111111111111111112';
  const tx = transaction({ instruction: { programId: 'router' }, native: -1500000000 });
  const message = tx.transaction.message;
  message.accountKeys.push(...['wrapped', 'dollars', 'middle', 'destination'].map(pubkey => ({ pubkey, signer: false })));
  message.instructions.push({ program: 'spl-token', parsed: {
    type: 'initializeAccount3', info: { owner: wallet, account: 'wrapped', mint: wrappedSol },
  } });
  const otherBalances = [
    { ...quoteBalance(20000000), accountIndex: 2 },
    { ...balance(0), mint: 'intermediate', accountIndex: 3 },
  ];
  tx.meta.preTokenBalances = [...otherBalances, { ...balance(10), accountIndex: 4 }];
  tx.meta.postTokenBalances = [...otherBalances, { ...balance(110), accountIndex: 4 }];
  const transfer = (mint, source, destination, amount, decimals) => ({
    program: 'spl-token', parsed: { type: 'transferChecked', info: { mint, source, destination, tokenAmount: { amount, decimals } } },
  });
  tx.meta.innerInstructions = [{ index: 0, instructions: [
    transfer(wrappedSol, 'wrapped', 'pool-sol', '1000000000', 9),
    transfer(usdc, 'pool-usdc', 'dollars', '3000000', 6),
    transfer(usdc, 'dollars', 'pool-usdc2', '3000000', 6),
    { programId: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', data: discriminator('2b644913e9f66f94'), accounts: [wallet, 'middle', 'destination'] },
  ] }];
  const { events } = readActivity([{ signature: 'multi-hop', tx }], { wallet });
  assert.equal(events.length, 1);
  assert.equal(events[0].side, 'buy');
  assert.equal(events[0].venue, 'PumpSwap');
  assert.equal(events[0].amount, 100);
  assert.deepEqual(events[0].quote, { asset: 'SOL', amount: 1, direction: 'spent' });
});

test('trade flow excludes transfers and keeps quotes and history samples separate', () => {
  const events = [
    { wallet, mint, window: 'early', side: 'buy', amount: 150, quote: { asset: 'SOL', amount: 2, direction: 'spent' } },
    { wallet, mint, window: 'recent', side: 'sell', amount: 70, quote: { asset: 'USDC', amount: 12, direction: 'received' } },
    { wallet, mint, window: 'recent', side: 'receive', amount: 1000 },
    { wallet, mint, window: 'recent', side: 'sell', amount: 10, quote: null },
  ];
  const positions = positionsFor(events);
  const all = tradeFlowFor(positions);
  assert.equal(all.tradeCount, 3);
  assert.equal(all.rows[0].netTokens, 70);
  assert.deepEqual(all.totals.SOL, { out: 2, in: 0, buys: 1, sells: 0 });
  assert.deepEqual(all.totals.USDC, { out: 0, in: 12, buys: 0, sells: 1 });
  const recent = tradeFlowFor(positions, 'recent');
  assert.equal(recent.rows[0].netTokens, -80);
  assert.equal(recent.totals.SOL.out, 0);
});
test('same-slot cohort and tip evidence preserve candidate status', () => {
  const events = ['a','b','c'].map(wallet => ({ wallet, mint, slot: 12, side: 'buy', signature: wallet }));
  const group = cohortsFor(events, [{ signature: 'a' }])[0];
  assert.deepEqual(group.wallets, ['a','b','c']);
  assert.equal(group.tips.length, 1);
  assert.equal(group.status, 'candidate');
});
test('missing current position is unknown while a separately read zero is an exit lead', () => {
  const sale = { wallet, mint, side: 'sell', amount: 25, slot: 12 };
  assert.equal(positionsFor([sale])[0].holding, null);
  assert.equal(positionsFor([sale], { [wallet + ':' + mint]: { amount: 0, at: 'now' } })[0].behavior, 'Sold · zero now');
});
test('funding and follow-on payment rules require correct temporal order', () => {
  const start = '2025-01-01T00:00:00Z', later = '2025-01-01T00:01:00Z';
  const entry = { slot: 10, time: later, signature: 'buy' };
  const funding = ['a','b'].map(wallet => ({ wallet, entry, transfers: [{ asset: 'SOL', source: 'funder', destination: wallet, slot: 9, time: start }, { asset: 'SOL', source: 'noise', destination: wallet, slot: 11, time: later }] }));
  assert.deepEqual(sharedFunding(funding).map(row => row.source), ['funder']);
  const sale = { wallet, slot: 9, time: start, quote: { asset: 'SOL' } };
  const out = [{ source: wallet, asset: 'SOL', slot: 11, time: later }, { source: wallet, asset: 'SOL', slot: 8, time: start }];
  assert.deepEqual(paymentsAfterSale(out, sale), [out[0]]);
});

test('indexed transfer receipts still drive analysis when the raw scan signature array is empty', () => {
  assert.deepEqual(walletCaseSignatures({ sampledSignatures: [], transfers: [
    { signature: 'sol-transfer', asset: 'SOL', slot: 12 },
    { signature: 'trade-receipt', asset: mint, slot: 11 },
    { signature: 'trade-receipt', asset: 'SOL', slot: 11 },
  ] }), ['trade-receipt', 'sol-transfer']);
});
