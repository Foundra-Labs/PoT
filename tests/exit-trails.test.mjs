import test from 'node:test';
import assert from 'node:assert/strict';
import { encode58 } from '../lib/proof/core.mjs';
import { readActivity } from '../lib/proof/terminal.mjs';
import { TOKEN_PROGRAMS } from '../lib/proof/wallet.mjs';
import { directTokenTransfers, exitRoutesFor, exitTrailView, recipientSales, exitSignatureCandidates, withTransferCheck, EXIT_WINDOW } from '../lib/proof/exit-trails.mjs';

const source = 'sender', recipient = 'recipient', mint = 'mint';
const start = 1794000000;
const at = (seconds = 0) => new Date((start + seconds) * 1000).toISOString();
const balance = (owner, accountIndex, amount) => ({ owner, accountIndex, mint, uiTokenAmount: { amount: String(amount), decimals: 0 } });

function transferRecord() {
  const instruction = { programId: TOKEN_PROGRAMS[1], parsed: {
    type: 'transferChecked',
    info: { mint, source: 'source-ata', destination: 'recipient-ata', authority: source, tokenAmount: { amount: '80', decimals: 0 } },
  } };
  return { signature: 'sent', tx: {
    slot: 100, transactionIndex: 6, blockTime: start,
    transaction: { message: {
      accountKeys: [{ pubkey: source, signer: true }, { pubkey: 'source-ata' }, { pubkey: 'recipient-ata' }],
      instructions: [instruction],
    } },
    meta: { err: null, preTokenBalances: [balance(source, 1, 100)], postTokenBalances: [balance(source, 1, 20), balance(recipient, 2, 80)] },
  } };
}

function pumpSwapSale() {
  return { signature: 'sold', tx: {
    slot: 101, transactionIndex: 1, blockTime: start + 12,
    transaction: { message: {
      accountKeys: [{ pubkey: recipient, signer: true }, { pubkey: 'recipient-ata' }],
      instructions: [{
        programId: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
        accounts: ['pool', recipient, 'global', mint, 'So11111111111111111111111111111111111111112'],
        data: encode58(Buffer.from('33e685a4017f83ad', 'hex')),
      }],
    } },
    meta: {
      err: null, fee: 5000, preBalances: [1e9], postBalances: [3e9 - 5000],
      preTokenBalances: [balance(recipient, 1, 110)], postTokenBalances: [balance(recipient, 1, 50)],
    },
  } };
}

test('a signed token send and recipient PumpSwap sell form a trail with distinct quantities and receipts', () => {
  const [transfer] = directTokenTransfers(source, [transferRecord()]);
  assert.deepEqual(transfer, { id: 'sent:0', signature: 'sent', source, recipient, mint, amount: 80, time: at(), slot: 100, index: 6, destination: 'recipient-ata', priorDestinationBalance: null });
  const { events } = readActivity([pumpSwapSale()], { wallet: recipient, mint });
  const [sale] = recipientSales(transfer, events, start + EXIT_WINDOW);
  assert.equal(sale.signature, 'sold');
  assert.equal(sale.amount, 60);
  assert.equal(sale.delay, 12);
  assert.deepEqual(sale.quote, { asset: 'SOL', amount: 2, direction: 'received' });
});

test('unsigned, delegated, failed, unresolved and inner token movements stay out of direct exit trails', () => {
  for (const change of [
    tx => { tx.transaction.message.accountKeys[0].signer = false; },
    tx => { tx.transaction.message.instructions[0].parsed.info.authority = 'delegate'; },
    tx => { tx.meta.err = {}; },
    tx => { tx.meta.postTokenBalances[1].owner = null; },
    tx => { tx.meta.postTokenBalances[1].mint = 'different'; },
    tx => { tx.meta.postTokenBalances[1].owner = source; },
    tx => { tx.meta.innerInstructions = [{ index: 0, instructions: tx.transaction.message.instructions.splice(0) }]; },
  ]) {
    const record = transferRecord();
    change(record.tx);
    assert.deepEqual(directTokenTransfers(source, [record]), []);
  }
});

test('a matching sell must follow the send on chain within the scanned 24-hour window', () => {
  const [transfer] = directTokenTransfers(source, [transferRecord()]);
  const { events: [sale] } = readActivity([pumpSwapSale()], { wallet: recipient, mint });
  const events = [
    sale, sale,
    { ...sale, signature: 'other-wallet', wallet: 'another' },
    { ...sale, signature: 'other-mint', mint: 'another' },
    { ...sale, signature: 'sent' },
    { ...sale, signature: 'earlier', slot: 99, time: at(-1) },
    { ...sale, signature: 'same-slot-unknown', slot: 100, index: null, time: at() },
    { ...sale, signature: 'same-slot-earlier', slot: 100, index: 5, time: at() },
    { ...sale, signature: 'same-slot-later', slot: 100, index: 7, time: at() },
    { ...sale, signature: 'transfer-out', side: 'send' },
    { ...sale, signature: 'ambiguous-route', status: 'inferred', quote: null },
    { ...sale, signature: 'late', time: at(EXIT_WINDOW + 1) },
  ];
  assert.deepEqual(recipientSales(transfer, events, start + EXIT_WINDOW).map(row => row.signature), ['same-slot-later', 'sold']);
  assert.deepEqual(recipientSales(transfer, events, start + 5).map(row => row.signature), ['same-slot-later']);
});

