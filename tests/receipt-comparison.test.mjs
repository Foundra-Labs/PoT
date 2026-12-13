import assert from 'node:assert/strict';
import test from 'node:test';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { readReceiptComparison, snapshotFromReceipt } from '../lib/proof/receipt-comparison.mjs';
import { buildVerdictReceipt, verdictSnapshotId } from '../lib/proof/verdict-receipt.mjs';

const mint = '7YXCAWkvEM3EshPxRxynfv9Tie5TSED9DWhr5Exqv88z';
const otherMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const href = 'https://solscan.io/account/' + mint;
const earlier = '2026-12-05T15:01:00.000Z';
const later = '2026-12-05T16:23:45.000Z';

function fixture() {
  const rows = new Map();
  const reads = [];
  const store = {
    async getState(key) {
      reads.push(key);
      assert.match(key, /^alpha-public-verdict:v1:[a-f0-9]{64}$/);
      return rows.get(key);
    },
  };
  async function record(observedAt, checks, address = mint) {
    const model = { mint: address, unavailable: false, observedAt, checks };
    const id = await verdictSnapshotId(model);
    rows.set('alpha-public-verdict:v1:' + id, { schema: 'proof-of-touch-verdict-receipt/1', model });
    return id;
  }
  return { rows, reads, store, record };
}

test('dated comparisons verify both digests for one mint and keep proof links in chronological order', async () => {
  const { store, record, reads, rows } = fixture();
  const concern = { id: 'mint', title: 'Mint authority is active', label: 'Concern', href, source: 'Solana mint account', asOf: 'finalized slot 1' };
  const clean = { ...concern, title: 'Mint authority: revoked', label: 'Clean', asOf: 'finalized slot 2' };
  const a = await record(earlier, [concern]);
  const b = await record(later, [clean]);
  const compared = await readReceiptComparison(store, mint, b, a);
  assert.deepEqual(compared.receipts.map(entry => [entry.id, entry.model.observedAt]), [[a, earlier], [b, later]]);
  assert.deepEqual(compared.changes, [{ id: 'mint', name: 'Mint authority', kind: 'Finding changed', before: concern, after: clean }]);
  assert.equal(reads.length, 2);
  const other = await record(later, [clean], otherMint);
  assert.equal(await readReceiptComparison(store, mint, a, other), null);
  rows.get('alpha-public-verdict:v1:' + b).model.checks[0].title = 'Changed after saving';
  assert.equal(await readReceiptComparison(store, mint, a, b), null);
  assert.equal(await readReceiptComparison(store, mint, a, 'c'.repeat(64)), null);
  assert.equal(await readReceiptComparison(store, mint, a, a), null);
});

test('unread, unknown and omitted checks remain changes in coverage', async () => {
  const { store, record } = fixture();
  const concern = { title: 'Read at finalized slot', label: 'Concern', href, source: 'Solana', measured: true };
  const a = await record(earlier, ['mint', 'top10', 'freeze', 'creator'].map(id => ({ ...concern, id })));
  const b = await record(later, [
    { ...concern, id: 'mint', label: 'Not read', measured: false },
    { ...concern, id: 'top10', label: 'Unknown', thirdParty: true },
    { ...concern, id: 'creator', asOf: 'finalized slot 3' },
    { ...concern, id: 'lp' },
  ]);
  const { changes } = await readReceiptComparison(store, mint, a, b);
  assert.deepEqual(changes.map(row => [row.id, row.kind]), [
    ['mint', 'Coverage changed'], ['top10', 'Coverage changed'], ['freeze', 'Coverage changed'], ['lp', 'Coverage changed'],
  ]);
  assert.equal(changes[2].after, null);
  assert.equal(changes[3].before, null);
});

test('different observed pools or sources stay separate from a finding change', async () => {
  const { store, record } = fixture();
  const pool = { id: 'lp', title: 'LP: withdrawable', label: 'Concern', href, source: 'getAccountInfo' };
  const holder = { id: 'top10', title: 'Top 10 hold 40%', label: 'Watch', source: 'getTokenLargestAccounts' };
  const a = await record(earlier, [pool, holder]);
  const b = await record(later, [
    { ...pool, title: 'LP: burned', label: 'Clean', href: 'https://solscan.io/account/' + otherMint },
    { ...holder, source: 'Other source', label: 'Clean' },
  ]);
  const { changes } = await readReceiptComparison(store, mint, a, b);
  assert.equal(changes.length, 2);
  assert.equal(changes.every(row => row.kind === 'Evidence scope changed'), true);
});

test('a revoked authority uses the saved citation for the same mint account', async () => {
  const { store, record } = fixture();
  const concern = buildVerdictReceipt({
    mint,
    facts: [{ id: 'mint-authority', title: 'Mint authority is active', alert: true, href, source: 'Solana mint account', slot: 4 }],
  });
  const clean = buildVerdictReceipt({
    mint,
    facts: [{ id: 'no-mint-freeze', title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 5 }],
  });
  const a = await record(earlier, concern.checks);
  const b = await record(later, clean.checks);
  const { changes } = await readReceiptComparison(store, mint, a, b);
  const row = changes.find(change => change.id === 'mint');
  assert.equal(row.kind, 'Finding changed');
  assert.equal(row.after.href, href);
  assert.equal(row.after.asOf, 'finalized slot 5');
  assert.equal(clean.checks.find(check => check.id === 'mint').href, null);
});

test('comparison links select exact saved IDs while the public route rejects duplicate keys or write methods', () => {
  const id = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  const origin = 'https://proofoftouch.com';
  assert.equal(snapshotFromReceipt(mint, id), id);
  assert.equal(snapshotFromReceipt(mint, origin + '/receipt/' + mint + '?snapshot=' + id), id);
  assert.equal(snapshotFromReceipt(mint, '/receipt/' + otherMint + '?snapshot=' + id), null);
  assert.equal(snapshotFromReceipt(mint, '/receipt/' + mint + '?snapshot=' + id + '&snapshot=' + other), null);
  assert.equal(snapshotFromReceipt(mint, '/receipt/' + mint), null);

  const base = origin + '/receipt/' + mint + '/compare';
  const env = { POT_DEMO: '1' };
  const compare = base + '?before=' + id + '&after=' + other;
  assert.equal(publicAlphaRequest(new Request(compare), env) instanceof Response, false);
  assert.equal(publicAlphaRequest(new Request(base + '?before=' + id), env) instanceof Response, false);
  assert.equal(publicAlphaRequest(new Request(compare, { method: 'POST' }), env).status, 404);
  for (const url of [base, base + '?after=' + id, compare + '&after=' + other, compare + '&unused=1']) {
    assert.equal(publicAlphaRequest(new Request(url), env).status, 404);
  }
});
