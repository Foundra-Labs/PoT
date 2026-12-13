import test from 'node:test';
import assert from 'node:assert/strict';
import archived from './fixtures/historical-reference/receipts.json' with { type: 'json' };
import { readBrowserWallet, checkBrowserTransfer } from '../lib/proof/browser-wallet.ts';

const sender = archived.transfer.tx.transaction.message.accountKeys.find(key => key.signer).pubkey;
const endpoint = 'https://solana-rpc.publicnode.com';
const row = ({ signature, tx }) => ({ signature, slot: tx.slot, blockTime: tx.blockTime, err: null });
function mockRpc(t, handler) {
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, endpoint);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    const { method, params } = JSON.parse(options.body);
    assert.ok(['getSignaturesForAddress', 'getTransaction'].includes(method));
    const response = handler(method, params);
    return response instanceof Response ? response : Response.json({ jsonrpc: '2.0', id: method, result: response });
  });
}

test('direct wallet path decodes archived mainnet transactions, checks the selected send and keeps notes and credentials off the wire', async t => {
  const txs = Object.values(archived);
  const requests = mockRpc(t, (method, params) => {
    if (method === 'getTransaction') return txs.find(row => row.signature === params[0]).tx;
    assert.equal(params[1].limit, 40);
    if (params[0] === sender) return [row(archived.transfer)];
    assert.equal(params[1].until, archived.transfer.signature);
    return [row(archived.laterSale), row(archived.sale)];
  });
  const report = await readBrowserWallet(sender);
  assert.equal(report.browserWallet, true);
  assert.equal(report.ticket, undefined);
  assert.equal(report.coverage.decoded, 1);
  assert.match(report.coverage.window, /PublicNode/);
  const transfer = report.exitTransfers[0];
  const id = report.exitTrail.routes[0].id;
  const tagged = { ...report, note: 'private analyst note', ticket: 'never forward' };
  const updated = await checkBrowserTransfer(tagged, id, transfer.signature);
  assert.deepEqual(updated.exitTrail.routes[0].checks[transfer.signature].saleSignatures, [archived.sale.signature, archived.laterSale.signature]);
  assert.match(updated.exitTrail.routes[0].checks[transfer.signature].coverageNote, /PublicNode/);
  assert.equal(updated.exitTrail.manualChecks, 1);
  assert.equal(report.exitTrail.manualChecks, 0);
  assert.equal(report.exitTrail.routes[0].checks, undefined);
  assert.equal(requests.mock.callCount(), 5);
  for (const call of requests.mock.calls) assert.doesNotMatch(call.arguments[1].body, /private analyst note|never forward/);
  assert.strictEqual(await checkBrowserTransfer(updated, id, transfer.signature), updated);
  await assert.rejects(checkBrowserTransfer(updated, id, 'unobserved'), /Choose a transfer/);
  assert.equal(requests.mock.callCount(), 5);
});

test('an empty finalized page is a scoped empty sample; an endpoint failure stays a failure', async t => {
  const empty = mockRpc(t, () => []);
  const report = await readBrowserWallet(sender);
  assert.equal(report.coverage.signatures, 0);
  assert.equal(report.coverage.complete, false);
  assert.deepEqual(report.exitTransfers, []);
  empty.mock.restore();
  mockRpc(t, () => new Response('', {status: 429}));
  await assert.rejects(readBrowserWallet(sender), /rate-limited/);
});

test('missing receipts never yield a successful zero-activity case; invalid wallet input does not trigger a request', async t => {
  const calls = mockRpc(t, method => method === 'getSignaturesForAddress' ? [row(archived.transfer)] : null);
  await assert.rejects(readBrowserWallet('arbitrary analyst note'));
  assert.equal(calls.mock.callCount(), 0);
  await assert.rejects(readBrowserWallet(sender), /receipt was unavailable/);
});
