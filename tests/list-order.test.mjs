import test from 'node:test';
import assert from 'node:assert/strict';
import {reportedCount,reportedRate,sortKnown} from '../lib/proof/list-order.mjs';

test('known numeric values, including losses and zero, sort before unknown in either direction',()=>{
  const rows=[{n:null,id:'none'},{n:-4,id:'loss'},{n:NaN,id:'nan'},{n:0,id:'zero'},{n:4,id:'gain'},{n:4,id:'gain2'},{n:Infinity,id:'inf'}];
  const before=rows.slice();
  assert.deepEqual(sortKnown(rows,r=>r.n).map(r=>r.id),['gain','gain2','zero','loss','none','nan','inf']);
  assert.deepEqual(sortKnown(rows,r=>r.n,'asc').map(r=>r.id),['loss','zero','gain','gain2','none','nan','inf']);
  assert.deepEqual(rows,before);
});
test('name sorting ignores case, preserves ties, and leaves blanks unknown',()=>{
  const values=['','Zulu','alpha','Alpha','beta',' '];
  assert.deepEqual(sortKnown(values,x=>x,'asc'),['alpha','Alpha','beta','Zulu','',' ']);
});
test('total trades and graduation rate stay unknown unless inputs are usable',()=>{
  assert.equal(reportedCount(3,0),3);
  assert.equal(reportedCount(0,0),0);
  assert.equal(reportedCount(null,3),null);
  assert.equal(reportedCount(3,-1),null);
  assert.equal(reportedRate(0,10),0);
  assert.equal(reportedRate(2,4),.5);
  assert.equal(reportedRate(0,0),null);
  assert.equal(reportedRate(5,4),null);
});
