import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {encode58} from '../lib/proof/core.mjs';
import {matchesScanInvoice,scanPaymentReceiptHints,scanPaymentStatusRequest} from '../lib/proof/scan-payment.mjs';
import {scanPaymentAttemptKey} from '../lib/proof/scan-wallet-payment.mjs';

const pub=n=>encode58(new Uint8Array(32).fill(n));
const sig=n=>encode58(new Uint8Array(64).fill(n));
const wallet=pub(21), treasury=pub(22), single={account:'fixture',wallet,treasury,reference:pub(11),plan:'single',lamports:15_000_000};
const monthly={...single,plan:'monthly',reference:pub(12),lamports:150_000_000};
const access={wallet,orders:[single,monthly]};

test('known signature is recovered for the exact outstanding invoice after a reload',()=>{
  const saved=new Map([[single.reference,sig(25)],[monthly.reference,'pending']]);
  const request=scanPaymentStatusRequest(access,order=>saved.get(order.reference));
  assert.deepEqual(request,{action:'payment-status',receiptHints:[{reference:single.reference,signature:sig(25)}]});
  assert.deepEqual(scanPaymentStatusRequest({...access,wallet:pub(23)},order=>saved.get(order.reference)),{action:'payment-status'});
  assert.deepEqual(scanPaymentStatusRequest({...access,orders:[monthly]},order=>saved.get(order.reference)),{action:'payment-status'});
  assert.deepEqual(scanPaymentStatusRequest(null,()=>{throw new Error('unexpected storage read');}),{action:'payment-status'});
});

test('immediate verification uses signature even if browser saving the receipt failed',()=>{
  const request=scanPaymentStatusRequest(access,()=> 'pending',{reference:monthly.reference,signature:sig(28)});
  assert.deepEqual(request.receiptHints,[{reference:monthly.reference,signature:sig(28)}]);
});

test('a saved signature is hinted only for the same wallet and invoice',()=>{
  const store=new Map();
  const remember=(invoice,signature)=>store.set(scanPaymentAttemptKey(invoice),signature);
  const read=order=>store.get(scanPaymentAttemptKey(order))||'';
  remember(single,sig(25));
  remember({...single,wallet:pub(23)},sig(29));
  remember({...monthly,reference:pub(13)},sig(30));
  remember(monthly,'pending');
  assert.deepEqual(scanPaymentStatusRequest(access,read).receiptHints,[{reference:single.reference,signature:sig(25)}]);
  assert.deepEqual(scanPaymentStatusRequest({...access,orders:[monthly]},read),{action:'payment-status'});
});

test('invalid, oversized and duplicate hints cannot redirect settlement',()=>{
  const valid={reference:single.reference,signature:sig(25)};
  const other={reference:monthly.reference,signature:sig(28)};
  assert.deepEqual([...scanPaymentReceiptHints([valid,{reference:monthly.reference,signature:'pending'}])],[[single.reference,sig(25)]]);
  assert.equal(scanPaymentReceiptHints([valid,other,other]).size,0);
  assert.equal(scanPaymentReceiptHints([valid,{...valid,signature:sig(29)}]).size,0);
  assert.equal(scanPaymentReceiptHints([{...valid,reference:sig(25)}]).size,0);
  assert.equal(scanPaymentReceiptHints([{...valid,signature:'1'.repeat(10000)}]).size,0);
});

// Execute the actual status route and checkout reader with injected RPC/store dependencies.
// The fake storage transition substitutes for D1, not independent proof of lease SQL.
const source = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
const transpile = s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const route=source('app/api/chain-scans/route.ts');
const routeStart=route.indexOf("    if(input?.action==='payment-status'){");
const routeEnd=route.indexOf("    const receiptKey=",routeStart);
assert.ok(routeStart>=0&&routeEnd>routeStart);
const handler=new Function('scanPaymentReceiptHints','orders','outstanding','settle','input','store','decode58',
  'actor','owner','fail',transpile(`return async function () {
    let settled=false; let paymentCheck;
    ${route.slice(routeStart,routeEnd)}
    return {settled,orders,paymentCheck};
  }`));
const checkout=source('lib/proof/scan-checkout.ts');
const checkoutStart=checkout.indexOf('export async function settle('), checkoutEnd=checkout.indexOf('export async function reconcileScanPayments(');
assert.ok(checkoutStart>=0&&checkoutEnd>checkoutStart);
const reader=new Function('getStore','key','rpc','matchesScanInvoice','monthlyExpiry','settleLeasedInvoice',
  transpile(checkout.slice(checkoutStart,checkoutEnd).replace(/^export /,''))+'\nreturn settle;');
