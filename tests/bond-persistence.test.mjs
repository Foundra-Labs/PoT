import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import archive from '../lib/proof/bond-persistence.json' with {type:'json'};
const hook=registerHooks({resolve(s,c,n){return n(['./newly-bonded','./bond-backtest'].includes(s)?s+'.ts':s,c)}});
const { persistencePeriods, persistenceResult }=await import('../lib/proof/bond-persistence.ts');
hook.deregister();
test('paired readings use non-overlapping windows and one observation per mint',()=>{
  assert.equal(new Set(archive.map(r=>r[0])).size, archive.length);
  assert.ok(archive.every(r=>r[12]-r[1]>=300));
});
test('both arms use the decision timestamp and preserve incomplete observations',()=>{
  const period=persistencePeriods[1];
  const result=persistenceResult(archive,period.start,period.end);
  assert.deepEqual(result.original,{hit:4,miss:55,unknown:5});
  assert.deepEqual(result.sustained,{hit:3,miss:51,unknown:5});
});
