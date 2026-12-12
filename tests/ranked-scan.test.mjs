import assert from 'node:assert/strict';
import test from 'node:test';
import {marketMovers, marketPreview, mergeRankedBoards, rankedBoards} from '../lib/proof/ranked-scan.mjs';
const now=1720000000;
function tok(i,{network='solana',...p}={}){
  return {network,mint:'token'+i,pool:'pool'+i,createdAt:now-172800,checkedAt:now,liquidity:30000,priceUsd:1,marketCap:9999,
    name:'Test '+i,sourceUrl:'https://example.test',change:{m5:i+1,h1:40-i,h24:i+1},volume:{m5:4000,h1:20000,h24:50000},
    txns:{m5:{buys:12,sells:10},h1:{buys:42,sells:40},h24:{buys:250,sells:230}},...p};
}
test('windows rank independently, cap results at 20 and exclude stale or short-history observations',()=>{
  const base=Array.from({length:32},(_,i)=>tok(i));
  const young=tok(40,{createdAt:now-3600,change:{m5:15,h1:20,h24:1000}});
  const stale=tok(41,{checkedAt:now-121});
  const future=tok(42,{checkedAt:now+15});
  const boards=rankedBoards([...base,young,stale,future],now);
  assert.equal(boards.m5.count,33);assert.equal(boards.h1.count,33);assert.equal(boards.h24.count,32);
  assert.equal(boards.m5.rows.length,20);
  assert.notEqual(boards.m5.rows[0].mint,boards.h1.rows[0].mint);
  for(const board of Object.values(boards))assert.ok(board.rows.every(row=>row.score<=100&&row.score>=0));
  assert.equal(rankedBoards([tok(2,{txns:{m5:{buys:100,sells:0}}})],now).m5.count,0);
});
test('merge deduplicates within a chain, keeps exact cross-chain identity and returns only the top 20',()=>{
  const sol=rankedBoards(Array.from({length:28},(_,i)=>tok(i)),now);
  const bsc=rankedBoards(Array.from({length:22},(_,i)=>tok(i,{network:'bsc'})),now);
  const results=[{chain:'solana',windows:sol},{chain:'bsc',windows:bsc}];
  const joined=mergeRankedBoards(results,'m5');
  assert.equal(joined.length,20);assert.ok(joined.some(row=>row.network==='bsc'));assert.ok(joined.some(row=>row.network==='solana'));
  assert.ok(mergeRankedBoards(results,'h24','bsc').every(row=>row.network==='bsc'));
});
test('a free preview contains at most five movers and omits paid fields',()=>{
  const pre=marketPreview({network:'solana',tokens:Array.from({length:20},(_,i)=>tok(i)),sources:[]},now);
  assert.equal(pre.tokens.length,5);
  assert.equal(pre.tokens[0].mint,'token19');
  assert.equal(pre.tokens[0].change.h1,null);
  assert.equal(pre.tokens[0].volume.h24,null);
  assert.equal(pre.tokens[0].marketCap,null);
  assert.equal(pre.tokens[0].liquidity,null);
  assert.equal(pre.tokens[0].score,undefined);
});

test('public movers rank each selected window and exclude thin, stale or falling pools',()=> {
  const feed={network:'solana',tokens:[tok(1),tok(2),tok(3,{liquidity:1}),tok(4,{checkedAt:now-181}),tok(5,{change:{h1:-2,m5:-1,h24:-3}})]};
  assert.deepEqual(marketMovers(feed,now,20,'h1').map(t=>t.mint),['token1','token2']);
  assert.deepEqual(marketMovers(feed,now,20,'m5').map(t=>t.mint),['token2','token1']);
});

test('decliners rank real falling pools in the chosen window with the same freshness and liquidity floor',()=>{
  const row=(i,n,extras={})=>tok(i,{change:{m5:n,h1:-n,h24:0},...extras});
  const feed={network:'solana',tokens:[row(1,-12),row(2,-2),row(3,8),row(4,0),row(5,-99,{checkedAt:now-121}),row(6,-80,{liquidity:24999})]};
  assert.deepEqual(marketMovers(feed,now,20,'m5','decliners').map(t=>t.mint),['token1','token2']);
  assert.deepEqual(marketMovers(feed,now,20,'h1','decliners').map(t=>t.mint),['token3']);
  assert.deepEqual(marketMovers(feed,now,20,'h24','decliners'),[]);
});
