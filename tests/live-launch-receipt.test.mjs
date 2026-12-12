import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildLiveLaunchReceipt, launchSlotBars, nativeMintReceipt, NATIVE_SOL_MINT } from '../lib/proof/live-launch-receipt.mjs';
import { creatorBalance } from '../lib/proof/public-launch-read.mjs';
import { encode58, PUMP_PROGRAM } from '../lib/proof/core.mjs';

const mint='8BBVWBABoApUAxLfiJGd39isnL2NN3fW8TM5ZWHMpump';
const wallet='JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const second='SysvarRent111111111111111111111111111111111';
const at=Date.UTC(2026,11,3);
const created=at/1000-3600;
const token='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const sig=n=>'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[n].repeat(87);
const initialize={programId:token,parsed:{type:'initializeMint2',info:{mint}}};
const transaction=(n,slot,index,instructions=[])=>({slot,transactionIndex:index,blockTime:created,
 meta:{err:null,innerInstructions:[]},transaction:{signatures:[sig(n)],message:{instructions}}});
const row=(n,slot,index,side,extra={})=>({signature:sig(n),slot,index,mint,wallet,side,amount:1,status:'observed',...extra});
const launch=transaction(0,100,4);
launch.meta.innerInstructions=[{instructions:[initialize]}];

test('the decoded opening tape only counts observed, in-window buys for the exact mint',()=>{
 const records=[transaction(1,100,1),launch,transaction(2,100,5),transaction(3,110,0),transaction(4,124,0),
  transaction(5,125,0),transaction(6,127,0),transaction(7,128,0)];
 const events=[row(1,100,1,'buy',{wallet:second}),row(2,100,5,'buy'),row(3,110,0,'buy',{wallet:second,status:'inferred'}),
   row(4,124,0,'buy'),row(5,125,0,'buy',{wallet:second}),row(6,127,0,'sell'),row(7,128,0,'send')];
 const result=buildLiveLaunchReceipt(mint,{data:records,paginationToken:'another-page'},at,()=>({events}));
 assert.equal(result.kind,'receipt');
 assert.equal(result.launch.signature,sig(0));
 assert.equal(result.count,1);
 assert.equal(result.openingBuys,2);
 assert.equal(result.laterSales,1);
 assert.equal(result.laterDecreases,0);
 assert.equal(result.buyers[0].buy.signature,sig(2));
 assert.equal(result.buyers[0].laterSale.signature,sig(6));
 assert.equal(result.moreTransactions,true);
 assert.equal(result.throughSlot,128);
});

test('post-buy balance decreases are not labeled a sale and same-slot sequence must be known',()=>{
 const records=[launch,transaction(2,101,2),transaction(3,101,3),transaction(4,105,0)];
 const rows=[row(2,101,2,'buy'),row(3,101,null,'sell'),row(4,105,0,'send')];
 const result=buildLiveLaunchReceipt(mint,{data:records},at,()=>({events:rows}));
 assert.equal(result.laterSales,0);
 assert.equal(result.laterDecreases,1);
 assert.equal(result.buyers[0].laterDecrease.signature,sig(4));
});

test('unverifiable launch history yields no launch receipt and never calls the decoder',()=>{
 const notCalled=()=>assert.fail('must not decode');
 const fake=transaction(0,100,0,[{...initialize,programId:wallet}]);
 assert.equal(buildLiveLaunchReceipt(mint,{data:[fake]},at,notCalled).kind,'no-anchor');
 assert.equal(buildLiveLaunchReceipt(mint,{data:[launch,launch]},at,notCalled).kind,'unavailable');
 assert.equal(buildLiveLaunchReceipt(mint,{data:[launch,transaction(2,100,2)]},at,notCalled).kind,'unavailable');
 assert.equal(buildLiveLaunchReceipt(mint,{data:[launch,transaction(3,99,2)]},at,notCalled).kind,'unavailable');
 assert.equal(buildLiveLaunchReceipt(mint,{data:[launch,transaction(3,101,2,[initialize])]},at,notCalled).kind,'no-anchor');
});

test('the existing production Solana decoder verifies a buy and a later sale from the same mint',()=>{
 const swap=(n,slot,tag,before,after)=>{
  const tx=transaction(n,slot,1,[{programId:PUMP_PROGRAM,
   accounts:[second,second,mint,second,second,second,wallet], data:encode58(Uint8Array.from(tag))}]);
  tx.transaction.message.accountKeys=[{pubkey:wallet,signer:true},{pubkey:mint,signer:false}];
  tx.meta.preTokenBalances=[{accountIndex:2,mint,owner:wallet,uiTokenAmount:{amount:String(before),decimals:0}}];
  tx.meta.postTokenBalances=[{accountIndex:2,mint,owner:wallet,uiTokenAmount:{amount:String(after),decimals:0}}];
  tx.meta.preBalances=[2e9,0];
  tx.meta.postBalances=[before<after?1e9:3e9,0];
  return tx;
 };
 const buy=swap(2,102,[102,6,61,18,1,218,235,234],0,100);
 const sell=swap(3,125,[51,230,133,164,1,127,131,173],100,50);
 const out=buildLiveLaunchReceipt(mint,{data:[launch,buy,sell]},at);
 assert.equal(out.kind,'receipt');
 assert.equal(out.count,1);
 assert.equal(out.laterSales,1);
 assert.equal(out.buyers[0].laterSale.signature,sig(3));
 assert.deepEqual(out.tokenFlow,{
  decimals:0,opening:{ units:'100', measured:1, events:1 },
  sales:{ units:'50', measured:1, events:1 },other:{ units:'0', measured:0, events:0 },
 });
});

