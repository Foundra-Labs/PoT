import test from 'node:test';
import assert from 'node:assert/strict';
import records from './fixtures/historical-reference/receipts.json' with { type: 'json' };
import { sampleExitFlags, exitFlagSummary } from '../lib/proof/exit-flags.mjs';

const now = (records.laterSale.tx.blockTime + 30) * 1000;
const row = ({signature, tx}) => ({ signature, blockTime: tx.blockTime, err: null });
const bySignature = new Map(Object.values(records).map(record => [record.signature, record.tx]));
function archiveRpc(method, [address, options]) {
  if (method === 'getTransaction') return bySignature.get(address);
  if (options.before) return [row(records.transfer)];
  return [row(records.laterSale), row(records.sale)];
}
test('DOLLY receipt replay flags both subsequent sells, deduplicates repeat polls and ages out', async () => {
  const sample = await sampleExitFlags(archiveRpc, () => now);
  assert.equal(sample.status, 'sampled');
  const summary = exitFlagSummary([sample, sample], now);
  assert.equal(summary.sales, 2);
  assert.equal(summary.checked, 2);
  assert.equal(summary.fast, 2);
  assert.equal(summary.emptied, 1);
  assert.equal(summary.recipients, 1);
  assert.equal(summary.receipts, 2);
  assert.deepEqual(summary.flags.map(row => row.sale.delay), [5, 0]);
  assert.equal(summary.flags[0].transfer.priorDestinationBalance, 21965214.19364);
  assert.equal(exitFlagSummary([sample], now + 3600000).sales, 0);
});
test('unavailable history and unavailable feeds remain distinct from checked histories with no matches', async () => {
  const offline = await sampleExitFlags(() => { throw Error(); }, () => now);
  assert.equal(offline.status, 'unavailable');
  assert.equal(exitFlagSummary([offline], now).latestDataAt, null);
  const partial = await sampleExitFlags((method, args) => {
    if (args[1]?.before) throw Error(); return archiveRpc(method, args);
  }, () => now);
  assert.equal(partial.status, 'partial'); assert.equal(partial.checked.length, 0);
  const empty = await sampleExitFlags((method,args) => args[1]?.before ? [] : archiveRpc(method,args), () => now);
  assert.equal(empty.status, 'sampled'); assert.equal(empty.checked.length, 2); assert.equal(empty.flags.length, 0);
  assert.equal((await sampleExitFlags(archiveRpc, () => now + 7200000)).status, 'unavailable');
});