const finalized=(order,signature)=>({
  transaction:{signatures:[signature],message:{accountKeys:[{pubkey:wallet,signer:true},{pubkey:treasury},{pubkey:order.reference}],instructions:[
    {programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'POT-ORDER:'+order.reference},
    {programId:'11111111111111111111111111111111',parsed:{type:'transfer',info:{source:wallet,destination:treasury,lamports:order.lamports}}},
  ]}},meta:{err:null,preBalances:[order.lamports+100,0,0],postBalances:[100,order.lamports,0]},
});
function fixture(replies,existing=[single,monthly]){
  const pending=new Map(existing.map(o=>[o.plan,o])),reads=[],writes=[];
  const rpc=async (method,params)=>{
    reads.push({method,params});
    const r=replies[method+':'+params[0]]; if(r instanceof Error)throw r;
    return r??(method==='getSignaturesForAddress'?[]:null);
  };
  const store={first:async(sql,...keys)=>writes.some(w=>keys.includes(w.receiptKey))?{key:keys[0]}:null};
  const settle=reader(()=>store,(_a,_w,plan)=>plan,rpc,matchesScanInvoice,()=>123,async(_,record)=>{
    if(!pending.has(record.invoiceKey)||writes.some(r=>r.receiptKey===record.receiptKey))return false;
    pending.delete(record.invoiceKey); writes.push(record); return true;
  });
  const status=input=>handler(scanPaymentReceiptHints,[...pending.values()],async()=>[...pending.values()],settle,
    input,store,(s)=>new Uint8Array(s===sig(25)?64:0),{account:{id:'fixture'},address:wallet},'owner',(message,code)=>Object.assign(Error(message),{code}))();
  return {status,reads,writes};
}
test('actual status flow checks known finalized signature directly and settles once',async()=>{
  const signature=sig(25);
  const {status,reads,writes}=fixture({['getTransaction:'+signature]:finalized(single,signature)});
  const req=scanPaymentStatusRequest(access,o=>o.plan==='single'?signature:'pending');
  assert.equal((await status(req)).settled,true);
  assert.deepEqual(reads.map(r=>[r.method,r.params[0]]),[['getTransaction',signature],['getSignaturesForAddress',monthly.reference]]);
  assert.equal(reads[0].params[1].commitment,'finalized');
  assert.equal(reads[0].params[1].maxSupportedTransactionVersion,1);
  assert.equal(writes[0].receiptKey,'scan-credit:fixture:'+signature);
  assert.equal((await status(req)).settled,false);
  assert.equal((await status({action:'payment-status',signature})).settled,true);
  assert.equal(writes.length,1);
});

test('wrong reference receipt and missing RPC data never grant credits or mark safe to retry',async()=>{
  const signature=sig(25);
  for(const [response,expected] of [[finalized(monthly,signature),'pending'],[null,'unavailable'],[new Error('RPC missing'),'unavailable']]){
    const {status,writes}=fixture({['getTransaction:'+signature]:response});
    const request=scanPaymentStatusRequest(access,o=>o.plan==='single'?signature:null);
    const result=await status(request);
    assert.equal(result.paymentCheck.status,expected);
    assert.equal(result.settled,false);
    assert.equal(result.orders.length,2);
    assert.equal(writes.length,0);
  }
});

test('hinted transaction from a different wallet is not credited and does not open a reference search',async()=>{
  const signature=sig(25),otherWallet=pub(23);
  const tx=finalized(single,signature);
  tx.transaction.message.accountKeys[0]={pubkey:otherWallet,signer:true};
  tx.transaction.message.instructions[1].parsed.info.source=otherWallet;
  const {status,writes,reads}=fixture({['getTransaction:'+signature]:tx});
  const result=await status(scanPaymentStatusRequest(access,order=>order.reference===single.reference?signature:null));
  assert.equal(result.settled,false);
  assert.equal(result.paymentCheck.status,'pending');
  assert.equal(result.orders.length,2);
  assert.equal(writes.length,0);
  assert.equal(reads.some(read=>read.method==='getSignaturesForAddress'&&read.params[0]===single.reference),false);
  assert.equal(reads[0].params[1].commitment,'finalized');
});

test('unresolved known hint does not block independent plan reconciliation',async()=>{
  const signature=sig(25), other=sig(28);
  const {status,writes}=fixture({['getSignaturesForAddress:'+monthly.reference]:[{signature:other,err:null}],['getTransaction:'+other]:finalized(monthly,other)});
  const result=await status(scanPaymentStatusRequest(access,o=>o.plan==='single'?signature:null));
  assert.equal(result.settled,true);
  assert.deepEqual(result.orders,[single]);
  assert.equal(writes[0].receiptKey,'scan-month:fixture:'+other);
});

test('polling, immediate return and the manual check button use the receipt recovery path',()=>{
  const page=source('components/chain-scan.tsx');
  assert.match(page,/request\(scanPaymentStatusRequest\(current.current,attemptFor\),true,controller.signal\)/);
  assert.match(page,/reference:order.reference,signature:submitted/);
  assert.match(page,/onCheck=\{receipt=>void request\(receipt\?.+scanPaymentStatusRequest\(current.current,attemptFor\)\)\}/);
});
