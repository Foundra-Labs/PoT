import test from 'node:test';
import assert from 'node:assert/strict';
import { attachVerifiedExample, verifiedOpening } from '../lib/proof/public-launch-read.mjs';
import { enforceProofSpotlightHourlyRate } from '../lib/proof/request-security.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
const at=Date.UTC(2026,11,3,1,15);
const first='JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const second='As3rxG4S3zAfWiKfxdJmZNP2YERkif94yio9MZ7Jpump';
const third='F48FcVZSX7yj17mN8ig4GQKY6gM4QK3gzRgxTrTegam4';
const picks={kind:'featured',picks:[{mint:first,recentlyCreated:true},{mint:second,recentlyCreated:true},{mint:third,recentlyCreated:true}]};
const receipt=(mint,extra={})=>({kind:'receipt',mint,count:2,id:'a'.repeat(64),checkedAt:new Date(at).toISOString(),buyers:[{buy:{signature:'2'.repeat(87)}}],...extra});
test('only a matching, recent, archived, nonempty receipt qualifies',()=>{
 assert.equal(verifiedOpening(receipt(second),second,at).buyers,2);
 assert.equal(verifiedOpening(receipt(first),second,at),null);
 assert.equal(verifiedOpening(receipt(second,{count:0}),second,at),null);
 assert.equal(verifiedOpening(receipt(second,{buyers:[]}),second,at),null);
 assert.equal(verifiedOpening(receipt(second,{id:undefined}),second,at),null);
 assert.equal(verifiedOpening(receipt(second),second,at+3_600_000),null);
});
test('the second genuine example leads ahead of the top market-only pick, with no provider request',async()=>{
 const result=await attachVerifiedExample(picks,async mint=>mint===second?receipt(mint):null,()=>assert.fail('must not call provider'),()=>at);
 assert.deepEqual(result.picks.map(p=>p.mint),[second,first,third]);
 assert.equal(result.picks[0].proof.buyers,2);
 assert.equal(result.picks[1].proof,undefined);
});
test('two probes at most, with an honest market-only fallback',async()=>{
 const calls=[];
 const failed=await attachVerifiedExample(picks,async()=>null,mint=>{calls.push(mint);throw Error('offline');},()=>at);
 assert.deepEqual(calls,[first,second]);
 assert.equal(failed,picks);
 const success=await attachVerifiedExample(picks,async()=>null,async mint=>mint===second?receipt(mint):{kind:'older'},()=>at);
 assert.equal(success.picks[0].mint,second);
});
test('proof spotlight uses a separate atomic hourly limit',async t=>{
 const db=sqliteAdapter(); t.after(()=>db.database.close());
 const store=new EvidenceStore(db);
 await enforceProofSpotlightHourlyRate(store,at);
 const results=await Promise.allSettled(Array.from({length:2},()=>enforceProofSpotlightHourlyRate(store,at)));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(results.find(x=>x.status==='rejected').reason.status,429);
 await enforceProofSpotlightHourlyRate(store,at+3_600_000);
});
