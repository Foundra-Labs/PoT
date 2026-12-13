import test from 'node:test';
import assert from 'node:assert/strict';
import fixture from './fixtures/historical-reference/receipts.json' with {type:'json'};
import {directTokenTransfers} from '../lib/proof/exit-trails.mjs';
import {reconcileSale,amountBounds} from '../lib/proof/sale-attribution.mjs';

test('allocation ranges make no FIFO assumption and distinguish mixed balances',()=>{
  assert.deepEqual(amountBounds(2n,[{delta:8n,selected:true}],6n),{min:4n,max:6n,total:10n});
  assert.deepEqual(amountBounds(8n,[{delta:2n,selected:true}],6n),{min:0n,max:2n,total:10n});
  assert.deepEqual(amountBounds(2n,[{delta:8n,selected:true},{delta:-3n},{delta:4n}],6n),{min:0n,max:6n,total:11n});
  assert.equal(amountBounds(0n,[{delta:8n,selected:true},{delta:-9n}],6n),null);
});
test('historical DOLLY shows a real zero lower bound, not an unqualified sell attribution',()=>{
  const [t]=directTokenTransfers(null,[fixture.transfer]);
  const p=reconcileSale(t,fixture.transfer.tx,fixture.sale.tx,[],[]);
  assert.equal(p.status,'verified');
  assert.equal(p.minRaw,'0');
  assert.equal(p.maxRaw,'19428542065294');
  assert.equal(p.saleRaw,'20696878129467');
});
test('missing ledger evidence must stay unknown, even with an exact mint match',()=>{
  const [t]=directTokenTransfers(null,[fixture.transfer]);
  for(const [history,records] of [[null,[]],[['expected'],[]]])assert.equal(reconcileSale(t,fixture.transfer.tx,fixture.sale.tx,history,records).status,'unknown');
  const other=structuredClone(fixture.sale.tx);other.meta.innerInstructions=null;
  assert.equal(reconcileSale(t,fixture.transfer.tx,other,[],[]).status,'unknown');
  assert.equal(reconcileSale({...t,destination:'wrong'},fixture.transfer.tx,fixture.sale.tx,[],[]).status,'unknown');
});
