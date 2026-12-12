import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPublicEvidence } from '../scripts/verify-public-alpha-smoke.mjs';
const mint='Cm4jZ64kZLWUShpaG6aJfMSqPDQr56vxQQ8eGtPzpump';
const signature='2qMX8nn8mhFZ1XexM1Vu42otkQD89ZTnK35KfUPPFvP352v4CPPTvkpG5vqXDkyJ44T1skz4TNSCBjWFwYL7mgMd';
const id='a'.repeat(64);
const runtime=(launch, { status=200, corrupt=false }={})=>{
  const reads = [];
  const get=async target=>{
    const url=new URL(target), path=url.pathname;
    reads.push(path);
    if(path==='/api/trending-example')return Response.json({kind:'featured',expiresAt:1000,picks:[{mint}]});
    if(path==='/api/mint-quick-check')return Response.json({kind:'checked',facts:[{source:'Solana mint account',slot:42,href:'https://solscan.io/account/'+mint}]});
    if(path==='/api/live-launch-receipt')return Response.json(launch,{status});
    if(path==='/api/launch-receipt')return Response.json({id:corrupt?id:url.searchParams.get('report'),payload:{receipt:launch}});
    if(path==='/launch-receipt')return new Response('Launch evidence receipt');
    if(path==='/api/launch-funding')return Response.json({kind:'funding',mint,wallet:mint,buy:{signature},transactionsRead:2,payment:null});
    throw Error('Unexpected endpoint '+path);
  };
  return {reads, run:()=>checkPublicEvidence({get,now:()=>100,verify:async()=>true})};
};
const base={kind:'receipt',mint,id,launch:{signature},checkedAt:'2026-12-03T01:45:00Z'};
test('market discovery can legitimately lack a known launch anchor',async()=>{
  const {run,reads}=runtime({kind:'no-anchor',transactionsRead:2,exactMintTouches:1,references:[{signature,slot:42}]});
  assert.equal((await run()).openingBuys,null);
  assert.equal(reads.includes('/api/launch-funding'),false);
  assert.equal(reads.filter(x=>x==='/api/live-launch-receipt').length,1);
});
test('creation without decoded buys is still archived and replayed',async()=>{
  assert.equal((await runtime({...base,openingBuys:0}).run()).archivedCurrent,true);
});
test('decoded buys require matching funding evidence',async()=>{
  const {run,reads}=runtime({...base,openingBuys:1,buyers:[{wallet:mint,buy:{signature}}]});
  assert.equal((await run()).openingBuys,1);
  assert.equal(reads.at(-1),'/api/launch-funding');
});
test('upstream failure and broken archive are not swallowed as coverage misses',async()=>{
  await assert.rejects(runtime({kind:'unavailable'},{status:503}).run(),/HTTP 503/);
  await assert.rejects(runtime({kind:'no-anchor',transactionsRead:0,exactMintTouches:0,references:[]},{corrupt:true}).run(),/digest verification failed/);
});