test('historical mint creation remains usable evidence without being called recent',()=>{
 const result=buildLiveLaunchReceipt(mint,{data:[launch]},at+8*86400000,()=>({events:[]}));
 assert.equal(result.kind,'receipt');
 assert.equal(result.launch.signature,sig(0));
 assert.equal(result.createdAt,new Date(created*1000).toISOString());
 assert.equal(result.openingBuys,0);
 assert.deepEqual(result.slotBuys, Array(12).fill(0));
 const partial = buildLiveLaunchReceipt(mint, { data: [launch], paginationToken: 'next' }, at + 8 * 86400000, () => ({ events: [] }));
 assert.equal(partial.slotBuys, null);
});

test('slot bars count unique buyers in the first 12 slots and ignore a later slot', () => {
  const bars = launchSlotBars([
    { side: 'buy', slot: 100, wallet: 'a' },
    { side: 'buy', slot: 100, wallet: 'a' },
    { side: 'buy', slot: 103, wallet: 'b' },
    { side: 'buy', slot: 112, wallet: 'c' },
  ], 100);
  assert.equal(bars.length, 12);
  assert.equal(bars[0], 1);
  assert.equal(bars[3], 1);
  assert.equal(bars[11], 0);
});

test('coordinated non-creator buys in the three slots after creation keep transaction links', () => {
  const birth = transaction(0, 100, 4);
  birth.meta.innerInstructions = [{ instructions: [initialize] }];
  birth.transaction.message.accountKeys = [{ pubkey: wallet, signer: true }];
  const other = '11111111111111111111111111111111';
  const records = [birth, transaction(2, 100, 5), transaction(3, 101, 1), transaction(4, 103, 1)];
  const events = [
    row(2, 100, 5, 'buy', { wallet: second }),
    row(3, 101, 1, 'buy', { wallet: second }),
    row(4, 103, 1, 'buy', { wallet: other }),
  ];
  const result = buildLiveLaunchReceipt(mint, { data: records }, at, () => ({ events }));
  assert.equal(result.creator, wallet);
  assert.equal(result.earlyBundle.slots, 3);
  assert.equal(result.earlyBundle.buys.length, 2);
  assert.deepEqual(result.earlyBundle.buys.map(buy => buy.signature), [sig(2), sig(4)]);
  const unnamed = transaction(0, 100, 4);
  unnamed.meta.innerInstructions = [{ instructions: [initialize] }];
  const hidden = buildLiveLaunchReceipt(mint, { data: [unnamed, transaction(3, 101, 1)] }, at, () => ({ events: [row(3, 101, 1, 'buy', { wallet: second })] }));
  assert.equal(hidden.creator, null);
  assert.equal(hidden.earlyBundle, null);
  assert.deepEqual(creatorBalance({ context: { slot: 9 }, value: [
    { account: { data: { parsed: { info: { tokenAmount: { amount: '3', decimals: 0 } } } } } },
    { account: { data: { parsed: { info: { tokenAmount: { amount: '4', decimals: 0 } } } } } },
  ] }), { amount: '7', decimals: 0, slot: 9 });
  assert.equal(creatorBalance({ context: { slot: 9 }, value: [{ account: { data: { parsed: { info: { tokenAmount: { amount: 'x', decimals: 0 } } } } } }] }), null);
});

test('a buy bundled in the creation slot counts only when it is ordered after the mint', () => {
  const before = transaction(1, 100, 2);
  const birth = transaction(0, 100, 4);
  birth.meta.innerInstructions = [{ instructions: [initialize] }];
  birth.transaction.message.accountKeys = [{ pubkey: wallet, signer: true }];
  const bundled = transaction(2, 100, 6);
  const other = '11111111111111111111111111111111';
  const events = [
    row(1, 100, 2, 'buy', { wallet: other }),
    row(2, 100, 6, 'buy', { wallet: second }),
    row(0, 100, 4, 'buy', { wallet: second }),
  ];
  const result = buildLiveLaunchReceipt(mint, { data: [before, birth, bundled] }, at, () => ({ events }));
  assert.deepEqual(result.earlyBundle.buys.map(buy => buy.signature), [sig(2)]);
  assert.equal(result.earlyBundle.buys[0].slot, 100);
});

test('missing launch anchor still exposes finalized exact-mint references, not trades',()=>{
 const touch=transaction(2,90,1);
 touch.meta.postTokenBalances=[{mint,accountIndex:2}];
 const unrelated=transaction(3,91,1);
 unrelated.meta.postTokenBalances=[{mint:wallet,accountIndex:2}];
 assert.deepEqual(buildLiveLaunchReceipt(mint,{data:[touch,unrelated]},at,()=>assert.fail('not a launch')),{
   kind:'no-anchor',transactionsRead:2,exactMintTouches:1,references:[{signature:sig(2),slot:90}],
 });
});

test('wrapped SOL has no launch transaction and the page hides that block', () => {
  assert.equal(nativeMintReceipt(mint), null);
  assert.deepEqual(nativeMintReceipt(NATIVE_SOL_MINT), { status: 'native', reason: 'no launch record for native SOL' });
  const route = readFileSync(new URL('../app/api/live-launch-receipt/route.ts', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../components/live-launch-receipt.tsx', import.meta.url), 'utf8');
  assert.match(route, /if \(native\) return Response\.json\(native, \{ status: 200, headers \}\)/);
  assert.match(page, /status === 'native'/);
  assert.match(page, /if \(native\) return null/);
});