test('duplicate receipts are counted once and filtering cannot attach a sale to a different send', () => {
  const [transfer] = directTokenTransfers(source, [transferRecord()]);
  const { events } = readActivity([pumpSwapSale()], { wallet: recipient, mint });
  const older = { ...transfer, id: 'older:0', signature: 'older', time: at(-30), slot: 99 };
  const [route] = exitRoutesFor([older, transfer, transfer, { ...transfer, id: 'sent:1', amount: 4 }]);
  assert.deepEqual(route.transfers.map(row => [row.signature, row.amount]), [['sent', 84], ['older', 80]]);
  const scan = { routes: [{ ...route, check: { status: 'checked', sales: recipientSales(transfer, events, start + EXIT_WINDOW) } }] };
  assert.equal(exitTrailView([], scan, {})[0].sales.length, 1);
  assert.equal(exitTrailView([], scan, { enabled: ['send'] })[0].hidden, 1);
  assert.equal(exitTrailView([], scan, { ignored: ['sold'] })[0].sales.length, 0);
  assert.equal(exitTrailView([], scan, { ignored: ['sent'] })[0].check, null);
  assert.equal(exitTrailView([], scan, { ignored: ['sent'] })[0].targetable, true);
  assert.equal(exitTrailView([transfer, older], null, {})[0].anchors.older.targetable, true);
  const unchecked = { routes: [{ ...route, check: null }] };
  assert.equal(exitTrailView([], unchecked, {})[0].targetable, true);
  assert.equal(exitTrailView([], unchecked, { ignored: ['sent'] })[0].targetable, true);
  assert.deepEqual(exitTrailView([], scan, { enabled: ['sell'] }), []);
  assert.deepEqual(exitTrailView([], scan, { mint: 'different' }), []);
});

test('a sale between sends is visible only from the earlier send; overlapping windows reference each receipt once', () => {
  const [first] = directTokenTransfers(source, [transferRecord()]);
  const second = { ...first, id: 'second:0', signature: 'second', time: at(1200), slot: 102 };
  const { events: [sale] } = readActivity([pumpSwapSale()], { wallet: recipient, mint });
  const events = [
    { ...sale, time: at(600) },
    { ...sale, signature: 'shared-sale', slot: 103, time: at(1800) },
  ];
  let [route] = exitRoutesFor([first, second]);
  for (const transfer of route.transfers) {
    route = withTransferCheck(route, transfer, { sales: recipientSales(transfer, events, start + EXIT_WINDOW),
      status: 'checked', capped: true, decoded: 40, from: Date.parse(transfer.time) / 1000, through: start + EXIT_WINDOW });
  }
  const scan = { routes: [route] };
  assert.deepEqual(Object.keys(route.saleReceipts).sort(), ['shared-sale', 'sold']);
  const { anchors } = exitTrailView([], scan, {})[0];
  assert.deepEqual(anchors.sent.sales.map(row => [row.signature, row.delay]), [['sold', 600], ['shared-sale', 1800]]);
  assert.deepEqual(anchors.second.sales.map(row => [row.signature, row.delay]), [['shared-sale', 600]]);
  assert.equal(anchors.second.check.from, start + 1200);
  assert.equal(anchors.sent.check.decoded, 40);
  assert.equal(anchors.sent.check.capped, true);
  const filtered = exitTrailView([], scan, { ignored: ['sent', 'shared-sale'] })[0];
  assert.equal(filtered.preferred, 'second');
  assert.deepEqual(filtered.sales, []);
  assert.equal(filtered.hidden, 1);
});

test('preexisting balance is scoped to a token account and unknown input stays unknown', () => {
  const prior = transferRecord();
  prior.tx.meta.preTokenBalances.push(balance(recipient, 2, 30));
  prior.tx.meta.postTokenBalances[1] = balance(recipient, 2, 110);
  const [send] = directTokenTransfers(source, [prior]);
  assert.equal(send.priorDestinationBalance, 30);
  const [aggregated] = exitRoutesFor([send, { ...send, id: 'sent:1', destination: 'second-ata' }]);
  assert.equal(aggregated.transfers[0].priorDestinationBalance, null);
  assert.equal(directTokenTransfers(source, [transferRecord()])[0].priorDestinationBalance, null);
});

test('standard-RPC fallback limits decoding to candidate receipts in on-chain order', () => {
  const [transfer] = directTokenTransfers(source, [transferRecord()]);
  const rows = [
    { signature: 'late', slot: 1000, blockTime: start + EXIT_WINDOW + 1 },
    { signature: 'unknown-time', slot: 105, blockTime: null },
    { signature: 'later', slot: 102, blockTime: start + 20 },
    { signature: 'failed', slot: 101, blockTime: start + 5, err: {} },
    { signature: 'sent', slot: 100, blockTime: start },
    { signature: 'earlier', slot: 99, blockTime: start },
  ];
  assert.deepEqual(exitSignatureCandidates(rows, transfer, start + EXIT_WINDOW), ['later', 'unknown-time']);
});

test('a mint case resolves the signing owner even when another signer pays and includes quote-token sends', () => {
  const record = transferRecord();
  record.tx.transaction.message.accountKeys.push({ pubkey: 'fee-payer', signer: true });
  const stable = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  record.tx.transaction.message.instructions[0].parsed.info.mint = stable;
  for (const row of [...record.tx.meta.preTokenBalances, ...record.tx.meta.postTokenBalances]) row.mint = stable;
  const [movement] = directTokenTransfers(null, [record, record], stable);
  assert.deepEqual(directTokenTransfers(null, [record, record], stable), [movement]);
  assert.equal(movement.source, source);
  assert.equal(movement.recipient, recipient);
  assert.deepEqual(directTokenTransfers(source, [record]), []);
  assert.deepEqual(directTokenTransfers(null, [record], 'other-mint'), []);
  record.tx.transaction.message.accountKeys[0].signer = false;
  assert.deepEqual(directTokenTransfers(null, [record], stable), []);
});
