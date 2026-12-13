import test from 'node:test';
import assert from 'node:assert/strict';
import { highlightTokenMovements, orderTokenMovements, movementDelay } from '../lib/proof/token-movements.mjs';

const at = new Date('2026-11-27T14:00:00Z');
const timestamp = (s) => new Date(at.getTime() + s * 1000).toISOString();
const send = { id:'t:0', signature:'t', recipient:'r', mint:'m', slot:100, index:3, time:timestamp(0), amount:8 };
const sell = { signature:'s', side:'sell', wallet:'r', mint:'m', slot:102, index:0, time:timestamp(0), amount:10, status:'observed' };

test('requires an observed sale of exact mint by recipient in the ordered 24h window', () => {
  const events = [
    {...sell, signature:'same', slot:100, index:3},
    {...sell, signature:'wrong', wallet:'other'}, {...sell, signature:'mint', mint:'other'},
    {...sell, signature:'guess', status:'inferred', quote:{direction:'received',amount:1}},
    {...sell, signature:'before', slot:99}, {...sell, signature:'after', time:timestamp(86401)},
    {...sell, signature:'same-tx' , side:'send'}, {...sell, signature:'t'},
    {...sell, signature:'later', slot:103, time:timestamp(1)},
    sell, sell,
  ];
  const [row] = highlightTokenMovements([send], events);
  assert.equal(row.sale.signature,'s');
  assert.equal(row.salesCount,2);
  assert.equal(movementDelay(row.sale.delay),'same recorded second');
  assert.equal(highlightTokenMovements([send],events.filter(e=>!['s','later'].includes(e.signature)))[0].sale,null);
});
test('evidence ranks before an unmatched row; newest and largest remain selectable', () => {
  const later = {...send,id:'u:0',signature:'u',slot:105,time:timestamp(60),amount:30};
  const rows = highlightTokenMovements([later,send],[sell]);
  assert.deepEqual(orderTokenMovements(rows).map(x=>x.transfer.id),['t:0','u:0']);
  for(const key of ['recent','amount']) assert.deepEqual(orderTokenMovements(rows,key).map(x=>x.transfer.id),['u:0','t:0']);
});
