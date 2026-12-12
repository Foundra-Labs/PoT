import test from 'node:test';
import assert from 'node:assert/strict';
import {holdingTier,quoteScan,scanTiers,scanCheckoutConfig} from '../lib/proof/chain-plan.mjs';
test('scanner gates age-qualified POT at the current USD price, capped at 20M tokens',()=>{
 const now=Date.now(),day=86400000;
 const check=(units,age,price)=>holdingTier([{units,last:now-age*day}],now,price).name;
 assert.equal(check(1_000_000,7,0.000005),'Holder');
 assert.equal(check(999_999,7,0.000005),'Community');
 assert.equal(check(1_000_000,6,0.000005),'Community');
 assert.equal(check(10_000_000,14,0.000005),'Researcher');
 assert.equal(check(100_000_000,30,0.000005),'Researcher');
 assert.equal(check(20_000_000,30,0.000025),'Premium');
 assert.equal(check(20_000_000,30,null),'Community');
});
test('one-time freebie and chain-width pricing',()=>{
 assert.equal(quoteScan(scanTiers[0],{},0,1,'today').allowed,true);
 assert.equal(quoteScan(scanTiers[0],{freeUsed:true},0,1,'today').allowed,false);
 assert.equal(quoteScan(scanTiers[1],{freeUsed:true},3,3,'today').cost,3);
 assert.equal(quoteScan(scanTiers[3],{freeUsed:true,day:'today',used:32},2,3,'today').cost,2);
});
import {monthlyExpiry,effectiveScanTier, holderQuoteRequirement,monthlyDailyScans} from '../lib/proof/chain-plan.mjs';
test('prepaid monthly access extends from current expiry and reverts at expiration',()=>{
  const now=1_800_000_000_000, duration=30*86400000;
  assert.equal(monthlyExpiry(now-1,now),now+duration);
  assert.equal(monthlyExpiry(now+duration,now),now+2*duration);
  const active=effectiveScanTier(scanTiers[0],now+1,now);
  assert.equal(active.daily,30);
  assert.equal(active.width,3);
  assert.equal(effectiveScanTier(scanTiers[1],now,now),scanTiers[1]);
});

test('checkout readiness requires a real Solana public-key encoding and safe complete prices',()=>{
  const treasury='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  assert.deepEqual(scanCheckoutConfig(),{status:'missing-receiving-wallet',payment:null});
  for(const value of ['not-a-wallet','1'.repeat(44),'  '+treasury,treasury+' ']){
    assert.deepEqual(scanCheckoutConfig({treasury:value}),{status:'invalid-receiving-wallet',payment:null});
  }
  for(const value of ['0','-1','0.5','',String(Number.MAX_SAFE_INTEGER),'NaN','Infinity']){
    assert.deepEqual(scanCheckoutConfig({treasury,priceLamports:value}),{status:'invalid-price',payment:null});
  }
  assert.deepEqual(scanCheckoutConfig({treasury}),{status:'ready',payment:{address:treasury,price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}});
  assert.equal(scanCheckoutConfig({treasury,priceLamports:'1000000'}).payment.creditPackPrice,3_000_000);
});

test('POT benefits recur, outrank a smaller paid allowance, and do not stack',()=>{
  const now=1_800_000_000_000;
  assert.deepEqual(scanTiers.map(tier=>tier.daily),[0,6,17,33]);
  assert.equal(monthlyDailyScans,30);
  assert.equal(effectiveScanTier(scanTiers[3],now+1,now),scanTiers[3]);
  assert.equal(effectiveScanTier(scanTiers[2],now+1,now).daily,30);
  assert.equal(effectiveScanTier(scanTiers[2],now,now).daily,17);
  assert.deepEqual(quoteScan(scanTiers[3],{day:'today',used:30,freeUsed:true},3,3,'today'),{included:3,free:0,cost:0,allowed:true});
  assert.deepEqual(quoteScan(scanTiers[1],{day:'today',used:6,freeUsed:true},1,1,'today'),{included:0,free:0,cost:1,allowed:true});
});

test('the display reflects the dynamic exact market price and never suggests qualifying above the POT cap',()=>{
  assert.deepEqual(holderQuoteRequirement(500,null),{state:'unavailable',tokens:null});
  assert.deepEqual(holderQuoteRequirement(500,0.00002000),{state:'cap',tokens:null});
  assert.deepEqual(holderQuoteRequirement(500,0.00002500),{state:'available',tokens:20_000_000});
  assert.deepEqual(holderQuoteRequirement(500,0.00005000),{state:'available',tokens:10_000_000});
  assert.equal(holderQuoteRequirement(5,0.000000249).state,'cap');
  assert.equal(holderQuoteRequirement(50,0.00000250).tokens,20_000_000);
});
