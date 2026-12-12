import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buyerOverlap } from '../lib/proof/buyer-overlap.ts';

const buy = (mint, wallet, signature, slot = 15, index = 0) => ({ mint, wallet, signature, slot, index, side: 'buy' });

test('overlap counts each signing buyer once per mint and keeps receipts for both buys', () => {
  const trades = [buy('A', 'W', 'late', 20), buy('A', 'W', 'early'), buy('A', 'W', 'early'),
    buy('B', 'W', 'other'), buy('B', 'Y', 'only-other'), buy('A', 'Z', 'only-target'), buy('C', 'W', 'third'),
    {...buy('B', 'Z', 'sale'), side: 'sell'}, {...buy('D', 'W', 'transfer'), side: 'receive'}];
  const report = buyerOverlap('A', trades, { B:'SAME', C:'SAME' }, { B:'Full name' });
  assert.deepEqual(report, buyerOverlap('A', [...trades].reverse(), { B:'SAME', C:'SAME' }, { B:'Full name' }));
  assert.equal(report.targetBuyers, 2);
  assert.equal(report.matchedWallets, 1);
  assert.equal(report.matchedMints, 2);
  assert.deepEqual(report.rows.map(r => r.mint), ['B', 'C']);
  assert.deepEqual(report.rows[0], { mint:'B', name:'Full name', symbol:'SAME', buyers:2, shared:1,
    examples:[{wallet:'W', targetBuy:{signature:'early', slot:15}, otherBuy:{signature:'other', slot:15}}] });
});

test('a receipt keeps the trade time when the sample recorded one', () => {
  const trades = [buy('A', 'W', 'early'), {...buy('B', 'W', 'other'), time:'2026-11-30T18:00:00.000Z'}];
  const [row] = buyerOverlap('A', trades, {}).rows;
  assert.equal(row.examples[0].targetBuy.time, undefined);
  assert.equal(row.examples[0].otherBuy.time, '2026-11-30T18:00:00.000Z');
});

test('sample counts survive display caps and repeated buys across tokens', () => {
  const trades = [];
  for (let w = 0; w < 10; w++) for (let t = 0; t < 12; t++) {
    trades.push(buy('mint-' + t, 'wallet-' + w, 'buy-' + w + '-' + t));
  }
  trades.push(buy('mint-0', 'extra', 'target-extra'), buy('mint-9', 'extra', 'other-extra'));
  const report = buyerOverlap('mint-0', trades, {});
  assert.equal(report.matchedWallets, 11);
  assert.equal(report.matchedMints, 11);
  assert.equal(report.rows.length, 8);
  assert.equal(report.rows[0].mint, 'mint-9');
  assert.equal(report.rows[0].shared, 11);
  assert.equal(report.rows[0].examples.length, 4);
});

test('empty, sell-only and disjoint samples preserve covered zero counts', () => {
  const trades = [buy('A', 'W', 'one'), buy('B', 'Z', 'two'), {...buy('C', 'W', 'sell'), side:'sell'}];
  const none = {targetBuyers:0, matchedWallets:0, matchedMints:0, rows:[]};
  assert.deepEqual(buyerOverlap('A', trades, {}), {...none, targetBuyers:1});
  assert.deepEqual(buyerOverlap('C', trades, {}), none);
  assert.deepEqual(buyerOverlap('A', [], {}), none);
});

test('overlap and timeline panels send trade sentences through the shared claim check', async () => {
  const overlap = await readFile(new URL('../app/mint-investigation/buyer-overlap.tsx', import.meta.url), 'utf8');
  const timelines = await readFile(new URL('../app/mint-investigation/wallet-timelines.tsx', import.meta.url), 'utf8');
  for (const source of [overlap, timelines]) {
    assert.match(source, /assessClaim/);
    assert.match(source, /ClaimLine/);
  }
  assert.doesNotMatch(overlap, /also bought/);
  assert.match(overlap, /cannot establish common ownership or coordination/);
});
