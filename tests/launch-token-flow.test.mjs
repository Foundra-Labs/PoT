import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeLaunchTokenFlow } from '../lib/proof/launch-token-flow.mjs';

const mint='mint', wallet='owner';
const row=(accountIndex,amount,options={})=>({accountIndex,owner:wallet,mint,uiTokenAmount:{amount,decimals:6},...options});
const tx=(preTokenBalances,postTokenBalances)=>({meta:{preTokenBalances,postTokenBalances}});
const event=(signature,side='buy')=>({signature,wallet,side});

test('exact raw units and signed direction survive above the JS integer ceiling',()=>{
 const index=new Map([
  ['buy',tx([row(1,'9007199254740991')],[row(1,'9007199254740995'),row(2,'10')])],
  ['sale',tx([row(1,'9007199254740995'),row(2,'10')],[row(1,'9007199254740993'),row(2,'3')])],
  ['other',tx([row(2,'3')],[row(2,'1')])],
 ]);
 const result=summarizeLaunchTokenFlow(mint,[event('buy')],[event('sale','sell'),event('other','send')],index);
 assert.deepEqual(result,{decimals:6,opening:{units:'14',measured:1,events:1},sales:{units:'9',measured:1,events:1},other:{units:'2',measured:1,events:1}});
});

test('missing owner, reassignment, duplicated indexes and wrong-way changes are not zeros',()=>{
 const index=new Map([
  ['good',tx([],[row(1,'30')])],
  ['unknown',tx([row(1,'10',{owner:undefined})],[row(1,'20')])],
  ['reassigned',tx([row(1,'5',{owner:'different'})],[row(1,'20')])],
  ['duplicate',tx([row(1,'10'),row(1,'10')],[row(1,'20')])],
  ['badSale',tx([row(1,'10')],[row(1,'20')])],
 ]);
 const result=summarizeLaunchTokenFlow(mint,[event('good'),event('unknown'),event('reassigned'),event('duplicate')],[event('badSale','sell')],index);
 assert.deepEqual(result.opening,{units:'30',measured:1,events:4});
 assert.deepEqual(result.sales,{units:null,measured:0,events:1});
 assert.deepEqual(result.other,{units:'0',measured:0,events:0});
});

test('unknown precision or inconsistent decimals cannot produce a combined number',()=>{
 const index=new Map([
  ['a',tx([],[row(1,'5')])],
  ['b',tx([],[row(1,'5',{uiTokenAmount:{amount:'5',decimals:9}})])],
 ]);
 assert.equal(summarizeLaunchTokenFlow(mint,[event('a'),event('b')],[],index),null);
 assert.equal(summarizeLaunchTokenFlow(mint,[event('missing')],[],index),null);
 assert.equal(summarizeLaunchTokenFlow(mint,[],[event('a','sell')],index),null);
});
