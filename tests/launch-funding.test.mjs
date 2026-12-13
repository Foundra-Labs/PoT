import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunchFunding, findLaunchBuyer, launchReceiptAccessMs, loadLaunchFunding } from '../lib/proof/launch-funding.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const mint='As3rxG4S3zAfWiKfxdJmZNP2YERkif94yio9MZ7Jpump', wallet='JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const sender='SysvarRent111111111111111111111111111111111';
const at=Date.UTC(2026,11,3), sec=at/1000-300;
const sig=n=>String(n).repeat(87);
const system='11111111111111111111111111111111';
const buy={ signature:sig(1), slot:1234, time:new Date(sec*1000).toISOString() };
const sample={kind:'receipt',mint,checkedAt:new Date(at).toISOString(),buyers:[{wallet,buy}]};
const tx=(n,slot,lamports,signer=true,extra={})=>({slot,blockTime:sec-60,meta:{err:null},transaction:{
 signatures:[sig(n)],message:{accountKeys:[{pubkey:sender,signer},{pubkey:wallet,signer:false}],
 instructions:[{programId:system,parsed:{type:'transfer',info:{source:sender,destination:wallet,lamports,...extra}}}]}}});

test('only a current server launch receipt authorizes its exact buyer',()=>{
 assert.deepEqual(findLaunchBuyer(sample,mint,wallet,at),{wallet,buy});
 assert.equal(findLaunchBuyer(sample,mint,sender,at),null);
 assert.equal(findLaunchBuyer(sample,sender,wallet,at),null);
 assert.equal(findLaunchBuyer(sample,mint,wallet,at+launchReceiptAccessMs),null);
 assert.equal(findLaunchBuyer({...sample,buyers:[{wallet,buy:{...buy,time:'bad'}}]},mint,wallet,at),null);
});

test('largest inbound signed SOL transfer retains exact units and both receipts',()=>{
 const records=[tx(2,1200,100),tx(3,1199,'9007199254740995'),tx(4,1198,50000,false),tx(5,1197,'18446744073709551616'),
  tx(6,1196,8000,true,{destination:sender})];
 const result=buildLaunchFunding(mint,{wallet,buy},{data:records,paginationToken:'id'},at);
 assert.equal(result.kind,'funding');
 assert.equal(result.wallet,wallet);
 assert.equal(result.payment.sender,sender);
 assert.equal(result.payment.signature,sig(3));
 assert.equal(result.payment.lamports,'9007199254740995');
 assert.equal(result.buy.signature,sig(1));
 assert.equal(result.moreTransactions,true);
 assert.equal(result.transactionsRead,5);
});

test('ambiguous, failed, same-slot and out-of-window inputs cannot imply no funding',()=>{
 const valid=tx(2,1200,100);
 for(const data of [[valid,valid],[tx(2,buy.slot,100)],
  [{...valid,meta:{err:{some:'error'}}}],[{...valid,blockTime:sec-86401}],
  [{...valid,blockTime:sec+1}],[{...valid,slot:0}]]) {
  assert.equal(buildLaunchFunding(mint,{wallet,buy},{data},at).kind,'unavailable');
 }
 const result=buildLaunchFunding(mint,{wallet,buy},{data:[tx(2,1200,100,false)]},at);
 assert.equal(result.kind,'funding');
 assert.equal(result.payment,null);
});

test('unrelated programs and unsigned or inner-only movements do not count',()=>{
 const record=tx(2,1200,100);
 const old=record.transaction.message.instructions[0];
 record.transaction.message.instructions=[{...old,programId:mint}];
 record.meta.innerInstructions=[{instructions:[old]}];
 const observation=buildLaunchFunding(mint,{wallet,buy},{data:[record]},at);
 assert.equal(observation.payment,null);
});

test('funding work shares one reservation and expires without replaying stale evidence',async t=>{
 const db=sqliteAdapter(); t.after(()=>db.database.close());
 const store=new EvidenceStore(db);
 let current=at, reservations=0, finish, started;
 const active=new Promise(resolve=>{started=resolve;});
 const reserve=async()=>{reservations++;};
 const get=()=>current;
 const result={kind:'funding',payment:null,checkedAt:new Date(at).toISOString()};
 const a=loadLaunchFunding(store,mint,{wallet,buy},reserve,()=>{started();return new Promise(resolve=>{finish=resolve;});},get);
 await active;
 assert.equal((await loadLaunchFunding(store,mint,{wallet,buy},reserve,()=>assert.fail('duplicate'),get)).kind,'busy');
 finish(result);
 assert.deepEqual(await a,result);
 assert.deepEqual(await loadLaunchFunding(store,mint,{wallet,buy},reserve,()=>assert.fail('cache missed'),get),result);
 assert.equal(reservations,1);
 current+=launchReceiptAccessMs;
 assert.deepEqual(await loadLaunchFunding(store,mint,{wallet,buy},reserve,()=>({kind:'unavailable'}),get),{kind:'unavailable'});
 assert.equal(reservations,2);
});
