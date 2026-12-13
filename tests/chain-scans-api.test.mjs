import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { encode58 } from '../lib/proof/core.mjs';

const wallet = 'So11111111111111111111111111111111111111112';
const treasury = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const origin = 'https://proof.example.test';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  export const env = { POT_SCAN_PRICE_LAMPORTS: '5000000', POT_INTRO_SCAN:'1', POT_RATE_SALT:'rate-salt-value-16' };
  export const fixture = { store:null, actor:null, treasury:'${treasury}', feeds:{}, rankedFeeds:{}, transactions:{}, signatures:{}, reads:[] };
  export function getStore() { return fixture.store; }
  export function settings() { return { tokenMint:'', receivingWallet:fixture.treasury }; }
  export async function walletActor() { return fixture.actor; }
  export function sameOrigin(request) {
    if (request.headers.get('origin') !== new URL(request.url).origin) throw Object.assign(Error('Request origin does not match this app.'),{status:403});
  }
  export const setupNetworks = {solana:'Solana',bsc:'BNB Chain',robinhood:'Robinhood'};
  export async function tokenScanner(chain) { if(!fixture.rankedFeeds[chain])throw Error('missing fixture');return fixture.rankedFeeds[chain]; }
  export async function newlyBonded() { return feed('solana'); }
  export async function newPoolSetups(chain) { return feed(chain); }
  function feed(chain) { if (fixture.feeds[chain] instanceof Error) throw fixture.feeds[chain]; return fixture.feeds[chain]; }
  export async function rpc(method,params,options) {
    fixture.reads.push({method,params,options});
    if(method==='getLatestBlockhash')return {value:{blockhash:'${wallet}'}};
    if(method==='getTransaction'){const value=fixture.transactions[params[0]];if(value instanceof Error)throw value;return value || null;}
    if(method==='getSignaturesForAddress'){const value=fixture.signatures[params[0]];if(value instanceof Error)throw value;return value || [];}
    throw Error('Unexpected fixture RPC');
  }
  export async function markets() { return null; }
  export async function scannerHolderTier(){return {tier:{name:'Community',usd:0,days:0,daily:0,width:1},note:'prelaunch',priceUsd:null};}
