import test from 'node:test';
import assert from 'node:assert/strict';
import { referenceCase } from './fixtures/historical-reference/case.mjs';
import { exitTrailView } from '../lib/proof/exit-trails.mjs';

test('the archived same-second Pump.fun sale follows the transfer by two finalized slots', () => {
  const report = referenceCase();
  const [route] = exitTrailView(report.exitTransfers, report.exitTrail, {});
  const [send] = route.transfers, [sale] = route.sales;
  assert.equal(send.slot, 474363439);
  assert.equal(sale.slot, send.slot + 2);
  assert.equal(sale.time, send.time);
  assert.equal(send.amount, 19428542.065294);
  assert.equal(send.priorDestinationBalance, 21965214.19364);
  assert.equal(sale.status, 'observed');
  assert.equal(sale.wallet, send.recipient);
  assert.equal(sale.mint, send.mint);
  assert.equal(sale.amount, 20696878.129467);
  assert.ok(sale.amount > send.amount);
  assert.equal(route.sales.length, 2);
  const later = route.sales[1];
  assert.equal(later.slot, 474363464);
  assert.equal(later.delay, 5);
  assert.equal(later.after, 0);
  assert.equal(later.status, 'observed');
  assert.deepEqual(report.signatures, [send.signature, sale.signature, later.signature]);
});
