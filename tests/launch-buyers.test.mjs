import test from 'node:test';
import assert from 'node:assert/strict';
import {launchBuyers,launchBuyerRows,launchObservations,earlySlotRows} from '../lib/proof/launch-buyers.mjs';
const buy=(wallet,slot=100,mint='mint',status='observed')=>({wallet,slot,mint,status,side:'buy',signature:wallet+'-sig'});
test('same-slot findings require exact mint and observed trades inside the launch window',()=>{
  const launch={mint:'mint',slot:100};
  const trades=[buy('a'),buy('b'),buy('b'),buy('c',99),buy('d',100,'other'),buy('e',100,'mint','inferred'),buy('f',125),buy('g',125),buy('h',125)];
  assert.deepEqual(launchBuyers('mint',launch,trades),{offset:0,wallets:2,signatures:['a-sig','b-sig'],sellingWallets:0,saleSignatures:[]});
  assert.equal(launchBuyers('mint',undefined,trades),null);
  assert.deepEqual(launchBuyers('mint',launch,[buy('a',124),buy('b',124)]),{offset:24,wallets:2,signatures:['a-sig','b-sig'],sellingWallets:0,saleSignatures:[]});
});

test('same-slot launch cohort only attributes observed later sales to its own buyers',()=>{
  const sell=(wallet,slot,mint='mint',status='observed')=>({...buy(wallet,slot,mint,status),side:'sell',signature:wallet+'-sell-'+slot});
  const result=launchBuyers('mint',{mint:'mint',slot:100},[buy('a'),buy('b'),sell('a',102),sell('a',101),sell('b',100),sell('b',102,'wrong'),sell('c',101),sell('b',102,'mint','inferred')]);
  assert.equal(result.sellingWallets,1);
  assert.deepEqual(result.saleSignatures,['a-sell-101']);
});

test('launch board links a buyer to distinct later movements, without counting same-slot or alien-mint activity',()=>{
  const sale=(wallet,slot,signature)=>({...buy(wallet,slot),side:'sell',signature});
  const transfer=(source,slot,signature,mint='mint')=>({source,slot,signature,mint,recipient:'other'});
  const rows=launchBuyerRows('mint',{mint:'mint',slot:100},[buy('a'),buy('b'),sale('b',100,'same'),sale('b',103,'first'),
    sale('b',110,'second'),sale('c',105,'other')],[transfer('a',102,'valid'),transfer('b',100,'same'),transfer('b',104,'wrong','alien')]);
  assert.equal(rows.sellingWallets,1);assert.equal(rows.transferWallets,1);
  assert.equal(rows.rows.find(x=>x.wallet==='a').transfer.signature,'valid');
  assert.equal(rows.rows.find(x=>x.wallet==='b').sale.signature,'first');
  assert.equal(rows.rows.find(x=>x.wallet==='b').transfer,undefined);
});

test('launch fingerprint distinguishes unchecked balances, fee payers, and observed launch slots',()=>{
  const events=[{...buy('a'),payer:'service',amount:9},{...buy('b'),payer:'service',amount:12},buy('c',102),buy('d',125),buy('x',101,'foreign'),buy('i',105,'mint','inferred')];
  const launch={mint:'mint',slot:100};
  const rows=launchBuyerRows('mint',launch,events).rows;
  const stats=launchObservations(rows,[{wallet:'a',mint:'mint',holding:0,balanceAt:'sample time'},{wallet:'b',mint:'foreign',holding:900,balanceAt:'sample time'}],'mint');
  assert.equal(stats.holdings,0);
  assert.equal(stats.balanceCount,1);
  assert.equal(stats.observedBuy,21);
  assert.deepEqual(stats.shared,[{payer:'service',wallets:2,signatures:['a-sig','b-sig']}]);
  assert.deepEqual(earlySlotRows('mint',launch,events),[{offset:0,wallets:2},{offset:2,wallets:1}]);
});
