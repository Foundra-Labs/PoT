import test from 'node:test';
import assert from 'node:assert/strict';
import {tokenTrail,tokenTrailText} from '../lib/proof/token-trail.mjs';

const mint='2giWTgs5BvxZdQV7rFnKJgdF26FLAnYPMwQtgzmEpump';
const time='2026-11-28T19:00:00.000Z';
const send={id:'a',signature:'a'.repeat(88),mint,slot:100,index:1,time,source:'sender',recipient:'recipient',amount:5};
const buy={signature:'b'.repeat(88),side:'buy',mint,wallet:'recipient',slot:99,index:0,time,amount:9,status:'observed'};
const sell={...buy,signature:'c'.repeat(88),side:'sell',slot:102,amount:8};
const direct={...send,id:'other',signature:'d'.repeat(88),recipient:'other',slot:101};

test('exact-mint trail dedupes observed buys and prioritizes linked sales with canonical receipt ordering',()=>{
  const trail=tokenTrail(mint,[buy,{...buy,amount:90},sell,{...buy,signature:'e'.repeat(88),wallet:'no',status:'inferred'},
    {...buy,signature:'f'.repeat(88),mint:'wrong'},{...sell,signature:'g'.repeat(88),slot:99}], [direct,send,{...send,id:'bad',mint:'wrong'}]);
  assert.equal(trail.buyCount,1);
  assert.equal(trail.buyers[0].quantity,9);
  assert.equal(trail.matchedSaleCount,1);
  assert.deepEqual(trail.movements.map(row=>[row.transfer.id,row.sale?.signature]),[['a',sell.signature],['other',undefined]]);
});

test('share keeps stable receipts and live mint link, never embeds session, social or user data',()=>{
  const trail=tokenTrail(mint,[{...buy,excerpt:'private post',ticket:'secret'},sell],[send]);
  const shared=tokenTrailText(mint,trail,80,time);
  assert.match(shared,/Reopen live investigation: https:\/\/proofoftouch.com\/\?case=token&address=/);
  for(const row of [buy,send,sell])assert.ok(shared.includes('https://explorer.solana.com/tx/'+row.signature));
  assert.match(shared,/Partial mint history/);
  assert.doesNotMatch(shared,/secret|private post|recipient.*sender/);
  assert.equal(tokenTrailText('bad',trail,80,time),'');
});

test('a recipient in another mint or an ambiguous same-slot sale is not linked',()=>{
  const trail=tokenTrail(mint,[{...sell,mint:'x'},{...sell,slot:100,index:null}],[send]);
  assert.equal(trail.matchedSaleCount,0);
  assert.equal(trail.movements[0].sale,null);
});
