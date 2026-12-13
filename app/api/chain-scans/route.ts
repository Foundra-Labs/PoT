import { liveScanNetworks,retiredNetworkNotice } from '@/lib/proof/live-networks.mjs';
import {invoice,outstanding,releaseUnpaidInvoice,settle} from '@/lib/proof/scan-checkout';
import {scanPaymentReceiptHints} from '@/lib/proof/scan-payment.mjs';
import {classifyRetry,readRetrySnapshot,validRetrySignature} from '@/lib/proof/scan-checkout-retry.mjs';
import {canonicalJson} from '@/lib/proof/store.mjs';
import {readRpc} from '@/lib/proof/rpc-transport.mjs';
import {paymentAccountKeys} from '@/lib/proof/transaction-accounts.mjs';
import { env } from 'cloudflare:workers';
import { sameOrigin } from '@/lib/proof/access';
import { walletActor } from '@/lib/proof/accounts';
import { getStore, settings } from '@/lib/proof/runtime';
import { rpc } from '@/lib/proof/wallet-live';
import { enforceRequestRate, readJsonBody } from '@/lib/proof/request-security.mjs';
import { newlyBonded,newPoolSetups,setupNetworks,type SetupNetwork } from '@/lib/proof/newly-bonded';
import { scanTiers,quoteScan,monthlyExpiry,effectiveScanTier,monthlyCreditPrice,scanCheckoutConfig } from '@/lib/proof/chain-plan.mjs';
import { tokenScanner } from '@/lib/proof/token-scanner';
import { minimumRankedRows, rankedBoards, rankedScanMode } from '@/lib/proof/ranked-scan.mjs';
import { rankedBuyerCoverage } from '@/lib/proof/buyer-coverage.mjs';
import { MarketRefreshInProgress } from '@/lib/proof/shared-market-snapshot.mjs';
import { ProviderRateLimitError } from '@/lib/proof/gecko-transport.mjs';
import { decode58 } from '@/lib/proof/core.mjs';
import { scanTerms,chainBillingState,migrateLastChainJob,completedChainJob,reopenChainJob,recentRankedSnapshots,recentScanHistory,beginChainJob,completeChainJob,insertLeasedCreditReceipt,paidScanCredits } from '@/lib/proof/chain-billing.mjs';

