import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRetry, readRetrySnapshot, retryExpiryBlocks, validRetrySignature } from '../lib/proof/scan-checkout-retry.mjs';
import { encode58 } from '../lib/proof/core.mjs';

const signature=encode58(new Uint8Array(64).fill(7));
const snapshot=(height,status=null,references=[])=>({height,status:{value:[status]},references});

test('checkout retry requires a valid signature and a full finalized-height expiry guard',()=>{
  assert.equal(validRetrySignature(signature),true);
  for(const malformed of ['pending','0'.repeat(88),signature.slice(0,40),null])assert.equal(validRetrySignature(malformed),false);
  assert.equal(classifyRetry(null,snapshot(300)),'record');
  assert.equal(classifyRetry(300,snapshot(299)),'unavailable');
  assert.equal(classifyRetry(300,snapshot(300+retryExpiryBlocks-1)),'waiting');
  assert.equal(classifyRetry(300,snapshot(300+retryExpiryBlocks)),'ready');
});

test('any observed activity, ambiguity, or malformed read keeps checkout locked',()=>{
  for(const observed of [null,300]){
    assert.equal(classifyRetry(observed,snapshot(900,{confirmationStatus:'processed'})),'check-payment');
    assert.equal(classifyRetry(observed,snapshot(900,{confirmationStatus:'finalized',err:null})),'check-payment');
    assert.equal(classifyRetry(observed,snapshot(900,null,[{signature}])),'check-payment');
    assert.equal(classifyRetry(observed,{...snapshot(900),references:null}),'unavailable');
    assert.equal(classifyRetry(observed,{...snapshot(900),status:{value:[]}}),'unavailable');
  }
});

test('reject stale nodes and query exact reference and signature',async()=>{
  const calls=[];
  const rpc=async(method,parameters)=>{
    calls.push([method,parameters]);
    if(method==='getBlockHeight')return 800;
    if(method==='getSignatureStatuses')return {context:{slot:990},value:[null]};
    return [];
  };
  await assert.rejects(readRetrySnapshot(rpc,'exact-ref',signature,1000),/not current enough/);
  assert.deepEqual(calls,[
    ['getBlockHeight',[{commitment:'finalized',minContextSlot:1000}]],
    ['getSignatureStatuses',[[signature],{searchTransactionHistory:true}]],
    ['getSignaturesForAddress',['exact-ref',{commitment:'confirmed',limit:1,minContextSlot:1000}]],
  ]);
  assert.equal((await readRetrySnapshot(rpc,'exact-ref',signature,980)).slot,990);
});
