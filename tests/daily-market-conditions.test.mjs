import test from 'node:test';
import assert from 'node:assert/strict';
import { launchConditions, holderSample, sampledAccountCreations, conditionCards } from '../lib/proof/daily-conditions.mjs';
import { dailyMarketBrief } from '../lib/proof/daily-deep-scan.mjs';
import { compareSolanaMint } from '../lib/proof/token-overview.mjs';
import {encode58} from '../lib/proof/core.mjs';

const now=1_795_000_000, key=i=>encode58(new Uint8Array(32).fill(i));
const row=(i,age)=>({network:'solana',pool:key(i+50),mint:key(i),createdAt:now-age,checkedAt:now,volume:{h24:250000},liquidity:50000});
test('new pairs use exact pools and rolling launch age, separate unknowns and keep strict significant thresholds',()=>{
  const first=row(1,4000), recent=row(2,30), older=row(3,86400), differentPool={...row(4,60),mint:first.mint};
  const rows=[first,first,recent,older,differentPool,{...row(5,10),liquidity:null},row(6,-1),{...row(7,15),volume:{h24:249999}}];
  const brief=dailyMarketBrief([{network:'solana',checkedAt:now,sources:[{status:'ok'}],tokens:rows}],now);
  const l=brief.launches;
  assert.deepEqual([l.pools,l.dated,l.recent,l.mints,l.assessed,l.significant],[7,6,5,4,4,3]);
  assert.equal(new Set(l.top.map(s=>s.pool)).size,3);
  assert.equal(brief.holderTargets.filter(x=>x===first.mint).length,1);
  const empty=conditionCards({launches:launchConditions([],now),holders:null,accounts:null});
  assert.equal(empty[0].value,'Unavailable');assert.equal(empty[1].value,'Unavailable');
  assert.equal(conditionCards({launches:launchConditions([older],now)})[0].value,'0');
});
test('holder changes retain zero, filter stale/wrong mint records and report sample coverage',()=>{
  const ids=[1,2,3,4,5,6,7].map(key);
  const record=(id,n,age=30)=>({id,updatedAt:new Date((now-age)*1000).toISOString(),stats24h:{holderChange:n}});
  assert.deepEqual(holderSample(ids,[record(ids[0],0),record(ids[1],8),record(ids[2],-1),record(ids[3],44,7201),
    record(ids[4],null),record(ids[5],44),record(ids[5],45),record(key(8),12),record(ids[6],1,-100)],now),
    {attempted:7,covered:3,up:1,down:1,flat:1,median:0});
});
test('new accounts use successful parsed system creates in finalized block samples, including inner instructions',()=>{
  const sys='11111111111111111111111111111111', owner='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const ix=(id,o=owner,type='createAccount')=>({programId:sys,parsed:{type,info:{newAccount:key(id),owner:o}}});
  const tx=(top,inner=[],err=null)=>({meta:{err,innerInstructions:[{instructions:inner}]},transaction:{message:{instructions:top}}});
  const block={blockTime:now-4,transactions:[tx([ix(1)],[ix(2,sys,'createAccountWithSeed'),ix(1)]),
    tx([ix(3)],[],{}),tx([ix(4,sys,'transfer'),{...ix(5),programId:owner}])]};
  const result=sampledAccountCreations([{slot:4,block},{slot:4,block},{slot:2,block:{...block,blockTime:now-1200}}],now);
  assert.equal(result.total,2);assert.equal(result.tokenOwned,1);assert.equal(result.blocks,1);assert.equal(result.incomplete,false);
  assert.equal(sampledAccountCreations([{slot:3,block:null}],now),null);
  assert.equal(sampledAccountCreations([{slot:3,block:{blockTime:now,transactions:[tx([])]}}],now).total,0);
});
test('contract comparison checks every character of a complete Solana mint',()=>{
  const mint=key(8), index=18, different=mint.slice(0,index)+(mint[index]==='i'?'j':'i')+mint.slice(index+1);
  assert.equal(compareSolanaMint(mint,' '+mint+' '),'match');assert.equal(compareSolanaMint(mint,different),'different');
  assert.equal(compareSolanaMint(mint,mint.slice(0,4)+'…'+mint.slice(-4)),'invalid');assert.equal(compareSolanaMint(mint,''),'empty');
});