export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store'};
const introEnabled=()=>env.POT_INTRO_SCAN==='1';
const fail=(message:string,status:number)=>Object.assign(Error(message),{status});
const day=()=>new Date().toISOString().slice(0,10);
function checkout(){
  if(env.POT_DEMO==='1')return null;
  return scanCheckoutConfig({treasury:settings().receivingWallet,priceLamports:env.POT_SCAN_PRICE_LAMPORTS}).payment;
}
async function handle(request:Request){
  if(request.method==='POST')sameOrigin(request);
  if(request.method==='GET'&&new URL(request.url).searchParams.get('plans')==='1'){
    const payment=checkout();
    return {plans:payment?{monthlyPrice:payment.monthlyPrice,creditPackPrice:payment.creditPackPrice}:null,
      intro: introEnabled()};
  }
  const actor=await walletActor(request);
  if(!actor)throw fail('Sign in with your Solana wallet to run a scan or reopen a report.',401);
  const store=getStore(), key='chain-scan:'+actor.account.id, owner=crypto.randomUUID();
  await enforceRequestRate(store,request,'chain-scan',30,env);
  if(request.method==='GET'&&new URL(request.url).searchParams.get('history')==='1')return {history:await recentScanHistory(store,actor.account.id)};
  if(!await store.acquire(key,owner,180))throw fail('A scan or credit update is already in progress.',429);
  try{
    const payment=checkout(), memo='POT-SCAN:'+actor.account.id;
    const input=request.method==='POST'?await readJsonBody(request,2048):null;
    // Validate authorization even on replays; never coerce strings, null or booleans into a credit ceiling.
    if(input?.action==='scan'&&Array.isArray(input.chains)&&input.chains.some((chain:unknown)=>chain==='bsc'||chain==='robinhood'))throw fail(retiredNetworkNotice,410);
    const terms=input?.action==='scan'?scanTerms(input,[...liveScanNetworks]):null;
    let billing=await chainBillingState(store,actor.account.id,day());
    if(terms&&await migrateLastChainJob(store,billing,owner))billing=await chainBillingState(store,actor.account.id,billing.day);
    let state=billing.state;
    if(input?.action==='checkout'){
      if(env.POT_DEMO==='1')throw fail('Payments are off on the public demo.',403);
      if(!payment)throw fail('Checkout is awaiting treasury configuration.',409);
      if(actor.address===payment.address)throw fail('Use a paying wallet distinct from the receiving treasury.',400);
      if(!['single','monthly'].includes(input.plan))throw fail('Unknown payment plan.',400);
      return {order:await invoice(actor.account.id,actor.address,input.plan,payment,owner)};
    }
    let orders=await outstanding(actor.account.id,actor.address);
    if(input?.action==='payment-retry-check'||(input?.action==='payment-blockhash'&&input.previousSignature!==undefined)){
      if(env.POT_STAGING_GATE!=='1')throw fail('This recovery check is only available on private staging.',409);
      const order=orders.find(value=>value.reference===input.reference);
      const signature=input.previousSignature;
      if(!order||!validRetrySignature(signature))throw fail('A saved checkout and its transaction ID are required.',400);
      const recordKey='scan-retry-observation:'+order.reference+':'+signature;
      const observed=await store.getState(recordKey);
      if(observed&&(!Number.isSafeInteger(observed.height)||!Number.isSafeInteger(observed.slot)))throw fail('The prior attempt is still locked.',409);
      let samples;
      try{
        samples=await Promise.all(['https://api.mainnet-beta.solana.com','https://solana-rpc.publicnode.com'].map(endpoint=>
          readRetrySnapshot((method:string,params:unknown[],opts:object)=>readRpc(method,params,{...opts,endpoints:[endpoint],maxAttempts:1}),
            order.reference,signature,observed?.slot??0)));
      }catch{throw fail('Solana could not verify the old attempt yet. Checkout is still locked.',503);}
      const states=samples.map(sample=>classifyRetry(observed?.height??null,sample));
      const retry=states.includes('check-payment')?'check-payment':states.includes('unavailable')?'unavailable':
        states.every(state=>state==='record')?'record':states.every(state=>state==='ready')?'ready':'waiting';
      if(retry==='record'&&input.action==='payment-retry-check'){
        const recorded=await store.run(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
          SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())`,
          recordKey,canonicalJson({height:Math.max(...samples.map(sample=>sample.height)),slot:Math.max(...samples.map(sample=>sample.slot))}),new Date().toISOString(),key,owner);
        if(recorded.meta.changes!==1)throw fail('Could not record the expiry check. Checkout is still locked.',409);
      }
      if(input.action==='payment-retry-check')return {retry:retry==='record'?'waiting':retry};
      if(retry!=='ready')throw fail('The prior attempt is still locked. Check payment status before retrying.',409);
    }
    if(input?.action==='payment-blockhash'){
      if(!orders.some(order=>order.reference===input.reference))throw fail('Open a saved checkout for your signed-in wallet.',409);
      const latest=await rpc('getLatestBlockhash',[{commitment:'confirmed'}],{timeoutMs:5000});
      const blockhash=latest?.value?.blockhash;
      if(typeof blockhash!=='string'||decode58(blockhash).length!==32)throw fail('Could not prepare Solana payment. Try again.',503);
      return {blockhash};
    }
    let settled=false;
    let paymentCheck:{status:string;message:string}|undefined;
    if(input?.action==='payment-status'){
      let signature:string|undefined;
      if(input.signature!==undefined){
        if(typeof input.signature!=='string')throw fail('Enter a valid Solana transaction signature.',400);
        signature=input.signature.trim();
        try{if(decode58(signature).length!==64)throw Error();}
        catch{throw fail('Enter a valid Solana transaction signature.',400);}
        // A recovered receipt is already accounted for; retrying its verification must not extend access again.
        settled=Boolean(await store.first('SELECT key FROM system_state WHERE key IN (?,?)',
          'scan-credit:'+actor.account.id+':'+signature,'scan-month:'+actor.account.id+':'+signature));
        if(!settled&&!orders.length)throw fail('There is no saved checkout for this wallet. Refresh your access before starting another payment.',409);
      }
      let unavailable=false;
      if(!settled&&orders.length){
        const signal=AbortSignal.timeout(12000);
        const hints=signature===undefined?scanPaymentReceiptHints(input.receiptHints):new Map();
        const checks=await Promise.allSettled(orders.map(order=>
          settle(order,owner,{signature:signature??hints.get(order.reference),signal})));
        settled=checks.some(check=>check.status==='fulfilled'&&check.value);
        unavailable=checks.some(check=>check.status==='rejected');
        if(signature&&!settled)throw fail(unavailable
          ? 'The finalized payment receipt is temporarily unavailable. Your checkout is saved; try checking again.'
          : 'This transaction does not match a saved checkout for your signed-in wallet.',unavailable?503:400);
      }
      orders=await outstanding(actor.account.id,actor.address);
      paymentCheck=settled?{status:'confirmed',message:'Payment verified. Your scanner access has been updated.'}:
        unavailable?{status:'unavailable',message:'Confirmation is temporarily unavailable. Your saved checkout can be checked again.'}:
        orders.length?{status:'pending',message:'No matching finalized payment was found in the recent sample. If you already paid, check its transaction signature.'}:
        {status:'no-pending',message:'No payment is awaiting confirmation.'};
    }
    const receiptKey='scan-credit:'+actor.account.id+':';
    let paid=await paidScanCredits(store,actor.account.id,state.spent);
    const monthlyKey='scan-month:'+actor.account.id+':';
    const pass=await store.first('SELECT MAX(CAST(value_json AS INTEGER)) expires FROM system_state WHERE key>=? AND key<?',monthlyKey,monthlyKey.slice(0,-1)+';');
    let expires=Number(pass?.expires||0);
    const currentTier=()=>effectiveScanTier(scanTiers[0],expires,Date.now());
    const tier=currentTier();
    if(input?.action==='cancel-checkout'){
      if(!['single','monthly'].includes(input.plan)||typeof input.reference!=='string')throw fail('A saved checkout is required.',400);
      const order=orders.find(value=>value.reference===input.reference&&value.plan===input.plan&&value.wallet===actor.address);
      if(!order)throw fail('There is no saved checkout for this wallet.',409);
      const released=await releaseUnpaidInvoice(order,owner);
      orders=await outstanding(actor.account.id,actor.address);
      settled=released.settled;
      paymentCheck=released.settled
        ?{status:'confirmed',message:'Payment verified. Your scanner access has been updated.'}
        :{status:'cancelled',message:'Saved checkout cancelled. No matching payment was found. You can start a new one.'};
      if(released.settled)paid=await paidScanCredits(store,actor.account.id,state.spent);
    }
    const summary=()=>({admin:actor.admin,orders,settled,...(paymentCheck?{pending:orders.length>0,paymentCheck}:{}),tier:currentTier(),expires,free:introEnabled()&&!state.freeUsed,remaining:Math.max(0,currentTier().daily-(state.day===day()?state.used:0)),paid,payment:payment&&{...payment,memo,monthlyMemo:'POT-MONTH:'+actor.account.id},wallet:actor.address});
    if(!input||input.action==='payment-status')return summary();
    if(input.action==='cancel-checkout')return {...summary(),voided:settled!==true};
    if(input.action==='reopen'){
      if(typeof input.id!=='string'||!/^[0-9a-f-]{36}$/.test(input.id))throw fail('Invalid saved report.',400);
      const saved=await reopenChainJob(store,actor.account.id,input.id);
      if(!saved)throw fail('Saved report unavailable for this account.',404);
      return {...summary(),results:saved.results,cost:saved.cost,replayed:true};
    }
    if(input.action==='redeem'){
      if(!payment)throw fail('Paid credits are not enabled.',409);
      if(!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(input.signature))throw fail('Enter a valid Solana transaction signature.',400);
      const tx=await rpc('getTransaction',[input.signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}]);
      const msg=tx?.transaction?.message;
      const keys=paymentAccountKeys(tx);
      const memos=msg?.instructions?.filter((ix:any)=>ix.programId==='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
      const monthly=memos?.[0]?.parsed==='POT-MONTH:'+actor.account.id;
      const memoOk=memos?.length===1&&(monthly||memos[0].parsed===memo)&&tx?.transaction?.signatures?.[0]===input.signature;
      const transfers=msg?.instructions?.filter((ix:any)=>ix.programId==='11111111111111111111111111111111'&&ix.parsed?.type==='transfer'&&ix.parsed.info.source===actor.address&&ix.parsed.info.destination===payment.address);
      if(!keys||!memoOk||actor.address===payment.address||!keys.some((k:any)=>k.pubkey===actor.address&&k.signer)||transfers?.length!==1)throw fail('A finalized transfer from your signed-in wallet with the matching memo is required.',400);
      const lamports=transfers[0].parsed.info.lamports;
      const recipient=keys.findIndex((k:any)=>k.pubkey===payment.address);
      if(recipient<0||keys[recipient].writable===false||!(tx.meta.postBalances[recipient]-tx.meta.preBalances[recipient]>=lamports))throw fail('Treasury receipt could not be verified.',400);
      if(monthly){
        if(lamports!==payment.price*monthlyCreditPrice)throw fail('Monthly payment does not match the listed price.',400);
        const next=monthlyExpiry(expires,Date.now());
        const inserted=await insertLeasedCreditReceipt(store,key,owner,monthlyKey+input.signature,next);
        if(inserted)expires=next;
        return summary();
      }
      const credits=lamports/payment.price;
      if(!Number.isSafeInteger(credits)||credits<1)throw fail('Payment must equal a whole number of scan credits.',400);
      const inserted=await insertLeasedCreditReceipt(store,key,owner,receiptKey+input.signature,credits);
      if(inserted)paid+=credits;
      return summary();
    }
    if(input.action!=='scan'||!terms)throw fail('Choose Solana for a new scan.',400);
    const chains=input.chains as SetupNetwork[], scanDay=billing.day;
    const replay=await completedChainJob(store,actor.account.id,input.id,terms,owner);
    if(replay)return {...summary(),results:replay.results,cost:replay.cost,replayed:true};
    const quote=actor.admin ? {admin:chains.length,included:0,free:0,cost:0,allowed:true}
      : quoteScan(tier,{...state,freeUsed:!introEnabled()||state.freeUsed},paid,chains.length,scanDay);
    const pending=await beginChainJob(store,billing,owner,input.id,terms,quote);
    if(pending.completed)return {...summary(),results:pending.job.results,cost:pending.job.cost,replayed:true};
    const seen=terms.report===rankedScanMode?await recentRankedSnapshots(store,actor.account.id,180):null;
    const results=await Promise.all(chains.map(async chain=>{
      try{
        if(terms.report===rankedScanMode){
          const feed=await tokenScanner(chain,AbortSignal.timeout(18000));
          const now=Date.now()/1000,age=now-feed.checkedAt;
          if(feed.network!==chain||!Number.isFinite(age)||age < -5||age>120||!Array.isArray(feed.tokens))throw Error('Market data is not current');
          const windows=rankedBoards(feed.tokens.filter(token=>token.network===chain),now);
          const entries=Object.entries(windows) as [string, {count:number;rows:any[]}][];
          const tokens=entries.reduce<unknown[]>((best,[,board])=>board.rows.length>best.length?board.rows:best,[]);
          const buyerCoverage=Object.fromEntries(entries.map(([key,value])=>[key,rankedBuyerCoverage({
            checkedAt:feed.checkedAt,partial:feed.partial,poolsScanned:feed.poolsScanned,windowKey:key,
            rows:value.rows,qualified:value.count,shown:value.rows.length,
          })]));
          const covered={chain,checkedAt:feed.checkedAt,windows,partial:feed.partial,poolsScanned:feed.poolsScanned,buyerCoverage,
            sources:feed.sources.map(({label,status})=>({label,status}))};
          if(feed.partial||tokens.length<minimumRankedRows)return {...covered,tokens:[],
            windows:Object.fromEntries(Object.entries(windows).map(([key,value])=>[key,{count:value.count,rows:[]}])),
            error:feed.partial?'Some live sources did not respond. The remaining sample was too small to rank. No credit used.':feed.poolsScanned===0?'Market source responded, but no exact pools were available in this sample. No credit used.':
              'Fewer than five tokens qualified in each time window. No credit used.'};
          return {...covered,tokens,...(seen?.has(chain+':'+feed.checkedAt)?{reused:true}:{})};
        }
        const feed=chain==='solana'?await newlyBonded():await newPoolSetups(chain,AbortSignal.timeout(12000));
        const now=Date.now()/1000,age=now-feed.checkedAt;
        if(!Number.isFinite(feed.checkedAt)||!Number.isFinite(age)||age < -30||age > 180||!Array.isArray(feed.tokens))throw Error('Feed is not current');
        const sourceAsOf=chain==='solana'&&'sourceAsOf' in feed?feed.sourceAsOf:undefined;
        // A recent fetch does not establish that the launch provider has updated its feed.
        if(chain==='solana'&&(typeof sourceAsOf!=='number'||!Number.isFinite(sourceAsOf)||sourceAsOf<=0||
          now-sourceAsOf < -30||now-sourceAsOf > 120))throw Error('Launch source is not current');
        const tokens=feed.tokens.filter(t=>t&&typeof t.mint==='string'&&t.mint&&typeof t.pool==='string'&&t.pool&&
          Number.isInteger(t.rank?.score)&&t.rank!.score>=0&&t.rank!.score<=100).sort((a,b)=>b.rank!.score-a.rank!.score).slice(0,15);
        if(chain==='solana'&&'marketFailures' in feed&&feed.marketFailures&&!tokens.length)throw Error('No metrics');
        return {chain,checkedAt:feed.checkedAt,...(sourceAsOf===undefined?{}:{sourceAsOf}),tokens,partial:feed.truncated};
      }catch(error){
        const detail=error instanceof ProviderRateLimitError?
          'Market source cooling down. Try again in '+error.retryAfterSeconds+' seconds. No credit used.':
          error instanceof MarketRefreshInProgress?'Market data is refreshing. Try again in a few seconds. No credit used.':
          'Current '+setupNetworks[chain]+' market data is unavailable. This does not mean there are no tokens. No credit used.';
        return {chain,error:detail,tokens:[],...(error instanceof ProviderRateLimitError?{rateLimited:true}:{})};
      }
    }));
    const completed=await completeChainJob(store,billing,owner,pending,results);
    // New consumption lives only in the durable completed job, never a second debit to legacy state.spent.
    state=(await chainBillingState(store,actor.account.id,scanDay)).state;
    paid=await paidScanCredits(store,actor.account.id,state.spent);
    return {...summary(),results:completed.results,cost:completed.cost,...(completed.replayed?{replayed:true}:{})};
  }finally{await store.release(key,owner);}
}
async function route(req:Request){
  try{return Response.json(await handle(req),{headers});}
  catch(e:any){return Response.json({error:e.status?e.message:'Scan service temporarily unavailable.'},{status:e.status||503,headers});}
}
export const GET=route;
export const POST=route;
