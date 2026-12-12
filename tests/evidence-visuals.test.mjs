import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceCoverage, buyerOutcomes, holderPercent } from '../lib/proof/evidence-visuals.mjs';
test('confidence describes verified source coverage, not risk',()=>{
 assert.deepEqual(evidenceCoverage(true,false,null),{verified:1,total:3,label:'Checking'});
 assert.equal(evidenceCoverage(true,false,false).label,'Partial coverage');
 assert.equal(evidenceCoverage(true,true,true).label,'Full core coverage');
 assert.equal(evidenceCoverage(false,false,false).label,'Unverified');
});
test('buyer outcomes are disjoint and cannot imply an unobserved exit',()=>{
 assert.deepEqual(buyerOutcomes(13,2,1).map(x=>x.count),[2,1,10]);
 assert.deepEqual(buyerOutcomes(13,0,0).map(x=>x.count),[0,0,13]);
 assert.deepEqual(buyerOutcomes(2,2,1),[]);
 assert.deepEqual(buyerOutcomes(0,0,0),[]);
});
test('holder meter does not manufacture a number for missing or rounded evidence',()=>{
 assert.equal(holderPercent('Top 10 token accounts hold 15.96% of mint supply'),15.96);
 assert.equal(holderPercent('Top 2 token accounts hold less than 0.01% of mint supply'),null);
 assert.equal(holderPercent('Top 10 token accounts hold 103% of mint supply'),null);
 assert.equal(holderPercent(null),null);
});
