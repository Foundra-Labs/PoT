import test from 'node:test';
import assert from 'node:assert/strict';
import { nextDailyReset,reviewedBuyOutflow } from '../lib/proof/review-labels.mjs';

test('SOL buy total includes the refundable deposit and preserves integer lamports',()=>{
  assert.equal(reviewedBuyOutflow('10000000',5100,1488440),'11493540');
  assert.equal(reviewedBuyOutflow('10000000',5100,0),'10005100');
  assert.equal(reviewedBuyOutflow('10002500',5100,1488440),'11496040');
  assert.equal(reviewedBuyOutflow('90071992547409930',5100,0),'90071992547415030');
  assert.equal(reviewedBuyOutflow('10000000',undefined,0),null);
  assert.equal(reviewedBuyOutflow('10000000',5100,-1),null);
});

test('midnight UTC labels advance the report date and reflect Fairbanks winter and summer clocks',()=>{
  const winter=nextDailyReset('2026-11-28'), summer=nextDailyReset('2026-07-04');
  const format=new Intl.DateTimeFormat('en-US',{timeZone:'America/Anchorage',hour:'numeric',hourCycle:'h23'});
  assert.equal(winter.toISOString(),'2026-11-29T00:00:00.000Z');
  assert.equal(summer.toISOString(),'2026-07-05T00:00:00.000Z');
  assert.equal(format.format(winter),'15');
  assert.equal(format.format(summer),'16');
  assert.equal(nextDailyReset('2026-02-30'),null);
});
