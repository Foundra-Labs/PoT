import assert from 'node:assert/strict';
import test from 'node:test';
import abr from '../lib/proof/fixtures/abr-buyer-sample.json' with { type: 'json' };
import { ABR_MINT } from '../lib/proof/guest-cases.mjs';
import { exampleReading } from '../lib/proof/example-reading.mjs';

test('the example card uses the saved ABR reading and hides anything else', () => {
  const reading = exampleReading({ report: { chain: abr } });
  assert.equal(reading.symbol, 'ABR');
  assert.equal(reading.mint, ABR_MINT);
  assert.equal(reading.buys, abr.buys);
  assert.equal(reading.slotStart, abr.slots[0]);
  assert.equal(reading.slotEnd, abr.slots.at(-1));
  assert.equal(reading.href, '/mint-investigation?report=abr');
  assert.equal(reading.sol, abr.spend.amounts[0].total);
  assert.equal(reading.saved, '2026-11-30 21:12 UTC');
  assert.equal(reading.mint, ABR_MINT);
  assert.equal(exampleReading({ report: { chain: { ...abr, symbol: 'ORBIT' } } }), null);
  assert.equal(exampleReading({ report: { chain: { symbol: 'ABR', mint: ABR_MINT } } }), null);
  assert.equal(exampleReading({ report: { chain: { ...abr, observedAt: 'not-a-date' } } }), null);
  assert.equal(exampleReading({ report: { chain: { ...abr, observedAt: '' } } }), null);
});
