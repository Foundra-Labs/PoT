import assert from 'node:assert/strict';
import test from 'node:test';
import { buyerEvidenceByMint, buyerSpend, matchingTrade } from '../lib/proof/buyer-evidence.mjs';
import { searchPosts } from '../lib/proof/x-search.ts';
import { encode58 } from '../lib/proof/core.mjs';

test('buyer spend tracks wallet totals by denomination and preserves unknown coverage', () => {
  const mint = 'A';
  const buy = (wallet, signature, asset, amount) => ({
    wallet, signature, mint, side:'buy', slot:1, index:0,
    quote:asset ? {asset, amount, direction:'spent'} : null,
  });
  const first = buy('X', 'one', 'SOL', 0.0001);
  const trades = [first, first, buy('X', 'two', 'SOL', 0.0002), buy('Y', 'three', 'SOL', 0.0038),
    buy('X', 'four', 'USDC', 12), buy('Z', 'five'), {...buy('Q', 'six', 'SOL', 12), side:'sell'}];
  const spend = buyerSpend(buyerEvidenceByMint(trades,[mint]).get(mint));
  assert.equal(spend.unknown, 1);
  assert.equal(spend.amounts.length, 2);
  const [sol, usdc] = spend.amounts;
  assert.equal(sol.asset, 'SOL');
  assert.equal(sol.buys, 3);
  assert.equal(sol.buyers, 2);
  assert.ok(Math.abs(sol.total - 0.0041) < 1e-10);
  assert.ok(Math.abs(sol.median - 0.00205) < 1e-10);
  assert.ok(Math.abs(sol.biggestShare - 0.0038 / 0.0041) < 1e-10);
  assert.deepEqual(usdc, {asset:'USDC', total:12, median:12, biggestShare:1, buyers:1, buys:1});
});

test('transaction corroboration requires the full exact mint, direction, wallet and signature', () => {
  const address = code => encode58(new Uint8Array(32).fill(code));
  const mint = address(2), wallet = address(3), signature = encode58(new Uint8Array(64).fill(9));
  const created_at = '2026-11-30T20:00:00Z';
  const row = {id:'1900000000000000001', text:mint+' sold by '+wallet+' $ABR',
    created_at, entities:{urls:[{expanded_url:'https://solscan.io/tx/'+signature}]}};
  const [post, collision] = searchPosts({data:[row, {...row, id:'1900000000000000002', text:row.text.replace(mint,address(4))}]},
    mint, '$ABR', created_at);
  assert.deepEqual(post.tradeClaim, {signature, wallet, side:'sell'});
  assert.equal(collision.tradeClaim, null);
  const event = {signature, wallet, mint, side:'sell', status:'observed'};
  assert.equal(matchingTrade([event], mint, post.tradeClaim), event);
  for (const change of [{mint:address(4)}, {wallet:address(4)}, {signature:'other'}, {side:'buy'}, {status:'inferred'}]) {
    assert.equal(matchingTrade([{...event,...change}], mint, post.tradeClaim), undefined);
  }
});
