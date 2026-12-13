import test from 'node:test';
import assert from 'node:assert/strict';
import { encode58 } from '../lib/proof/core.mjs';
import { bundleMintChange, finalizedBundle, normalizeBundleId } from '../lib/proof/token-bundle.mjs';
import { riskCounts, toneForRisk, toneForSource } from '../lib/proof/risk-markers.mjs';

const id='a'.repeat(64),signature=encode58(new Uint8Array(64).fill(87)),mint='exact-mint',slot=42;
const receipt={bundle_id:id,slot,transactions:[signature],err:{Ok:null},confirmation_status:'finalized'};
test('only exact, finalized and successful Jito receipts with bounded valid signatures are accepted',()=>{
  assert.equal(normalizeBundleId(' '+id.toUpperCase()+' '),id);
  assert.equal(normalizeBundleId('x'.repeat(64)),null);
  assert.deepEqual(finalizedBundle(receipt,id),{slot,transactions:[signature]});
  for(const bad of [{...receipt,bundle_id:'b'.repeat(64)},{...receipt,confirmation_status:'confirmed'},
    {...receipt,err:{Err:'failed'}},{...receipt,transactions:[signature,signature]},
    {...receipt,transactions:['b'.repeat(64)]},null])assert.equal(finalizedBundle(bad,id),null);
});
test('bundle verification is an exact successful balance change, not a mint mention or a wrong-slot receipt',()=>{
  const balance=(mint,amount)=>({mint,accountIndex:1,uiTokenAmount:{amount}});
  const tx=(before,after)=>({slot,transaction:{signatures:[signature],message:{accountKeys:[mint]}},
    meta:{err:null,preTokenBalances:before,postTokenBalances:after}});
  const before=[balance(mint,'10')],after=[balance(mint,'14')];
  assert.equal(bundleMintChange(tx(before,after),signature,slot,mint),true);
  assert.equal(bundleMintChange(tx(before,before),signature,slot,mint),false);
  assert.equal(bundleMintChange(tx([balance('another','1')],[balance('another','2')]),signature,slot,mint),false);
  assert.equal(bundleMintChange(tx(before,after),signature,slot+1,mint),null);
  assert.equal(bundleMintChange(tx(before,after),'wrong-sig',slot,mint),null);
  assert.equal(bundleMintChange(tx(null,after),signature,slot,mint),null);
  assert.equal(bundleMintChange({...tx(before,after),meta:{err:'failed',preTokenBalances:before,postTokenBalances:after}},signature,slot,mint),null);
});
test('missing evidence stays yellow; successful retrieval is not a count of risks',()=>{
  assert.deepEqual(riskCounts(['observed','watch','concern','unknown','invalid'].map(level=>({level}))),{observed:1,watch:1,concern:1,unknown:2});
  assert.equal(toneForRisk('unknown'),'yellow');
  assert.equal(toneForRisk('watch'),'yellow');
  assert.equal(toneForRisk('concern'),'red');
  assert.equal(toneForSource('unavailable'),'yellow');
});
