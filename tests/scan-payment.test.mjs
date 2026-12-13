import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesScanInvoice} from '../lib/proof/scan-payment.mjs';
const order={wallet:'wallet',reference:'unique',treasury:'treasury',lamports:15000000};
function transaction(){
  return {meta:{err:null,preBalances:[100000000,1,0],postBalances:[84995000,15000001,0]},transaction:{signatures:['sig'],message:{
    accountKeys:[{pubkey:'wallet',signer:true},{pubkey:'treasury'},{pubkey:'unique'}],instructions:[
      {programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'POT-ORDER:unique'},
      {programId:'11111111111111111111111111111111',parsed:{type:'transfer',info:{source:'wallet',destination:'treasury',lamports:15000000}}}
    ]}}};
}
test('only the matching successful transfer settles the invoice',()=>{
  assert.ok(matchesScanInvoice(transaction(),'sig',order));
  for(const change of [
    tx=>tx.meta.err={failed:true},tx=>tx.meta.postBalances[1]--,
    tx=>tx.transaction.message.accountKeys[0].signer=false,
    tx=>tx.transaction.message.accountKeys.pop(),tx=>tx.transaction.message.instructions[0].parsed='wrong',
    tx=>tx.transaction.message.instructions[1].parsed.info.lamports--,
    tx=>tx.transaction.message.instructions[1].parsed.info.destination='other',
    tx=>tx.transaction.signatures[0]='other',
  ]){const tx=transaction();change(tx);assert.equal(matchesScanInvoice(tx,'sig',order),false);}
});

test('malformed receipt fields cannot create a credit or throw past invoice matching',()=>{
  for(const change of [
    tx=>tx.transaction.message.accountKeys[0]=null,
    tx=>tx.transaction.message.instructions[0]=null,
    tx=>tx.meta.preBalances[1]='1',
    tx=>tx.meta.postBalances[1]=Infinity,
    tx=>tx.transaction.message.accountKeys[0].signer='true',
  ]){const tx=transaction();change(tx);assert.equal(matchesScanInvoice(tx,'sig',order),false);}
  for(const lamports of [0,-1,'15000000',NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){
    assert.equal(matchesScanInvoice(transaction(),'sig',{...order,lamports}),false);
  }
});