`);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (['cloudflare:workers', './runtime', './wallet-live', '@/lib/proof/runtime', '@/lib/proof/wallet-live', '@/lib/proof/accounts', '@/lib/proof/access', '@/lib/proof/newly-bonded','@/lib/proof/token-scanner','@/lib/proof/scanner-entitlements'].includes(specifier)) {
    return {url:fixtureUrl,shortCircuit:true};
  }
  if (specifier.startsWith('@/lib/proof/')) {
    let file=specifier.slice('@/'.length);
    if (!file.endsWith('.mjs')) file += '.ts';
    return {url:new URL('../'+file,import.meta.url).href,shortCircuit:true};
  }
  return next(specifier, context);
} });
const route = await import('../app/api/chain-scans/route.ts');
const {fixture,env} = await import(fixtureUrl);
hooks.deregister();

function database(t) {
  const db=sqliteAdapter();
  db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL)');
  fixture.store=new EvidenceStore(db);
  fixture.actor={address:wallet,account:{id:'account-a'},admin:false};
  fixture.treasury=treasury; fixture.rankedFeeds={};fixture.transactions={}; fixture.signatures={}; fixture.reads=[];
  env.POT_SCAN_PRICE_LAMPORTS='5000000';env.POT_INTRO_SCAN='1';
  const now=Math.floor(Date.now()/1000);
  fixture.feeds=Object.fromEntries(['solana','bsc','robinhood'].map(chain=>[chain,{checkedAt:now,
    ...(chain==='solana'?{sourceAsOf:now}:{}),tokens:[{mint:chain+'-mint',pool:chain+'-pool',rank:{score:80}}]}]));
  t.after(()=>db.database.close());
  return fixture.store;
}
const post = (body,site=origin)=>new Request(origin+'/api/chain-scans',{method:'POST',headers:{origin:site,'content-type':'application/json','cf-connecting-ip':'192.0.2.22'},body:JSON.stringify(body)});
const requestScan = (changes={})=>({action:'scan',id:crypto.randomUUID(),chains:['solana'],maxCredits:0,...changes});
async function response(body) { const res=await route.POST(post(body)); return {status:res.status,data:await res.json()}; }
async function summary() { return (await route.GET(new Request(origin+'/api/chain-scans',{headers:{'cf-connecting-ip':'192.0.2.22'}}))).json(); }
function paidTransaction(order,signature) {
  return {meta:{err:null,preBalances:[1_000_000_000,0,0],postBalances:[1_000_000_000-order.lamports-5000,order.lamports,0]},
    transaction:{signatures:[signature],message:{accountKeys:[{pubkey:wallet,signer:true},{pubkey:treasury},{pubkey:order.reference}],instructions:[
      {programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'POT-ORDER:'+order.reference},
      {programId:'11111111111111111111111111111111',parsed:{type:'transfer',info:{source:wallet,destination:treasury,lamports:order.lamports}}},
    ]}}};
}

test('scan API enforces sign-in and origin before charging or creating an order',async t=>{
  const store=database(t);
  fixture.actor=null;
  assert.equal((await response(requestScan())).status,401);
  fixture.actor={address:wallet,account:{id:'account-a'},admin:false};
  assert.equal((await route.POST(post({action:'checkout',plan:'single'},'https://foreign.test'))).status,403);
  assert.equal((await store.first('SELECT COUNT(*) n FROM system_state')).n,0);
  fixture.treasury='';
  assert.equal((await response({action:'checkout',plan:'single'})).status,409);
  assert.equal((await summary()).payment,null);
});

test('real route spends the free scan once, binds replay terms and charges a paid retry only once',async t=>{
  const store=database(t),free=requestScan();
  assert.equal((await response(free)).data.cost,0);
  assert.equal((await summary()).free,false);
  assert.equal((await response(requestScan())).status,402);
  await store.putState('scan-credit:account-a:fixture-receipt',3);
  const paid=requestScan({maxCredits:1});
  const first=await response(paid),replay=await response(paid);
  assert.equal(first.data.cost,1); assert.equal(first.data.paid,2);
  assert.equal(replay.data.replayed,true); assert.equal(replay.data.paid,2);
  assert.deepEqual(replay.data.results,first.data.results);
  assert.equal((await response({...paid,maxCredits:2})).status,409);
  fixture.actor={address:wallet,account:{id:'account-b'},admin:false};
  const isolated=await response({...paid,maxCredits:1});
  assert.equal(isolated.status,200); assert.equal(isolated.data.cost,0); assert.equal(isolated.data.replayed,undefined);
});

test('empty, unavailable, stale and future-dated feeds preserve paid and introductory allowances',async t=>{
  database(t);
  const fresh=fixture.feeds.solana;
  for (const feed of [{...fresh,tokens:[]},Error('provider unavailable'),{...fresh,checkedAt:Math.floor(Date.now()/1000)-181},{...fresh,checkedAt:Math.floor(Date.now()/1000)+3600}]) {
    fixture.feeds.solana=feed;
    const view=await response(requestScan());
    assert.equal(view.status,200);
    assert.equal(view.data.cost,0);
    assert.equal(view.data.free,true);
    assert.equal(view.data.paid,0);
    assert.ok(view.data.results[0].error);
  }
});

test('stale, unknown and future Solana source watermarks spend no credits or allowances despite a fresh retrieval',async t=>{
  const now=Math.floor(Date.now()/1000);
  t.mock.method(Date,'now',()=>now*1000);
  for(const allowance of ['introductory','paid','monthly']){
    const store=database(t),fresh=fixture.feeds.solana;
    await store.putState('scan-credit:account-a:fixture-receipt',3);
    if(allowance!=='introductory')await store.putState('chain-scan:account-a',{freeUsed:true,day:'',used:0,spent:0});
    if(allowance==='monthly')await store.putState('scan-month:account-a:fixture-receipt',(now+86400)*1000);
    for(const sourceAsOf of [now-121,undefined,null,0,NaN,Infinity,now+31]){
      fixture.feeds.solana={...fresh,sourceAsOf};
      const view=await response(requestScan({maxCredits:1}));
      assert.equal(view.status,200);
      assert.equal(view.data.cost,0,`${allowance} must not charge for source ${sourceAsOf}`);
      assert.equal(view.data.paid,3);
      assert.equal(view.data.free,allowance==='introductory');
      assert.equal(view.data.remaining,allowance==='monthly'?30:0);
      assert.match(view.data.results[0].error,/market data is unavailable.*No credit used/);
      assert.deepEqual(view.data.results[0].tokens,[]);
    }
  }
});

test('valid Solana source watermark boundaries are retained and each successful paid scan is charged once',async t=>{
  const now=Math.floor(Date.now()/1000);
  t.mock.method(Date,'now',()=>now*1000);
  const store=database(t),fresh=fixture.feeds.solana;
  await store.putState('chain-scan:account-a',{freeUsed:true,day:'',used:0,spent:0});
  await store.putState('scan-credit:account-a:fixture-receipt',3);
  let remaining=3;
  for(const sourceAsOf of [now-120,now,now+30]){
    fixture.feeds.solana={...fresh,sourceAsOf};
    const request=requestScan({maxCredits:1}),first=await response(request),replay=await response(request);
    assert.equal(first.status,200);
    assert.equal(first.data.cost,1);
    assert.equal(first.data.paid,--remaining);
    assert.equal(first.data.results[0].sourceAsOf,sourceAsOf);
    assert.equal(first.data.results[0].error,undefined);
    assert.equal(replay.data.replayed,true);
    assert.equal(replay.data.paid,remaining);
    assert.deepEqual(replay.data.results,first.data.results);
  }
});

test('retired chains cannot start or debit new scans; their completed reports remain reopenable',async t=>{
  const store=database(t);
  await store.putState('chain-scan:account-a',{freeUsed:true,day:'',used:0,spent:0});
  await store.putState('scan-credit:account-a:fixture-receipt',3);
  for(const chains of [['bsc'],['robinhood'],['solana','bsc']]){
    const req=requestScan({chains,maxCredits:2});
    const view=await response(req);
    assert.equal(view.status,410);
    assert.match(view.data.error,/Solana only/);
    assert.equal(await store.getState('chain-scan-job:account-a:'+req.id),null);
  }
  const id=crypto.randomUUID();
  const results=[{chain:'bsc',tokens:[{mint:'historical-mint'}]}];
  await store.putState('chain-scan-job:account-a:'+id,{id,status:'completed',cost:1,debit:1,results,terms:{chains:['bsc']}});
  const reopened=await response({action:'reopen',id});
  assert.equal(reopened.status,200);assert.equal(reopened.data.replayed,true);
  assert.deepEqual(reopened.data.results,results);
  assert.equal(reopened.data.paid,2);
});

test('checkout reconciliation verifies the invoice, credits it once and never makes a write RPC',async t=>{
  const store=database(t);
  const created=await response({action:'checkout',plan:'single'}),order=created.data.order;
  assert.equal(created.status,200); assert.equal(order.lamports,15_000_000);
  assert.equal((await response({action:'checkout',plan:'single'})).data.order.reference,order.reference);
  fixture.signatures[order.reference]=[{signature:'fixture-payment',err:null}];
  const tx=paidTransaction(order,'fixture-payment'); fixture.transactions['fixture-payment']=tx;
  tx.transaction.message.instructions[0].parsed='POT-ORDER:another-invoice';
  assert.equal((await response({action:'payment-status'})).data.pending,true);
  assert.equal((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-credit:%'")).n,0);
  tx.transaction.message.instructions[0].parsed='POT-ORDER:'+order.reference;
  const settled=await response({action:'payment-status'});
  assert.equal(settled.data.paid,3); assert.deepEqual(settled.data.orders,[]);
  assert.equal((await response({action:'payment-status'})).data.paid,3);
  assert.ok(fixture.reads.every(call=>['getTransaction','getSignaturesForAddress'].includes(call.method)));
  assert.ok(fixture.reads.every(call=>call.params[1].commitment==='finalized'));
});

test('monthly checkout activates and extends only the paying account once per unique receipt',async t=>{
  database(t);
  const firstOrder=(await response({action:'checkout',plan:'monthly'})).data.order;
  fixture.signatures[firstOrder.reference]=[{signature:'monthly-one',err:null}];
  fixture.transactions['monthly-one']=paidTransaction(firstOrder,'monthly-one');
  const first=(await response({action:'payment-status'})).data;
  assert.equal(first.tier.name,'Monthly Premium'); assert.equal(first.remaining,30);
  assert.equal((await response({action:'payment-status'})).data.expires,first.expires);
  const secondOrder=(await response({action:'checkout',plan:'monthly'})).data.order;
  assert.notEqual(secondOrder.reference,firstOrder.reference);
  fixture.signatures[secondOrder.reference]=[{signature:'monthly-two',err:null}];
  fixture.transactions['monthly-two']=paidTransaction(secondOrder,'monthly-two');
  assert.equal((await response({action:'payment-status'})).data.expires,first.expires+30*86400000);
  fixture.actor={address:wallet,account:{id:'account-b'},admin:false};
  assert.equal((await summary()).tier.name,'Community');
});

test('pending payment checks retain the full allowance summary and never claim confirmation without a receipt',async t=>{
  database(t);
  const empty=(await response({action:'payment-status'})).data;
  assert.equal(empty.settled,false);assert.equal(empty.pending,false);
  assert.equal(empty.paymentCheck.status,'no-pending');
  assert.equal(empty.tier.name,'Community');
  const order=(await response({action:'checkout',plan:'single'})).data.order;
  const pending=(await response({action:'payment-status'})).data;
  assert.equal(pending.pending,true);assert.equal(pending.settled,false);
  assert.equal(pending.paymentCheck.status,'pending');
  assert.equal(pending.free,true);assert.equal(pending.paid,0);
  assert.equal(pending.orders[0].reference,order.reference);
  fixture.signatures[order.reference]=Error('RPC unavailable');
  const unavailable=(await response({action:'payment-status'})).data;
  assert.equal(unavailable.paymentCheck.status,'unavailable');
  assert.equal(unavailable.free,true);assert.equal(unavailable.orders.length,1);
});

test('one unavailable recent receipt does not block a later valid payment within the same bounded check',async t=>{
  database(t);
  const order=(await response({action:'checkout',plan:'single'})).data.order;
  fixture.signatures[order.reference]=[{signature:'unavailable',err:null},{signature:'paid-later',err:null}];
  fixture.transactions.unavailable=Error('Receipt not available');
  fixture.transactions['paid-later']=paidTransaction(order,'paid-later');
  const view=await response({action:'payment-status'});
  assert.equal(view.status,200);assert.equal(view.data.paid,3);
  assert.equal(view.data.paymentCheck.status,'confirmed');
  assert.ok(fixture.reads.every(read=>read.options.signal instanceof AbortSignal));
  assert.ok(fixture.reads.every(read=>read.options.timeoutMs===3500));
});

test('exact signature recovers a buried invoice with its original treasury and price after checkout configuration changes',async t=>{
  const store=database(t);
  const order=(await response({action:'checkout',plan:'single'})).data.order;
  const signature=encode58(new Uint8Array(64).fill(7));
  fixture.transactions[signature]=paidTransaction(order,signature);
  fixture.signatures[order.reference]=Array.from({length:12},(_,index)=>({signature:'unrelated-'+index,err:null}));
  fixture.treasury='';env.POT_SCAN_PRICE_LAMPORTS='9000000';
  const view=await response({action:'payment-status',signature});
  assert.equal(view.status,200);assert.equal(view.data.payment,null);
  assert.equal(view.data.paid,3);assert.equal(view.data.settled,true);assert.equal(view.data.pending,false);
  assert.deepEqual(fixture.reads.map(read=>read.method),['getTransaction']);
  assert.equal((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-credit:%'")).n,1);
  const retry=await response({action:'payment-status',signature});
  assert.equal(retry.status,200);assert.equal(retry.data.paid,3);assert.equal(retry.data.settled,true);
  assert.equal(fixture.reads.length,1,'already credited recovery never fetches or credits twice');
});

test('receipt hints settle only the exact finalized invoice and never twice',async t=>{
  const store=database(t);
  const single=(await response({action:'checkout',plan:'single'})).data.order;
  const monthly=(await response({action:'checkout',plan:'monthly'})).data.order;
  assert.equal(single.wallet,wallet);assert.equal(single.treasury,treasury);
  const signature=encode58(new Uint8Array(64).fill(9));
  const monthSignature=encode58(new Uint8Array(64).fill(11));
  const creditKey='scan-credit:account-a:'+signature;
  const credits=async()=>Number((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-credit:%'")).n);
  const months=async()=>Number((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-month:%'")).n);

  fixture.transactions[signature]=paidTransaction(single,signature);
  fixture.signatures[single.reference]=[{signature:'buried-payment',err:null}];
  fixture.reads=[];
  const settled=await response({action:'payment-status',receiptHints:[{reference:single.reference,signature}]});
  assert.equal(settled.status,200);
  assert.equal(settled.data.settled,true);
  assert.equal(settled.data.paid,3);
  assert.equal(settled.data.expires,0);
  assert.deepEqual(settled.data.orders.map(order=>order.reference),[monthly.reference]);
  const direct=fixture.reads.filter(read=>read.method==='getTransaction');
  assert.deepEqual(direct.map(read=>read.params[0]),[signature]);
  assert.equal(direct[0].params[1].commitment,'finalized');
  assert.equal(direct[0].params[1].encoding,'jsonParsed');
  assert.equal(direct[0].params[1].maxSupportedTransactionVersion,1);
  assert.equal(fixture.reads.some(read=>read.method==='getSignaturesForAddress'&&read.params[0]===single.reference),false);
  assert.equal(await credits(),1);
  assert.equal(Number((await store.first('SELECT value_json FROM system_state WHERE key=?',creditKey)).value_json),3);

  fixture.reads=[];
  const replay=await response({action:'payment-status',receiptHints:[{reference:single.reference,signature}]});
  assert.equal(replay.status,200);
  assert.equal(replay.data.paid,3);
  assert.equal(replay.data.expires,0);
  assert.equal(replay.data.settled,false);
  assert.deepEqual(replay.data.orders.map(order=>order.reference),[monthly.reference]);
  assert.equal(replay.data.paymentCheck.status,'pending');
  assert.equal(fixture.reads.some(read=>read.params[0]===signature),false);
  assert.equal(await credits(),1);

  fixture.transactions[monthSignature]=paidTransaction(monthly,monthSignature);
  fixture.reads=[];
  const pass=await response({action:'payment-status',receiptHints:[{reference:monthly.reference,signature:monthSignature}]});
  assert.equal(pass.data.settled,true);
  assert.equal(pass.data.paid,3);
  assert.equal(pass.data.pending,false);
  assert.equal(pass.data.tier.name,'Monthly Premium');
  const expires=pass.data.expires;
  assert.equal((await response({action:'payment-status',receiptHints:[{reference:monthly.reference,signature:monthSignature}]})).data.expires,expires);
  assert.equal(await months(),1);
  assert.equal(await credits(),1);

  const replacement=(await response({action:'checkout',plan:'single'})).data.order;
  assert.notEqual(replacement.reference,single.reference);
  fixture.reads=[];
  const reused=await response({action:'payment-status',receiptHints:[{reference:replacement.reference,signature}]});
  assert.equal(reused.data.settled,false);
  assert.equal(reused.data.paid,3);
  assert.equal(reused.data.paymentCheck.status,'pending');
  assert.equal(reused.data.orders[0].reference,replacement.reference);
  assert.equal(await credits(),1);
  assert.equal(fixture.reads.some(read=>read.method==='getTransaction'&&read.params[0]===signature&&read.params[1].commitment==='finalized'),true);
});

test('receipt hints reject the wrong wallet, invoice, duplicate and unavailable receipt without crediting',async t=>{
  const store=database(t);
  const single=(await response({action:'checkout',plan:'single'})).data.order;
  const monthly=(await response({action:'checkout',plan:'monthly'})).data.order;
  const signature=encode58(new Uint8Array(64).fill(12));
  const other=encode58(new Uint8Array(64).fill(13));
  const wrongWallet=encode58(new Uint8Array(32).fill(14));
  const rows=async()=>Number((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-credit:%' OR key LIKE 'scan-month:%'")).n);
  const open=data=>data.orders.map(order=>order.reference).sort();
  const unchanged=async view=>{
    assert.equal(view.status,200);
    assert.equal(view.data.settled,false);
    assert.equal(view.data.paid,0);
    assert.equal(view.data.expires,0);
    assert.deepEqual(open(view.data),[monthly.reference,single.reference].sort());
    assert.equal(await rows(),0);
    assert.doesNotMatch(view.data.paymentCheck.message,/pay again|approve|start another|new payment/i);
  };

  fixture.transactions[signature]=paidTransaction(single,signature);
  fixture.reads=[];
  await unchanged(await response({action:'payment-status',receiptHints:[{reference:encode58(new Uint8Array(32).fill(4)),signature}]}));
  assert.equal(fixture.reads.some(read=>read.method==='getTransaction'),false);
  assert.ok(fixture.reads.every(read=>read.method==='getSignaturesForAddress'&&read.params[1].commitment==='finalized'));

  const wrongSigner=paidTransaction(single,signature);
  wrongSigner.transaction.message.accountKeys[0]={pubkey:wrongWallet,signer:true};
  wrongSigner.transaction.message.instructions[1].parsed.info.source=wrongWallet;
  fixture.transactions[signature]=wrongSigner;
  fixture.reads=[];
  const rejected=await response({action:'payment-status',receiptHints:[{reference:single.reference,signature}]});
  await unchanged(rejected);
  assert.equal(rejected.data.paymentCheck.status,'pending');
  assert.deepEqual(fixture.reads.filter(read=>read.method==='getTransaction').map(read=>read.params[0]),[signature]);
  assert.equal(fixture.reads.some(read=>read.method==='getSignaturesForAddress'&&read.params[0]===single.reference),false);

  fixture.transactions[signature]=paidTransaction(monthly,signature);
  fixture.reads=[];
  await unchanged(await response({action:'payment-status',receiptHints:[{reference:single.reference,signature}]}));

  const short=paidTransaction(single,signature);
  short.transaction.message.instructions[1].parsed.info.lamports-=1;
  short.meta.postBalances[1]-=1;
  fixture.transactions[signature]=short;
  await unchanged(await response({action:'payment-status',receiptHints:[{reference:single.reference,signature}]}));

  fixture.transactions[signature]=Error('RPC missing');
  const unavailable=await response({action:'payment-status',receiptHints:[{reference:single.reference,signature}]});
  await unchanged(unavailable);
  assert.equal(unavailable.data.paymentCheck.status,'unavailable');

  fixture.transactions[signature]=paidTransaction(single,signature);
  fixture.transactions[other]=paidTransaction(monthly,other);
  fixture.reads=[];
  await unchanged(await response({action:'payment-status',receiptHints:[
    {reference:single.reference,signature},{reference:single.reference,signature:other},
  ]}));
  assert.equal(fixture.reads.some(read=>read.method==='getTransaction'),false);
  await unchanged(await response({action:'payment-status',receiptHints:[
    {reference:single.reference,signature},{reference:monthly.reference,signature:other},{reference:single.reference,signature:other},
  ]}));

  fixture.actor={address:wallet,account:{id:'account-b'},admin:false};
  const foreign=(await response({action:'checkout',plan:'single'})).data.order;
  fixture.transactions[signature]=paidTransaction(single,signature);
  const stolen=await response({action:'payment-status',receiptHints:[{reference:foreign.reference,signature}]});
  assert.equal(stolen.data.settled,false);
  assert.equal(stolen.data.paid,0);
  assert.equal(stolen.data.orders[0].reference,foreign.reference);
  fixture.actor={address:wallet,account:{id:'account-a'},admin:false};
  const original=await summary();
  assert.equal(original.paid,0);
  assert.equal(original.orders.length,2);
  assert.equal(await rows(),0);
});

function loadedPayment(order,signature,version){
  return {version,meta:{err:null,fee:5000,preBalances:[1_000_000_000,0,0],postBalances:[1_000_000_000-order.lamports-5000,order.lamports,0],
    loadedAddresses:{writable:[order.treasury],readonly:[order.reference]}},
    transaction:{signatures:[signature],message:{accountKeys:[{pubkey:order.wallet,signer:true,writable:true,source:'transaction'}],
      addressTableLookups:[{accountKey:'LookupTable111111111111111111111111111111111',writableIndexes:[0],readonlyIndexes:[0]}],
      instructions:[
        {programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'POT-ORDER:'+order.reference},
        {programId:'11111111111111111111111111111111',parsed:{type:'transfer',info:{source:order.wallet,destination:order.treasury,lamports:order.lamports}}},
      ]}}};
}
test('legacy, v0 lookup-table and v1 receipts each credit once',async t=>{
  const store=database(t);
  const credits=async()=>Number((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-credit:%'")).n);
  const legacy=(await response({action:'checkout',plan:'single'})).data.order;
  const legacySignature=encode58(new Uint8Array(64).fill(21));
  fixture.transactions[legacySignature]={...paidTransaction(legacy,legacySignature),version:'legacy'};
  const legacyPaid=await response({action:'payment-status',receiptHints:[{reference:legacy.reference,signature:legacySignature}]});
  assert.equal(legacyPaid.data.settled,true);assert.equal(legacyPaid.data.paid,3);
  for(const [version,fill,paid] of [[0,22,6],[1,23,9]]){
    const order=(await response({action:'checkout',plan:'single'})).data.order;
    const signature=encode58(new Uint8Array(64).fill(fill));
    fixture.transactions[signature]=loadedPayment(order,signature,version);
    fixture.reads=[];
    const settled=await response({action:'payment-status',receiptHints:[{reference:order.reference,signature}]});
    assert.equal(settled.status,200);assert.equal(settled.data.settled,true);assert.equal(settled.data.paid,paid);
    const read=fixture.reads.find(row=>row.method==='getTransaction');
    assert.equal(read.params[0],signature);assert.equal(read.params[1].maxSupportedTransactionVersion,1);
    assert.equal(read.params[1].commitment,'finalized');assert.equal(read.params[1].encoding,'jsonParsed');
    fixture.reads=[];
    const replay=await response({action:'payment-status',receiptHints:[{reference:order.reference,signature}]});
    assert.equal(replay.data.settled,false);assert.equal(replay.data.paid,paid);
    assert.equal(fixture.reads.some(row=>row.params[0]===signature),false);
  }
  assert.equal(await credits(),3);
  const again=await response({action:'payment-status',signature:legacySignature});
  assert.equal(again.data.paid,9);assert.equal(again.data.settled,true);assert.equal(await credits(),3);
});
test('unsupported receipts, lookup mismatches and an empty signature search never grant credit',async t=>{
  const store=database(t);
  const order=(await response({action:'checkout',plan:'single'})).data.order;
  const signature=encode58(new Uint8Array(64).fill(24));
  const rows=async()=>Number((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-credit:%'")).n);
  fixture.signatures[order.reference]=[];
  const empty=await response({action:'payment-status'});
  assert.equal(empty.status,200);assert.equal(empty.data.settled,false);assert.equal(empty.data.paid,0);
  assert.equal(empty.data.orders[0].reference,order.reference);assert.equal(empty.data.paymentCheck.status,'pending');
  assert.doesNotMatch(empty.data.paymentCheck.message,/pay again|approve|start another|new payment/i);
  assert.equal(await rows(),0);
  const unsupported=loadedPayment(order,signature,2);
  fixture.transactions[signature]=unsupported;
  const rejected=await response({action:'payment-status',receiptHints:[{reference:order.reference,signature}]});
  assert.equal(rejected.data.settled,false);assert.equal(rejected.data.paid,0);assert.equal(rejected.data.paymentCheck.status,'pending');
  assert.equal(rejected.data.orders[0].reference,order.reference);assert.equal(await rows(),0);
  const mismatched=loadedPayment(order,signature,0);
  mismatched.meta.loadedAddresses.writable=['different-treasury'];
  fixture.transactions[signature]=mismatched;
  const mismatch=await response({action:'payment-status',receiptHints:[{reference:order.reference,signature}]});
  assert.equal(mismatch.data.settled,false);assert.equal(mismatch.data.paid,0);assert.equal(await rows(),0);
  fixture.transactions[signature]=Error('Provider unavailable');
  const unavailable=await response({action:'payment-status',receiptHints:[{reference:order.reference,signature}]});
  assert.equal(unavailable.data.paymentCheck.status,'unavailable');assert.equal(unavailable.data.paid,0);assert.equal(await rows(),0);
  assert.equal((await summary()).orders[0].reference,order.reference);
});
test('manual redemption credits a v0 lookup-table receipt once and rejects an unreadable one',async t=>{
  const store=database(t);
  const signature=encode58(new Uint8Array(64).fill(25));
  const legacySignature=encode58(new Uint8Array(64).fill(26));
  const price=5_000_000;
  const receipt=(id,version,treasuryKey)=>({version,meta:{err:null,preBalances:[1_000_000_000,0],postBalances:[1_000_000_000-price-5000,price],
    ...(treasuryKey?{loadedAddresses:{writable:[treasury],readonly:[]}}:{})},
    transaction:{signatures:[id],message:{accountKeys:treasuryKey?[{pubkey:wallet,signer:true,writable:true,source:'transaction'}]:
      [{pubkey:wallet,signer:true,writable:true,source:'transaction'},{pubkey:treasury,signer:false,writable:true,source:'transaction'}],
      ...(treasuryKey?{addressTableLookups:[{accountKey:'LookupTable111111111111111111111111111111111'}]}:{}),
      instructions:[
        {programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'POT-SCAN:account-a'},
        {programId:'11111111111111111111111111111111',parsed:{type:'transfer',info:{source:wallet,destination:treasury,lamports:price}}},
      ]}}});
  fixture.transactions[legacySignature]=receipt(legacySignature,'legacy',false);
  fixture.reads=[];
  const legacy=await response({action:'redeem',signature:legacySignature});
  assert.equal(legacy.status,200);assert.equal(legacy.data.paid,1);
  assert.equal(fixture.reads[0].params[1].maxSupportedTransactionVersion,1);
  fixture.transactions[signature]=receipt(signature,0,true);
  const paid=await response({action:'redeem',signature});
  assert.equal(paid.status,200);assert.equal(paid.data.paid,2);
  const replay=await response({action:'redeem',signature});
  assert.equal(replay.status,200);assert.equal(replay.data.paid,2);
  assert.equal(Number((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'scan-credit:%'")).n),2);
  const broken=receipt(encode58(new Uint8Array(64).fill(27)),0,true);
  broken.meta.loadedAddresses={writable:'treasury'};
  fixture.transactions[broken.transaction.signatures[0]]=broken;
  const rejected=await response({action:'redeem',signature:broken.transaction.signatures[0]});
  assert.equal(rejected.status,400);assert.equal((await summary()).paid,2);
});
test('signature recovery rejects malformed, unrelated and unavailable receipts without consuming allowances or deleting invoices',async t=>{
  database(t);
  const order=(await response({action:'checkout',plan:'single'})).data.order;
  const signature=encode58(new Uint8Array(64).fill(8));
  assert.equal((await response({action:'payment-status',signature:'11111111111111111111111111111111'})).status,400);
  assert.equal(fixture.reads.length,0);
  fixture.transactions[signature]=paidTransaction({...order,reference:'different'},signature);
  assert.equal((await response({action:'payment-status',signature})).status,400);
  fixture.transactions[signature]=Error('Provider unavailable');
  assert.equal((await response({action:'payment-status',signature})).status,503);
  const current=await summary();
  assert.equal(current.orders[0].reference,order.reference);assert.equal(current.paid,0);assert.equal(current.free,true);
  fixture.actor={address:wallet,account:{id:'account-b'},admin:false};
  assert.equal((await response({action:'payment-status',signature})).status,409,'a different account cannot recover this invoice');
});

test('partial confirmation retains the other saved invoice and reports both facts',async t=>{
  database(t);
  const one=(await response({action:'checkout',plan:'single'})).data.order;
  const monthly=(await response({action:'checkout',plan:'monthly'})).data.order;
  fixture.signatures[one.reference]=[{signature:'confirmed-one',err:null}];
  fixture.transactions['confirmed-one']=paidTransaction(one,'confirmed-one');
  fixture.signatures[monthly.reference]=Error('Temporarily unavailable');
  const view=(await response({action:'payment-status'})).data;
  assert.equal(view.settled,true);assert.equal(view.pending,true);assert.equal(view.paid,3);
  assert.equal(view.orders.length,1);assert.equal(view.orders[0].reference,monthly.reference);
});

test('wallet approval receives a recent blockhash only for a saved checkout belonging to its verified wallet',async t=>{
  database(t);
  const invoice=(await response({action:'checkout',plan:'single'})).data.order;
  const prepared=await response({action:'payment-blockhash',reference:invoice.reference});
  assert.deepEqual(prepared,{status:200,data:{blockhash:wallet}});
  assert.equal(fixture.reads[0].method,'getLatestBlockhash');
  fixture.actor={address:treasury,account:{id:'account-a'},admin:false};
  assert.equal((await response({action:'payment-blockhash',reference:invoice.reference})).status,409);
  fixture.actor=null;
  assert.equal((await response({action:'payment-blockhash',reference:invoice.reference})).status,401);
  assert.equal(fixture.reads.length,1,'no network request for a wallet without this exact saved invoice');
});

test('cancelling a saved checkout voids it only after the server finds no matching payment',async t=>{
  const store=database(t);
  const order=(await response({action:'checkout',plan:'single'})).data.order;
  fixture.signatures[order.reference]=Error('RPC unavailable');
  assert.equal((await response({action:'cancel-checkout',plan:'single',reference:order.reference})).status,503);
  assert.equal((await summary()).orders[0].reference,order.reference);
  fixture.signatures[order.reference]=[{signature:'still-confirming',err:null}];
  assert.equal((await response({action:'cancel-checkout',plan:'single',reference:order.reference})).status,409);
  assert.equal((await store.getState('scan-invoice:account-a:'+wallet+':single')).reference,order.reference);
  fixture.signatures[order.reference]=Array.from({length:25},(_,index)=>({signature:'failed-'+index,err:{InstructionError:[]}}));
  assert.equal((await response({action:'cancel-checkout',plan:'single',reference:order.reference})).status,409);
  fixture.signatures[order.reference]=[{signature:'wrong-amount',err:null}];
  fixture.transactions['wrong-amount']=paidTransaction({...order,lamports:order.lamports+1},'wrong-amount');
  const cleared=await response({action:'cancel-checkout',plan:'single',reference:order.reference});
  assert.equal(cleared.status,200);
  assert.equal(cleared.data.voided,true);
  assert.equal(cleared.data.settled,false);
  assert.equal(cleared.data.paid,0);
  assert.deepEqual(cleared.data.orders,[]);
  assert.equal(await store.getState('scan-invoice:account-a:'+wallet+':single'),null);
  assert.ok(fixture.reads.some(read=>read.method==='getSignaturesForAddress'&&read.params[0]===order.reference&&read.params[1].commitment==='confirmed'));
  assert.equal(JSON.stringify(cleared.data).includes('http'),false);
});

test('a landed payment is credited instead of voiding the saved checkout',async t=>{
  database(t);
  const order=(await response({action:'checkout',plan:'single'})).data.order;
  const signature=encode58(new Uint8Array(64).fill(9));
  fixture.signatures[order.reference]=[{signature,err:null}];
  fixture.transactions[signature]=paidTransaction(order,signature);
  const credited=await response({action:'cancel-checkout',plan:'single',reference:order.reference});
  assert.equal(credited.status,200);
  assert.equal(credited.data.voided,false);
  assert.equal(credited.data.settled,true);
  assert.equal(credited.data.paid,3);
  assert.deepEqual(credited.data.orders,[]);
  fixture.actor={address:encode58(new Uint8Array(32).fill(9)),account:{id:'account-b'},admin:false};
  assert.equal((await response({action:'cancel-checkout',plan:'single',reference:order.reference})).status,409);
  fixture.actor={address:wallet,account:{id:'account-a'},admin:false};
  assert.equal((await response({action:'cancel-checkout',plan:'single',reference:order.reference})).status,409);
});

test('ranked scans include three windows, save per-account history and do not rebill reopening or identical observations',async t=>{
  const store=database(t), now=Math.floor(Date.now()/1000);
  await store.putState('scan-credit:account-a:fixture-receipt',3);
  await store.putState('chain-scan:account-a',{freeUsed:true,day:'',used:0,spent:0});
  fixture.rankedFeeds.solana={network:'solana',poolsScanned:30,checkedAt:now,sources:[{status:'ok',label:'provider'}],
    tokens:Array.from({length:25},(_,i)=>({network:'solana',mint:'token'+i,pool:'pool'+i,checkedAt:now,createdAt:now-172800,priceUsd:1,
      liquidity:20000,change:{m5:i+1,h1:25-i,h24:i+1},volume:{m5:3000,h1:6000,h24:35000},
      txns:{m5:{buys:8,sells:4},h1:{buys:30,sells:28},h24:{buys:300,sells:270}}}))};
  const input=requestScan({report:'ranked-v1',maxCredits:1});
  const first=await response(input);
  assert.equal(first.status,200);
  assert.equal(first.data.cost,1);
  assert.equal(first.data.paid,2);
  assert.deepEqual(Object.values(first.data.results[0].windows).map(board=>board.rows.length),[20,20,20]);
  assert.notEqual(first.data.results[0].windows.m5.rows[0].mint,first.data.results[0].windows.h1.rows[0].mint);
  const duplicate=await response({...input,id:crypto.randomUUID()});
  assert.equal(duplicate.data.cost,0);
  assert.equal(duplicate.data.paid,2);
  assert.equal(duplicate.data.results[0].reused,true);
  const history=(await (await route.GET(new Request(origin+'/api/chain-scans?history=1'))).json()).history;
  assert.ok(history.some(row=>row.id===input.id&&row.cost===1),JSON.stringify(history));
  assert.ok(history.every(row=>!row.results));
  const reopened=await response({action:'reopen',id:input.id});
  assert.deepEqual(reopened.data.results,first.data.results);
  assert.equal(reopened.data.replayed,true);
  assert.equal(reopened.data.paid,2);
  fixture.actor={address:treasury,account:{id:'account-b'},admin:false};
  assert.equal((await response({action:'reopen',id:input.id})).status,404);
  assert.deepEqual((await (await route.GET(new Request(origin+'/api/chain-scans?history=1'))).json()).history,[]);
});

test('a ranked source that returns fewer than five usable rows is saved without consuming a paid credit',async t=>{
  const store=database(t),now=Math.floor(Date.now()/1000);
  await store.putState('scan-credit:account-a:fixture-receipt',2);
  await store.putState('chain-scan:account-a',{freeUsed:true,day:'',used:0,spent:0});
  fixture.rankedFeeds.solana={network:'solana',poolsScanned:4,checkedAt:now,sources:[{status:'ok',label:'provider'}],
    tokens:Array.from({length:4},(_,i)=>({network:'solana',mint:'token'+i,pool:'pool'+i,checkedAt:now,createdAt:now-172800,priceUsd:1,
      liquidity:20000,change:{m5:i+1,h1:i+1,h24:i+1},volume:{m5:3000,h1:6000,h24:35000},
      txns:{m5:{buys:8,sells:4},h1:{buys:30,sells:28},h24:{buys:300,sells:270}}}))};
  const paid=await response(requestScan({report:'ranked-v1',maxCredits:1}));
  assert.equal(paid.status,200);assert.equal(paid.data.cost,0);assert.equal(paid.data.paid,2);
  assert.match(paid.data.results[0].error,/Fewer than five/);
  assert.equal(paid.data.results[0].windows.m5.count,4);
  assert.deepEqual(paid.data.results[0].windows.m5.rows,[]);
  assert.deepEqual(paid.data.results[0].tokens,[]);
});

test('a partial ranked feed is not charged and a complete 5m-only board is',async t=>{
  const store=database(t),now=Math.floor(Date.now()/1000);
  await store.putState('scan-credit:account-a:fixture-receipt',3);
  await store.putState('chain-scan:account-a',{freeUsed:true,day:'',used:0,spent:0});
  const tokens=Array.from({length:5},(_,i)=>({network:'solana',mint:'m5-'+i,pool:'p5-'+i,checkedAt:now,createdAt:now-400,priceUsd:1,
    liquidity:20000,change:{m5:i+1,h1:0,h24:0},volume:{m5:3000,h1:100,h24:100},
    txns:{m5:{buys:8,sells:4},h1:{buys:1,sells:0},h24:{buys:1,sells:0}}}));
  fixture.rankedFeeds.solana={network:'solana',poolsScanned:5,checkedAt:now,partial:true,sources:[{status:'failed',label:'provider'}],tokens};
  const partial=await response(requestScan({report:'ranked-v1',maxCredits:1}));
  assert.equal(partial.status,200);
  assert.equal(partial.data.cost,0);
  assert.equal(partial.data.paid,3);
  assert.match(partial.data.results[0].error,/No credit used/);
  assert.deepEqual(partial.data.results[0].tokens,[]);
  assert.deepEqual(partial.data.results[0].windows.m5.rows,[]);
  fixture.rankedFeeds.solana={network:'solana',poolsScanned:5,checkedAt:now,partial:false,sources:[{status:'ok',label:'provider'}],tokens};
  const charged=await response(requestScan({report:'ranked-v1',maxCredits:1,id:crypto.randomUUID()}));
  assert.equal(charged.status,200);
  assert.equal(charged.data.cost,1);
  assert.equal(charged.data.paid,2);
  assert.equal(charged.data.results[0].error,undefined);
  assert.equal(charged.data.results[0].windows.m5.rows.length,5);
  assert.deepEqual(charged.data.results[0].windows.h1.rows,[]);
  assert.deepEqual(charged.data.results[0].windows.h24.rows,[]);
});

test('the default new workspace requires a scan entitlement, and saved results remain available',async t=>{
  const store=database(t);env.POT_INTRO_SCAN='';
  assert.equal((await summary()).free,false);
  const noCredits=await response(requestScan({report:'ranked-v1',maxCredits:1}));
  assert.equal(noCredits.status,402);
  assert.equal((await store.first("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'chain-scan-job:%'")).n,0);
  env.POT_INTRO_SCAN='1';
  const first=requestScan();
  assert.equal((await response(first)).status,200);
  env.POT_INTRO_SCAN='';
  assert.equal((await response({action:'reopen',id:first.id})).data.replayed,true);
});

test('only the verified admin actor can run a Solana scan without drawing credits, daily quota, or an intro scan',async t=>{
  const store=database(t);
  delete env.POT_INTRO_SCAN;
  fixture.actor={address:treasury,account:{id:'account-a'},admin:true};
  await store.putState('scan-credit:account-a:prior-receipt',3);
  const day=new Date().toISOString().slice(0,10);
  await store.putState('chain-scan:account-a',{freeUsed:false,day,used:30,spent:3});
  const input=requestScan();
  const first=await response(input);
  assert.equal(first.status,200);
  assert.equal(first.data.admin,true);
  assert.equal(first.data.cost,0);
  assert.equal(first.data.paid,0);
  assert.equal(first.data.results.filter(r=>r.tokens.length).length,1);
  const saved=await store.getState('chain-scan-job:account-a:'+input.id);
  assert.deepEqual([saved.admin,saved.included,saved.free,saved.debit],[1,0,0,0]);
  const reopened=await response({action:'reopen',id:input.id});
  assert.equal(reopened.data.cost,0);
  assert.deepEqual(reopened.data.results,first.data.results);
  fixture.actor={address:wallet,account:{id:'account-a'},admin:false};
  const member=await response(requestScan({admin:true}));
  assert.equal(member.status,402);
  assert.equal((await summary()).admin,false);
});

test('public catalog provides only configured SOL quotes and never exposes private checkout details',async t=>{
  database(t);fixture.actor=null;
  const request=()=>route.GET(new Request(origin+'/api/chain-scans?plans=1'));
  const res=await request();
  assert.equal(res.status,200);
  assert.deepEqual(await res.json(),{plans:{monthlyPrice:150_000_000,creditPackPrice:15_000_000},intro:true});
  assert.equal(fixture.reads.length,0);
  fixture.treasury='';env.POT_INTRO_SCAN='0';
  assert.deepEqual(await (await request()).json(),{plans:null,intro:false});
});
