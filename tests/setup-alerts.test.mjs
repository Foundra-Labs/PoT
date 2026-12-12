import test from 'node:test';
import assert from 'node:assert/strict';
import {validAlertSettings,newMatches} from '../lib/proof/setup-alert-policy.mjs';
test('qualifying scores are inclusive, scoped, fresh and deduplicated',()=>{
 const p={enabled:true,push:false,threshold:95,chains:['solana']},now=1000000,seen={};
 assert.ok(validAlertSettings(p));assert.ok(!validAlertSettings({...p,threshold:101}));
 const feed={checkedAt:1000,tokens:[94,95,99].map(score=>({mint:'mint'+score,pool:'pool',rank:{score}}))};
 assert.equal(newMatches(feed,'bsc',p,seen,now).length,0);
 assert.equal(newMatches(feed,'solana',p,seen,now+181000).length,0);
 assert.deepEqual(newMatches(feed,'solana',p,seen,now).map(s=>s.score),[99,95]);
 assert.deepEqual(newMatches(feed,'solana',p,seen,now),[]);
});
