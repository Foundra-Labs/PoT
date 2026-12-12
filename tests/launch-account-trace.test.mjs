import test from 'node:test';
import assert from 'node:assert/strict';
import fixture from './fixtures/historical-reference/receipts.json' with {type:'json'};
import {traceAccounts, indexedSourceRecords, sourceHistoryCandidates, classifySourceEvidence} from '../lib/proof/launch-account-trace.mjs';
import {directTokenTransfers} from '../lib/proof/exit-trails.mjs';
const [send]=directTokenTransfers(null,[fixture.transfer]);
const program='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const entries=[{mint:send.mint,slot:send.slot,time:send.time,creator:send.source,signature:send.signature}];

test('derive only exact-mint addresses for a witnessed creator and distinct sampled buyers',()=>{
  const r=[{mint:send.mint,slot:send.slot,time:send.time,wallet:send.recipient,side:'buy',status:'observed',signature:fixture.sale.signature}];
  const anchors=traceAccounts(send.mint,program,entries,[...r,...r,{...r[0],mint:'other',wallet:'invalid'}]);
  assert.equal(anchors.length,2);
  assert.deepEqual(anchors.map(x=>x.role),['creator','early-sample']);
  assert.equal(anchors[1].account,send.destination);
  assert.deepEqual(traceAccounts(send.mint,'other',entries,r),[]);
});
test('cap candidate receipts and never accept a record outside the declared early window',()=>{
  const t=Date.parse(send.time)/1000,a={slot:100,time:send.time};
  const make=(slot,blockTime)=>({slot,blockTime,err:null,signature:String(slot)});
  const rows=[make(101,t+1),make(102,t+2),make(103,t+3),make(104,t+180),make(105,t+181)];
  assert.deepEqual(sourceHistoryCandidates(a,rows,new Set()),['101','102','104']);
  assert.deepEqual(sourceHistoryCandidates(a,rows,new Set(['101']),t+3),['102','103']);
});
test('venue settlements stay sales even with an authored inner token movement',()=>{
  const {tx}=fixture.sale;
  const anchors=[{slot:send.slot,wallet:send.recipient,role:'early-sample',signature:send.signature}];
  const result=classifySourceEvidence(send.mint,[fixture.sale],anchors);
  assert.equal(result.directSales.length,1);
  assert.equal(result.transfers.length,0);
  assert.equal(result.directSales[0].signature,tx.transaction.signatures[0]);
});
test('wallet-signed inner transfers discover real non-swap handoffs; existing readers opt out',()=>{
  const tx=structuredClone(fixture.transfer.tx);
  const ix=tx.transaction.message.instructions.findIndex(i=>i.parsed?.type==='transferChecked');
  const original=tx.transaction.message.instructions[ix];
  assert.ok(original);
  tx.transaction.message.instructions[ix]={programId:'unknown',accounts:[]};
  tx.meta.innerInstructions.push({index:ix,instructions:[original]});
  const rows=[{signature:send.signature,tx}],anchors=traceAccounts(send.mint,program,entries,[]);
  assert.equal(directTokenTransfers(null,rows,send.mint).length,0);
  const evidence=classifySourceEvidence(send.mint,rows,anchors);
  assert.equal(evidence.transfers.length,1);
  assert.equal(evidence.directSales.length,0);
  assert.equal(evidence.transfers[0].recipient,send.recipient);
});
test('indexed trace accepts old successful receipts from the anchored window only',()=>{
  const t=Date.parse(send.time)/1000, a={slot:100,time:send.time};
  const row=(signature,slot,blockTime,err=null,wire=signature)=>({signature,tx:{
    slot, blockTime, meta:{err}, transaction:{signatures:[wire]},
  }});
  const rows=[row('launch',100,t),row('oldSlot',99,t),row('beyond',101,t+181),
    row('failed',102,t+40,{code:1}),row('known',105,t+16),row('mismatch',106,t+50,null,'other'),row('last',108,t+180)];
  assert.deepEqual(indexedSourceRecords(a,rows,new Set(['known'])).map(r=>r.signature),['launch','last']);
});

test('day-one follow-up is bounded and excludes launch-window receipts already sampled',()=>{
  const t=Date.parse(send.time)/1000, a={slot:100,time:send.time};
  const row=(signature,seconds)=>({signature,tx:{slot:101,blockTime:t+seconds,meta:{err:null},transaction:{signatures:[signature]}}});
  const rows=[row('launch',180),row('start',181),row('later',480),row('known',700),row('last',86400),row('outside',86401)];
  assert.deepEqual(indexedSourceRecords(a,rows,new Set(['known']),181,86400).map(r=>r.signature),['start','later','last']);
});
