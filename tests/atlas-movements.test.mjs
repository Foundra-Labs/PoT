import test from 'node:test';
import assert from 'node:assert/strict';
import {movementGroups, movementPage} from '../lib/proof/atlas-history.mjs';

test('overlapping scans preserve identical transfer instructions once per occurrence and separate trade settlements', () => {
  const leg = {signature: 's', source: 'a', destination: 'b', asset: 'mint', amount: 9, slot: 7};
  const sell = {...leg, wallet: 'a', mint: 'mint', side: 'sell'};
  const groups = movementGroups('a', [{transfers: [leg, leg], events:[sell]}, {transfers: [{...leg, id: 'indexed1'}, {...leg, id:'indexed2'}, {...leg, source:'c',destination:'d'}], events: [sell]}]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].rows.map(r => r.side), ['sell']);
  assert.deepEqual(groups[0].settlement.map(r => r.peer), ['b','b']);
  assert.equal(movementGroups('b', [{transfers:[leg], events:[sell]}])[0].rows[0].side, 'receive');
});
test('paged index forwards its cursor and includes token account changes', async () => {
  const read = async (method,[wallet, options]) => {
    assert.equal(method,'getTransactionsForAddress');
    assert.equal(wallet,'a');
    assert.equal(options.paginationToken,'previous');
    assert.equal(options.filters.tokenAccounts,'balanceChanged');
    return {data:[],paginationToken:'next'};
  };
  assert.equal((await movementPage(read, 'a','indexed','previous')).next, 'next');
  await assert.rejects(movementPage(async () => ({data:[],paginationToken:'previous'}),'a','indexed','previous'));
});
test('fallback advances over failed signatures and never switches history sources mid-page', async () => {
  const read = async (method, [,opts]) => {
    if (method === 'getTransactionsForAddress') throw Error('unavailable');
    assert.equal(method,'getSignaturesForAddress');
    return opts.before ? [] : Array.from({length:8}, (_,i) => ({signature:'s'+i,err:'failed'}));
  };
  const first = await movementPage(read,'a',null,null);
  assert.equal(first.mode,'address'); assert.equal(first.next,'s7'); assert.equal(first.checked,8);
  assert.equal((await movementPage(read,'a',first.mode,first.next)).next,null);
  await assert.rejects(movementPage(read,'a','indexed','prev'));
});
test('an unreadable transaction fails the whole page so retry does not skip it', async () => {
  await assert.rejects(movementPage(async method => method === 'getSignaturesForAddress' ? [{signature:'s',err:null}] : null,'a','address','older'));
});

import {tokenMovements} from '../lib/proof/atlas-history.mjs';
import {dexCandidates,rankCashtags,jupiterCandidates} from '../lib/proof/cashtag.mjs';
test('cashtag ranking prefers wallet activity, then explicit verification, and returns each exact Solana mint once',()=>{
  const a='DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',b='BonkUg9t46HnxF4erZzmnB4Ae6oEcDS4V66zqUoUhwWY';
  const pair={chainId:'solana',baseToken:{address:b,symbol:'Bonk'},liquidity:{usd:100},volume:{h24:50}};
  const market=[...jupiterCandidates([{id:a,symbol:'BONK',isVerified:true}]),...dexCandidates({pairs:[pair,pair,{...pair,chainId:'base'}]})];
  assert.deepEqual(rankCashtags('$bonk',[],market).map(t=>t.mint),[a,b]);
  assert.equal(rankCashtags('$bonk',[{mint:b}],market)[0].mint,b);
  assert.equal(rankCashtags('$bonkers',[],market).length,0);
  const pinned=rankCashtags('$bonk',[],market,b);
  assert.equal(pinned[0].mint,b);
  assert.equal(pinned[0].origin,true);
  assert.equal(pinned[1].origin,false);
});
test('per-token totals count each receipt once and keep units separate',()=>{
  const result=tokenMovements([{slot:1,rows:[{asset:'A',side:'buy',amount:10},{asset:'A',side:'send',amount:3},{asset:'B',side:'sell',amount:2}]}]);
  assert.deepEqual(result.map(r=>[r.mint,r.receipts,r.buy,r.sell,r.send]),[['A',1,10,0,3],['B',1,0,2,0]]);
});
