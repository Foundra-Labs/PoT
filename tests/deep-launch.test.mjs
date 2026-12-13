import test from 'node:test';
import assert from 'node:assert/strict';
import {startHistory,addHistoryPage,publicHistory,collectBuyers,fundingEdge,walletCredits,largestCredit,openingBuyerPayments,nativeSol} from '../lib/proof/deep-launch.ts';
import {publicPostAction} from '../lib/proof/workspace-gate.mjs';
const state=()=>startHistory('mint',100,'creation','Name','TEST');
const event=(wallet,slot,side,overrides={})=>({wallet,slot,side,index:null,status:'observed',mint:'mint',signature:wallet+slot+side,
  time:'2026-10-01T00:00:00Z',amount:2,...overrides});
const tx=(sig,slot)=>({slot,blockTime:10,transaction:{message:{},signatures:[sig]},meta:{err:null}});
test('opening buyers include singletons, aggregate their buys and require a later observed sale',()=>{
  const s=state();
  collectBuyers(s,[event('alice',100,'buy'),event('alice',100,'sell'),event('bob',124,'buy'),event('late',125,'buy'),
    event('other',111,'buy',{mint:'wrong'}),event('inferred',115,'buy',{status:'inferred'}),event('alice',102,'buy'),
    event('alice',300,'sell'),event('bob',124,'sell',{index:3}),event('bob',126,'sell',{status:'inferred'})]);
  assert.deepEqual(s.buyers.map(b=>b.wallet),['alice','bob']);
  assert.equal(s.buyers[0].bought,4);assert.equal(s.buyers[0].sale.slot,300);assert.equal(s.buyers[1].sale,undefined);
});
test('deep history resumes at its cursor, deduplicates overlapping pages and accounts for unusable rows',()=>{
  const s=state();let decoded=[];
  const decode=rows=>{decoded.push(...rows.map(r=>r.signature));return [];};
  addHistoryPage(s,[tx('first',100),tx('second',102)],'p2',decode,2);
  addHistoryPage(s,[tx('second',102),{meta:{err:'failed'}}],'p3',decode,2);
  addHistoryPage(s,[tx('last',105)],null,decode,2);
  assert.deepEqual(decoded,['first','second','last']);assert.equal(s.duplicates,1);assert.equal(s.excluded,1);
  assert.equal(s.fetched,5);assert.equal(s.status,'exhausted');assert.equal(s.decoded,3);
  assert.equal('cursor' in publicHistory(s),false);assert.equal('seen' in publicHistory(s),false);
});
test('unreliable pagination and the hard limit never claim the end of history',()=>{
  const s=state();addHistoryPage(s,[tx('a',100)],'stuck',()=>[],1);
  addHistoryPage(s,[tx('b',101)],'stuck',()=>[],1);assert.equal(s.status,'stalled');
  const full=state();addHistoryPage(full,[tx('a',100)],null,()=>[],1);assert.equal(full.status,'stalled');
  const capped=state();capped.fetched=1999;addHistoryPage(capped,[tx('z',200),tx('zz',203)],'more',()=>[],2);
  assert.equal(capped.status,'limit');assert.equal(capped.decoded,1);assert.equal(capped.fetched,2000);
});
test('a funding hop must match the index, signer, recipient, amount, native program, order and time window',()=>{
  const candidate={signature:'proof',slot:99,type:'transfer',confirmationStatus:'finalized',mint:nativeSol,decimals:9,
    fromUserAccount:'source',toUserAccount:'alice',instructionIdx:0,amount:'300'};
  const credit={...tx('proof',99),blockTime:90000,transaction:{signatures:['proof'],message:{accountKeys:[{pubkey:'source',signer:true}],
    instructions:[{programId:'11111111111111111111111111111111',parsed:{type:'transfer',info:{source:'source',destination:'alice',lamports:300}}}]}}};
  const cut={slot:100,time:90050};
  assert.equal(fundingEdge(credit,candidate,'alice',cut).lamports,300);
  for(const diff of [{signature:'other'},{mint:'wrapped'},{amount:'399'},{slot:101},{innerInstructionIdx:1},{confirmationStatus:'confirmed'},{toUserAccount:'bob'}])
    assert.equal(fundingEdge(credit,{...candidate,...diff},'alice',cut),null);
  assert.equal(fundingEdge(credit,candidate,'alice',{...cut,slot:99}),null);
  assert.equal(fundingEdge(credit,candidate,'alice',{...cut,time:200000}),null);
  const unsigned=structuredClone(credit);unsigned.transaction.message.accountKeys[0].signer=false;
  assert.equal(fundingEdge(unsigned,candidate,'alice',cut),null);
  assert.equal(publicPostAction('case-action','launch-path'),true);
  assert.equal(publicPostAction('case-action','funding'),false);
});


test('full wallet receipts recover a signed inner native payment and exclude program-owned sources',()=>{
  const transfer={programId:'11111111111111111111111111111111',parsed:{type:'transfer',info:{source:'sender',destination:'buyer',lamports:12000000}}};
  const record={...tx('pay',150),transaction:{signatures:['pay'],message:{accountKeys:[{pubkey:'sender',signer:true}],instructions:[]}},
    meta:{err:null,innerInstructions:[{index:0,instructions:[transfer]}]}};
  const cut={slot:160,time:20};
  assert.equal(walletCredits(record,'buyer',cut)[0].lamports,12000000);
  assert.deepEqual(walletCredits(record,'someone-else',cut),[]);
  assert.deepEqual(walletCredits(record,'buyer',{slot:150,time:20}),[]);
  record.transaction.message.accountKeys[0].signer=false;
  assert.deepEqual(walletCredits(record,'buyer',cut),[]);
});

test('a tiny recent payment does not displace a larger signed credit in the sample',()=>{
  const dust={lamports:5262,slot:90,signature:'a'},fund={lamports:1000000000,slot:40,signature:'b'};
  assert.equal(largestCredit([dust,fund]),fund);assert.equal(largestCredit([]),null);
});

test('buyer-to-buyer findings link the direct earlier payment and both signed opening buys',()=>{
  const s=state();
  collectBuyers(s,[event('sender',100,'buy'),event('receiver',101,'buy'),event('third',102,'buy')]);
  const payment={sender:'sender',recipient:'receiver',slot:99,lamports:22000,signature:'signed-payment'};
  s.paths.receiver={wallet:'receiver',edges:[payment]};
  s.paths.third={wallet:'third',edges:[{...payment,sender:'unrelated',recipient:'third'},payment]};
  assert.deepEqual(openingBuyerPayments(s).map(r=>[r.edge.signature,r.senderBuy,r.recipientBuy]),[['signed-payment','sender100buy','receiver101buy']]);
  s.paths.receiver.edges[0]={...payment,slot:101};assert.deepEqual(openingBuyerPayments(s),[]);
});
