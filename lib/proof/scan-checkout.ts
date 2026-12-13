import {getStore} from './runtime';
import {rpc} from './wallet-live';
import {encode58} from './core.mjs';
import {matchesScanInvoice} from './scan-payment.mjs';
import {monthlyExpiry,monthlyCreditPrice} from './chain-plan.mjs';
import {canonicalJson} from './store.mjs';
import {settleLeasedInvoice} from './chain-billing.mjs';

const prefix='scan-invoice:';
type Plan='single'|'monthly';
type Order={account:string;wallet:string;plan:Plan;reference:string;treasury:string;lamports:number};
function key(account:string,wallet:string,plan:Plan){return prefix+account+':'+wallet+':'+plan;}
export async function outstanding(account:string,wallet:string){
  const store=getStore();
  const orders=await Promise.all((['single','monthly'] as const).map(plan=>store.getState(key(account,wallet,plan))));
  return orders.filter(Boolean) as Order[];
}
// Called under the same account lock used by credit redemption and scans.
export async function invoice(account:string,wallet:string,plan:Plan,payment:{address:string;price:number},owner:string){
  const store=getStore(),id=key(account,wallet,plan);
  const existing=await store.getState(id);
  if(existing)return existing;
  const reference=encode58(crypto.getRandomValues(new Uint8Array(32)));
  const order:Order={account,wallet,plan,reference,treasury:payment.address,lamports:payment.price*(plan==='monthly'?monthlyCreditPrice:3)};
  const inserted=await store.run(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
    SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())`,
    id,canonicalJson(order),new Date().toISOString(),'chain-scan:'+account,owner);
  if(inserted.meta.changes)return order;
  const pending=await store.getState(id);
  if(pending)return pending as Order;
  throw Object.assign(Error('The checkout lease expired. Retry checkout.'),{status:409});
}
export async function settle(order:Order,owner:string,options:{signature?:string;signal?:AbortSignal}={}){
  const store=getStore(),id=key(order.account,order.wallet,order.plan);
  const signal=options.signal??AbortSignal.timeout(12000),readOptions={signal,timeoutMs:3500};
  const sigs=options.signature?[{signature:options.signature,err:null}]:
    await rpc('getSignaturesForAddress',[order.reference,{commitment:'finalized',limit:12}],readOptions);
  if(!Array.isArray(sigs))throw Object.assign(Error('Payment history is temporarily unavailable.'),{status:503});
  let unavailable=false;
  for(const row of sigs.filter(r=>r&&r.err===null&&typeof r.signature==='string').slice(0,8)){
    let tx;
    try{tx=await rpc('getTransaction',[row.signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}],readOptions);}
    catch(error){
      // An unrelated unavailable receipt must not prevent checking another candidate in the bounded sample.
      if(signal.aborted||options.signature)throw error;
      unavailable=true;continue;
    }
    if(!tx){unavailable=true;continue;}
    if(!matchesScanInvoice(tx,row.signature,order))continue;
    const monthly=order.plan==='monthly';
    const receipt=(monthly?'scan-month:':'scan-credit:')+order.account+':';
    const last=monthly?await store.first('SELECT MAX(CAST(value_json AS INTEGER)) expires FROM system_state WHERE key>=? AND key<?',receipt,receipt.slice(0,-1)+';'):null;
    // Fence the financial write in SQL: slow RPC verification must not outlive its account lease.
    return settleLeasedInvoice(store,{leaseName:'chain-scan:'+order.account,owner,invoiceKey:id,
      reference:order.reference,receiptKey:receipt+row.signature,
      value:monthly?monthlyExpiry(Number(last?.expires||0),Date.now()):3});
  }
  if(unavailable)throw Object.assign(Error('Some payment receipts are temporarily unavailable.'),{status:503});
  return false;
}
export async function reconcileScanPayments(){
  const store=getStore();
  const pending=await store.all('SELECT key,value_json FROM system_state WHERE key>=? AND key<? ORDER BY updated_at ASC LIMIT 3',prefix,'scan-invoice;');
  const signal=AbortSignal.timeout(12000);
  for(const row of pending){
    if(signal.aborted)break;
    const order=JSON.parse(row.value_json) as Order, lock='chain-scan:'+order.account,owner=crypto.randomUUID();
    if(!await store.acquire(lock,owner,180))continue;
    try{
      const current=await store.getState(row.key);
      if(current?.reference===order.reference)await settle(order,owner,{signal});
    }catch{ /* An unavailable RPC leaves the invoice in the queue. */ }
    finally{
      await store.run("UPDATE system_state SET updated_at=? WHERE key=? AND json_extract(value_json,'$.reference')=?",new Date().toISOString(),row.key,order.reference);
      await store.release(lock,owner);
    }
  }
}
const cancelSearchLimit=25;
// A saved checkout is removed only after the server RPC shows the reference
// has no matching landed payment. An unreadable or unfinished receipt stays locked.
export async function releaseUnpaidInvoice(order:Order,owner:string){
  const store=getStore(),id=key(order.account,order.wallet,order.plan);
  const signal=AbortSignal.timeout(12000),readOptions={signal,timeoutMs:3500};
  let signatures;
  try{
    signatures=await rpc('getSignaturesForAddress',[order.reference,{commitment:'confirmed',limit:cancelSearchLimit}],readOptions);
  }catch{throw Object.assign(Error('Solana could not confirm this checkout is unpaid. It stays saved.'),{status:503});}
  if(!Array.isArray(signatures))throw Object.assign(Error('Solana could not confirm this checkout is unpaid. It stays saved.'),{status:503});
  const truncated=signatures.length>=cancelSearchLimit;
  for(const row of signatures){
    if(!row||typeof row.signature!=='string')throw Object.assign(Error('Solana could not confirm this checkout is unpaid. It stays saved.'),{status:503});
    if(row.err!==null)continue;
    let tx;
    try{tx=await rpc('getTransaction',[row.signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}],readOptions);}
    catch{throw Object.assign(Error('A possible payment could not be read. This checkout stays saved.'),{status:503});}
    if(!tx)throw Object.assign(Error('A payment for this checkout may still be confirming. It stays saved.'),{status:409});
    if(!matchesScanInvoice(tx,row.signature,order))continue;
    const credited=await settle(order,owner,{signature:row.signature,signal});
    if(!credited)throw Object.assign(Error('A matching payment was found but could not be credited yet. This checkout stays saved.'),{status:503});
    return {voided:false,settled:true};
  }
  if(truncated)throw Object.assign(Error('Payment history for this checkout is incomplete. It stays saved.'),{status:409});
  // A signed payment can be in flight before Solana indexes its reference.
  if(await store.first('SELECT 1 FROM leases WHERE name=? AND expires>unixepoch()', 'wallet-submit:'+order.reference)){
    throw Object.assign(Error('Payment submission is still pending. Check payment status before cancelling.'),{status:409});
  }
  const removed=await store.run(`DELETE FROM system_state WHERE key=? AND json_extract(value_json,'$.reference')=?
    AND EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())`,
    id,order.reference,'chain-scan:'+order.account,owner);
  if(removed.meta.changes!==1){
    const still=await store.getState(id);
    if(!still)throw Object.assign(Error('This checkout changed. Check payment status before starting another.'),{status:409});
    throw Object.assign(Error('The checkout could not be cancelled. It stays saved.'),{status:409});
  }
  return {voided:true,settled:false};
}
