import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import archive from '../lib/proof/bond-backtest.json' with {type:'json'};
const hook=registerHooks({resolve(s,c,next){return next(s==='./newly-bonded'?'./newly-bonded.ts':s,c);}});
const {scoredEntry,evaluate,validationStart}=await import('../lib/proof/bond-backtest.ts');
hook.deregister();
const entries=archive.rows.flatMap(scoredEntry);
test('one historical entry per mint and disjoint outcome windows',()=>{
  assert.equal(new Set(entries.map(r=>r.mint)).size,entries.length);
  assert.ok(entries.every(r=>r.at>=validationStart || r.at+86400<validationStart));
});
test('baseline parity, unknown coverage and runner trade-off',()=>{
  const later=entries.filter(r=>r.at>=validationStart);
  const all=evaluate(later,{score:0,liquidity:10000,buyShare:0});
  assert.deepEqual(all.baseline,all.candidate);
  const {baseline,candidate}=evaluate(later,{score:60,liquidity:25000,buyShare:0});
  assert.equal(baseline.hits,6);assert.equal(candidate.hits,4);
  assert.equal(candidate.rate,4/60);assert.equal(candidate.unknown,5);
  assert.equal(evaluate([],{score:0,liquidity:0,buyShare:0}).candidate.rate,null);
});

test('rule selection is independent of later labels; small cohorts have wide intervals',async()=>{
  const {fitResearchScreen,rateInterval}=await import('../lib/proof/bond-backtest.ts');
  const earlier=entries.filter(r=>r.at<validationStart);
  assert.deepEqual(fitResearchScreen(entries),fitResearchScreen(earlier));
  assert.deepEqual(fitResearchScreen(entries),{score:60,liquidity:25000,marketCap:150000,buyShare:0});
  const later=evaluate(entries.filter(r=>r.at>=validationStart),fitResearchScreen(entries)).candidate;
  assert.deepEqual([later.hits,later.misses,later.unknown],[1,26,0]);
  assert.equal(rateInterval(0,0),null);
  const interval=rateInterval(1,26);
  assert.ok(interval.low<0.01 && interval.high>0.18);
});
