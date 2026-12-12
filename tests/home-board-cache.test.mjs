import assert from 'node:assert/strict';
import test from 'node:test';
import {freshThrough, listedMover, publicBoards} from '../lib/proof/home-board-cache.ts';
import {tokenOverviewHref} from '../lib/proof/token-overview.mjs';

test('market and buyer observations expire before directory labels and published reports', () => {
  const observed = 10_000;
  assert.equal(freshThrough('movers', observed), (observed + 60) * 1000);
  assert.equal(freshThrough('buying', observed), (observed + 60) * 1000);
  assert.equal(freshThrough('kols', observed), (observed + 6 * 3600) * 1000);
  assert.equal(freshThrough('deep', observed), Infinity);
});

test('the cached mover preview matches the exact pool and board window and retains its observation time', t => {
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const pool = 'VzNMmKZrezVpLowHZE36GwCFDvRqC6E8X3WvktzWUAd';
  const other = '9GVvoN2FnYNRvEqTmnfY4dXKc8nuJHFhEyrakGgXYQLf';
  const target = {network: 'solana', mint, pool};
  const entry = {address: mint, name: 'Same token', symbol: 'SAME', change: 12, href: tokenOverviewHref(target, undefined, 'm5')};
  publicBoards.set('movers&window=m5', {rows: [entry], asOf: 1234, source: 'test'});
  t.after(() => publicBoards.delete('movers&window=m5'));
  assert.deepEqual(listedMover(target, 'm5'), {name: 'Same token', symbol: 'SAME', change: 12, asOf: 1234});
  assert.equal(listedMover(target, 'h24'), undefined);
  assert.equal(listedMover({...target, pool: other}, 'm5'), undefined);
  assert.equal(listedMover({...target, mint: other}, 'm5'), undefined);
});
