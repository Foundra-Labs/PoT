import assert from 'node:assert/strict';
import test from 'node:test';
import { traderStyles } from '../lib/proof/trader-styles.mjs';
const now = 1794974400000, day = 86400000;
const wallet = '3qywYFmCbouvC2EDKbe7FSDxgjYFPcJ1V2nYtSvKAmCV';
const token = index => 'A'.repeat(31) + 'BCDE'[index];
const event = (index, side, at, extra = {}) => ({ wallet, mint: token(index), signature: side + index, side, status: 'observed', time: new Date(at).toISOString(), amount: 100, before: 0, slot: 1, ...extra });
const report = events => ({ kind: 'wallet', address: wallet, generatedAt: new Date(now).toISOString(), events, positions: [], identities: { [wallet]: { address: wallet, name: 'Test listed trader', source: 'Test source', sourceUrl: 'https://example.test/trader' } } });

test('rankings deduplicate repeated snapshots and quantify rapid exits without treating flow as profit', () => {
  const events = Array.from({ length: 3 }, (_, index) => [
    event(index, 'buy', now - day, { quote: { asset: 'SOL', amount: 1, direction: 'spent' } }),
    event(index, 'sell', now - day + 10 * 60000, { quote: { asset: 'SOL', amount: 2, direction: 'received' } }),
  ]).flat();
  const result = traderStyles([report(events), report(events)], now)[0];
  assert.equal(result.trades, 6); assert.equal(result.scores.fast, 100); assert.equal(result.scores.selling, 100);
  assert.equal(result.medianExitMinutes, 10); assert.equal(result.primary, 'Fast exits');
  assert.deepEqual(result.quotes.SOL, { spent: 3, received: 6 });
  assert.equal(result.confidence, 'Limited sample');
});
test('longer holds require a fresh balance, entry from zero, and no intervening transfers', () => {
  const events = Array.from({ length: 3 }, (_, index) => [event(index, 'buy', now - 8 * day), event(index, 'buy', now - 7 * day, { signature: 'add' + index, before: 100 })]).flat();
  const input = report(events);
  input.positions = Array.from({ length: 3 }, (_, index) => ({ wallet, mint: token(index), holding: 150, balanceAt: new Date(now - 1000).toISOString() }));
  assert.equal(traderStyles([input], now)[0].scores.holding, 100);
  const stale = { ...input, positions: input.positions.map(row => ({ ...row, balanceAt: new Date(now - 2 * day).toISOString() })) };
  assert.equal(traderStyles([stale], now)[0].scores.holding, null);
  input.events.push(event(0, 'send', now - 10000));
  assert.equal(traderStyles([input], now)[0].scores.holding, null);
});
test('inferred trades, transfers, tiny samples, and unverified names cannot establish a trading style', () => {
  const input = report([event(0, 'buy', now - day), event(0, 'send', now - 1000), event(0, 'sell', now - 500, { status: 'inferred' })]);
  input.identities[wallet].address = token(2);
  const result = traderStyles([input], now)[0];
  assert.equal(result.trades, 1); assert.equal(result.scores.fast, null); assert.equal(result.primary, 'Insufficient sample');
  assert.equal(result.identity, null); assert.equal(result.receipts.length, 0);
});
test('a same-named platform profile cannot become a named KOL ranking', () => {
  const input = report([event(0, 'buy', now - day)]);
  input.identities[wallet].requiresConfirmation = true;
  assert.equal(traderStyles([input], now)[0].identity, null);
});
