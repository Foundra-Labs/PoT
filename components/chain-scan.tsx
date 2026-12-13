'use client';
import { beginScanAttempt } from '@/lib/proof/browser-activity.mjs';
import { rankedOutcome,scanProblem } from '@/lib/proof/scan-attempt.mjs';
import { WalletPicker } from './wallet-picker';
import { reviewSolanaPay, reviewWalletTransaction } from '@/components/wallet-review';
import { walletBrowserLinks } from '@/lib/proof/phantom-browse.mjs';
import { STAGING_ORIGIN } from '@/lib/proof/site-origins.mjs';
import { isMobileBrowser, prepareWalletChoices } from '@/lib/proof/wallet-connect.mjs';
import { isLiveScanNetwork } from '@/lib/proof/live-networks.mjs';
import {useEffect,useRef,useState} from 'react';
import {setupNetworks,type SetupNetwork} from '@/lib/proof/newly-bonded';
import {monthlyDailyScans} from '@/lib/proof/chain-plan.mjs';
import {decode58} from '@/lib/proof/core.mjs';
import {isSignature,scanPaymentStatusRequest} from '@/lib/proof/scan-payment.mjs';
import {approveScanPayment,buildScanPayment,freshScanBlockhash,readScanPaymentTrace,recordScanPaymentStep,SCAN_BLOCKHASH_REFRESH_MS,SCAN_PAYMENT_TRACE_KEY,scanPaymentAttemptKey,scanPaymentSettling,scanPaymentTraceText,scanWalletChoices} from '@/lib/proof/scan-wallet-payment.mjs';
import {inWalletBrowser} from '@/lib/proof/wallet-connect.mjs';
import {reviewLookupHref} from '@/lib/proof/lookup-links.mjs';
import {rankedScanMode} from '@/lib/proof/ranked-scan.mjs';
import RankedScanResults, {type RankedResult} from './ranked-scan-results';
import {readWalletSessionRevision} from '@/lib/proof/wallet-session-client.mjs';
import PoolChartButton from './pool-chart';
import styles from './newly-bonded.module.css';
import s from './chain-scan.module.css';

type Plan='single'|'monthly';
type PublicPlans={plans:{monthlyPrice:number;creditPackPrice:number}|null;intro:boolean};
type Invoice={wallet:string;plan:Plan;reference:string;treasury:string;lamports:number};
type ScanAccess={wallet:string;tier:{name:string;width:number};free:boolean;remaining:number;paid:number;expires:number;
  admin?:boolean;orders:Invoice[];payment:{price:number;monthlyPrice:number;creditPackPrice?:number}|null};
type PendingScan={version:1;wallet:string;id:string;chains:SetupNetwork[];maxCredits:number;report?:typeof rankedScanMode};
type HistoryRow={id:string;cost:number;chains:SetupNetwork[];completedAt:string;report?:string};
type PaymentStatus={settled?:boolean;pending?:boolean;orders?:Invoice[];paymentCheck?:{message?:string;status?:string}};
const pendingKey=(wallet:string)=>'pot-chain-scan-pending-v1:'+wallet;
const isAddress=(value:unknown):value is string=>{
  if(typeof value!=='string'||!/^([1-9A-HJ-NP-Za-km-z]){32,44}$/.test(value))return false;
  try{return decode58(value).length===32;}catch{return false;}
};
const isAccess=(data:any):data is ScanAccess=>isAddress(data?.wallet)&&typeof data?.tier?.name==='string'&&
  Number.isInteger(data.tier.width)&&data.tier.width>=1&&data.tier.width<=3&&
  Number.isSafeInteger(data.remaining)&&data.remaining>=0&&Number.isSafeInteger(data.paid)&&data.paid>=0&&typeof data.free==='boolean';

/** Keep the original spending ceiling after a lost response, including after a reload. */
export function readPendingScan(storage:Pick<Storage,'getItem'>,wallet:string):PendingScan|null{
  try{
    const value=JSON.parse(storage.getItem(pendingKey(wallet))||'null');
    if(value?.version!==1||value.wallet!==wallet||!isAddress(wallet)||typeof value.id!=='string'||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.id)||
      !Number.isSafeInteger(value.maxCredits)||value.maxCredits<0||value.maxCredits>3||
      (value.report!==undefined&&value.report!==rankedScanMode)||
      !Array.isArray(value.chains)||value.chains.length<1||value.chains.length>3||
      new Set(value.chains).size!==value.chains.length||value.chains.some((chain:unknown)=>!isLiveScanNetwork(chain)))return null;
    return value;
  }catch{return null;}
}
export function lamportsText(value:number){
  if(!Number.isSafeInteger(value)||value<=0)return null;
  const text=String(value).padStart(10,'0'),fraction=text.slice(-9).replace(/0+$/,'');
  return text.slice(0,-9)+(fraction?'.'+fraction:'');
}
export function scanPaymentLink(order:Invoice|undefined,wallet:string|undefined){
  const amount=order&&lamportsText(order.lamports);
  if(!order||!amount||order.wallet!==wallet||!isAddress(order.wallet)||!isAddress(order.treasury)||
    order.wallet===order.treasury||!isAddress(order.reference)||!['single','monthly'].includes(order.plan))return null;
  return 'solana:'+order.treasury+'?'+new URLSearchParams({amount,memo:'POT-ORDER:'+order.reference,
    reference:order.reference,label:order.plan==='monthly'?'Proof of Touch monthly pass':'Proof of Touch chain credits'});
}
const STAGING_SIGN_IN='Staging sign-in expired, reload to sign in again';
const BLOCKHASH_WAIT='A fresh Solana blockhash is not ready. Pay stays off until one is prepared.';
type PreparedBlockhash={blockhash:string;at:number;reference:string;previousSignature?:string};
function rememberedPaymentMessage(){
  try{if(typeof window==='undefined')return '';return scanPaymentTraceText(readScanPaymentTrace(window.sessionStorage));}
  catch{return '';}
}
function stagingExpired(data:any){return data?.error==='staging_session_expired';}

export function paymentStatusMessage(data:PaymentStatus){
  if(data.settled===true)return data.orders?.length
    ? 'Payment confirmed. Your access is updated; another checkout is still pending.'
    : 'Payment confirmed. Your scanner access is ready.';
  if(typeof data.paymentCheck?.message==='string'&&data.paymentCheck.message)return data.paymentCheck.message;
  return data.pending||data.orders?.length?'Payment is not finalized yet. You can check again or paste its transaction signature below.'
    :'No outstanding payment was found. Your access has been refreshed.';
}

type WalletChoice={id:string;name:string;provider:any;remote?:boolean};
export function ScanCheckout({access,guest,loading,busy,plan,onCheckout,onCheck,onCopy,signature,onSignature,paymentMessage,
  choices=[],selected='',onSelect,onRefreshWallets,onApprove,onCancel,attempt='',manualRequest='',catalog,onCheckRetry,retryReady=false,blockhashReady=false}: {
  access:ScanAccess|null;guest:boolean;loading:boolean;busy:string;plan:Plan;onCheckout:(plan:Plan)=>void;
  onCheck:(signature?:string)=>void;onCopy:(link:string)=>void;signature:string;onSignature:(value:string)=>void;paymentMessage:string;
  choices?:WalletChoice[];selected?:string;onSelect?:(id:string)=>void;onRefreshWallets?:()=>void;onApprove?:()=>void;onCancel?:()=>void;
  attempt?:string;manualRequest?:string;catalog?:PublicPlans|null;onCheckRetry?:()=>void;retryReady?:boolean;blockhashReady?:boolean;
}){
  const [payPicker,setPayPicker]=useState(false);
  async function openPayPicker(){
    try{await prepareWalletChoices(typeof window==='undefined'?undefined:window);}catch{/* the picker still explains the empty result */}
    onRefreshWallets?.();
    setPayPicker(true);
  }
  const monthly=plan==='monthly',payment=access?.payment,order=access?.orders?.find(value=>value.plan===plan);
  const quote=order?.lamports??(payment?(monthly?payment.monthlyPrice:payment.creditPackPrice??payment.price*3):null);
  const amount=quote===null?null:lamportsText(quote),payLink=scanPaymentLink(order,access?.wallet);
  const wallet=choices.find(choice=>choice.id===selected);
  const receipt=isSignature(attempt)?attempt:'';
  const planButton=(target:Plan,label:string)=>{
    const saved=access?.orders?.some(value=>value.plan===target);
    if(guest)return <a className="outline-button" href={'/?view=account&connect=1&next='+encodeURIComponent('?view=credits&plan='+target)}>Sign in to buy {target==='single'?'credits':'Pro'}</a>;
    const quoteAvailable=target==='single'
      ? Boolean(lamportsText(payment?.creditPackPrice??(payment?payment.price*3:0)))
      : Boolean(lamportsText(payment?.monthlyPrice??0));
    return <button type="button" className="outline-button" disabled={!!busy||(!saved&&!quoteAvailable)}
      onClick={()=>onCheckout(target)}>{saved?'View saved checkout':busy==='checkout'&&target===plan?'Saving checkout…':label}</button>;
  };
  const proPrice=lamportsText(payment?.monthlyPrice??catalog?.plans?.monthlyPrice??0);
  const packPrice=lamportsText(payment?.creditPackPrice??(payment?payment.price*3:catalog?.plans?.creditPackPrice??0));
  return <section id="add-scan-credits" tabIndex={-1} className={'workspace-panel workspace-block '+s.checkout} aria-label="Paid scanner access">
    <h2>Choose your plan</h2>
    <p>Pay in SOL from your wallet. No automatic renewals. You don’t need to buy or hold POT.</p>
    <div className={s.planGrid} role="group" aria-label="Compare plans">
      <article className={s.planCard}>
        <h3>Starter</h3><p className={s.planPrice}>0 SOL</p>
        <ul><li>Live market preview and public investigation receipts</li>
          {(access?.free||(!access&&catalog?.intro))&&<li>One introductory ranked report per account</li>}</ul>
        <a className="outline-button" href="/">Open the preview</a>
      </article>
      <article className={s.planCard} data-selected={monthly}>
        <h3>Pro</h3><p className={s.planPrice}>{proPrice?proPrice+' SOL':'—'} <small>/ 30 days</small></p>
        <ul><li>Full Solana workspace and Daily Deep Scan</li><li>{monthlyDailyScans} ranked reports per day</li><li>Manual renewal only</li></ul>
        {planButton('monthly','Buy Pro pass')}
      </article>
      <article className={s.planCard} data-selected={!monthly}>
        <h3>Pay as you go</h3><p className={s.planPrice}>{packPrice?packPrice+' SOL':'—'} <small>once</small></p>
        <ul><li>3 scan credits for 3 ranked Solana reports</li><li>Reopen saved reports without paying again</li><li>No expiration or Pro access</li></ul>
        {planButton('single','Buy 3 credits')}
      </article>
    </div>
    {order&&<h3 id="scan-checkout-review" tabIndex={-1}>Checkout: {monthly?'Pro pass':'3 scan credits'}</h3>}
    {order&&amount&&<p><strong>{amount} SOL</strong>{monthly?' for 30 days':' once'} · network fee shown by your wallet.</p>}
    {paymentMessage&&<p role="status">{paymentMessage}</p>}
    {!!access?.expires&&access.expires>Date.now()&&<p>Monthly access through {new Date(access.expires).toLocaleString()}.</p>}
    {order?<>{payLink?<>
      <div className={s.details} aria-label="Saved payment details">
        <h4>{attempt?'Check your payment':'Review your payment'}</h4>
        <p>{monthly?'30 days of Pro access':'3 scan credits'} · Solana</p>
        <dl><dt>Paying wallet</dt><dd><code>{order.wallet}</code></dd>
          <dt>Recipient</dt><dd><code>{order.treasury}</code></dd></dl>
        <details><summary>Order reference</summary><code>{order.reference}</code></details>
      </div>
      {attempt&&busy!=='wallet-payment'&&<p>{retryReady
        ? 'The previous transaction was not found after its expiry window. You can open one fresh wallet confirmation.'
        : attempt==='external'
          ? 'A Solana Pay request was prepared. Check payment status after approval. Do not pay again.'
        : attempt==='pending'
          ? 'No receipt came back from your wallet. This does not mean the payment failed. Check payment status or look in wallet activity. Do not pay again.'
          : 'Your wallet returned a transaction ID. Check payment status to see if Solana finalized it. Do not pay again.'}</p>}
      {(!attempt||retryReady)&&<>
        <div className={s.walletPicker}>
          <p>Review the transfer in your wallet. Check the recipient, amount, and network fee before confirming.</p>
          {choices.length>1&&<>
            <label htmlFor="scan-payment-wallet">Pay with</label>
            <select id="scan-payment-wallet" value={selected} onChange={event=>onSelect?.(event.target.value)} disabled={!!busy}>
              <option value="">Choose a Solana wallet</option>{choices.map(choice=><option key={choice.id} value={choice.id}>{choice.name}</option>)}
            </select>
          </>}
          {!choices.length&&<p>No compatible browser wallet is connected to this checkout address. Open this page in your wallet’s browser or connect that address, then refresh the list.</p>}
          <div className={s.actions}>
            {choices.length>0&&blockhashReady!==true&&<p role="status">{BLOCKHASH_WAIT}</p>}
            {choices.length>0&&<button type="button" className="primary-button" disabled={!!busy||!wallet||blockhashReady!==true} onClick={onApprove}>
              {busy==='payment-review'?'Review payment…':busy==='wallet-payment'?'Waiting for wallet…':wallet?(retryReady?'Retry with ':'Checkout with ')+wallet.name:'Checkout with wallet'}
            </button>}
            {!choices.length&&<>
              <button type="button" className="outline-button" disabled={!!busy} onClick={()=>{void openPayPicker();}}>Choose a wallet</button>
              <button type="button" className="outline-button" disabled={!!busy} onClick={onRefreshWallets}>Refresh wallet list</button>
              <a className="workspace-text-link" href="/?view=account">Change signed-in wallet</a>
            </>}
            {choices.length>1&&<button type="button" className="outline-button" disabled={!!busy} onClick={()=>{void openPayPicker();}}>Choose a wallet</button>}
          </div>
        </div>
      </>}
      {receipt&&<div className={s.details}>
        <dl><dt>Transaction ID</dt><dd><code>{receipt}</code></dd></dl>
        {onCheckRetry&&!retryReady&&<button type="button" className="outline-button" disabled={!!busy}
          onClick={onCheckRetry}>{busy==='payment-retry-check'?'Checking expiry…':'Check if I can retry'}</button>}
        <a className="outline-button" href={'https://explorer.solana.com/tx/'+receipt}
          target="_blank" rel="noopener noreferrer">View on Solana Explorer</a>
      </div>}
      <div className={s.actions}>
        <button type="button" className="outline-button" disabled={!!busy} onClick={onCancel}>
          {busy==='cancel-checkout'?'Checking Solana before cancelling…':'Cancel this checkout'}
        </button>
      </div>
      <WalletPicker open={payPicker} title="Choose a wallet" labelId="wallet-picker-checkout" wallets={choices}
        deepLinks={!choices.length && typeof window!=='undefined' && isMobileBrowser(window) ? walletBrowserLinks(window.location.href) : []}
        message={!choices.length ? 'No compatible browser wallet is connected to this checkout address. Open this page in your wallet’s browser or connect that address, then refresh the list.' : ''}
        busy={!!busy} onClose={()=>setPayPicker(false)} onChoose={choice=>{onSelect?.(choice.id);setPayPicker(false);}}/>
      {!attempt&&!choices.length&&<details className={s.details}><summary>Use a Solana Pay request</summary>
        <p>Use this only if your wallet supports importing Solana Pay requests and does not connect here. Pay from the same wallet shown above. Do not send SOL manually or pay twice.</p>
        <button type="button" className="outline-button" disabled={!!busy} onClick={()=>onCopy(payLink)}>Review Solana Pay request</button>
      </details>}
      {attempt==='external'&&manualRequest===payLink&&<label>Solana Pay request<input readOnly value={payLink} onFocus={event=>event.currentTarget.select()}/></label>}
      </>:<p role="alert">This saved checkout could not be read. Reload access before attempting payment.</p>}</>:
      loading?<p>Checking payment availability…</p>:guest?<p>Sign in to check payment availability.</p>:
      !payment?<p>New credit purchases are unavailable.</p>:null}
    {!!access?.orders?.length&&<details className={s.recovery} open={Boolean(attempt)||undefined}>
      <summary>Payment recovery</summary>
      <p>Already approved a payment? Check its status before paying again. Your pending checkout stays saved when you leave this page.</p>
      <button type="button" className="outline-button" disabled={!!busy} onClick={()=>onCheck()}>{busy==='payment-status'?'Checking payment…':'Check payment status'}</button>
      <form onSubmit={event=>{event.preventDefault();onCheck(signature.trim());}}>
        <label htmlFor="chain-payment-signature">Recover with transaction signature</label>
        <input id="chain-payment-signature" value={signature} onChange={event=>onSignature(event.target.value)} maxLength={88} autoComplete="off" spellCheck={false}
          aria-describedby="chain-payment-signature-help" placeholder="Paste the signature from your wallet receipt"/>
        <p id="chain-payment-signature-help">Only a finalized payment matching your saved checkout can add access.</p>
        <button className="outline-button" disabled={!!busy||!signature.trim()}>Verify payment receipt</button>
      </form>
    </details>}
  </section>;
}

export default function ChainScan({checkoutOnly=false, copyAddress}:{checkoutOnly?:boolean;copyAddress?:(address:string)=>Promise<void>}={}){
  const copyToken=copyAddress??(async value=>{try{await navigator.clipboard.writeText(value);}catch{setMessage('Could not copy the address from this browser.');}});
  const chains:SetupNetwork[]=['solana'];
  const [access,setAccess]=useState<ScanAccess|null>(null);
  const [results,setResults]=useState<any[]>([]),[message,setMessage]=useState(''),[busy,setBusy]=useState('access');
  const [catalog,setCatalog]=useState<PublicPlans|null>(null);
  const [plan,setPlan]=useState<Plan>(checkoutOnly?'monthly':'single'),[guest,setGuest]=useState(false),[paymentMessage,setPaymentMessage]=useState(rememberedPaymentMessage);
  const [signature,setSignature]=useState(''),[recovery,setRecovery]=useState<PendingScan|null>(null),[storageIssue,setStorageIssue]=useState(false);
  const [manualRequest,setManualRequest]=useState('');
  const [retryReceipt,setRetryReceipt]=useState<{reference:string;signature:string}|null>(null);
  const [lookup,setLookup]=useState('');
  const [toolsOpen, setToolsOpen] = useState(false);
  const caseUrl=isAddress(lookup.trim())?reviewLookupHref({kind:'token',address:lookup.trim()}):null;
  const [history,setHistory]=useState<HistoryRow[]>([]),[historyStatus,setHistoryStatus]=useState(''),[reportId,setReportId]=useState('');
  const historyRequest=useRef<AbortController|null>(null);
  const active=useRef<AbortController|null>(null),mounted=useRef(false),current=useRef<ScanAccess|null>(null);
  const approving=useRef(false),focusCheckout=useRef(false);
  const [prepared,setPrepared]=useState<PreparedBlockhash|null>(null);
  const orderRef=useRef<Invoice|undefined>(undefined),retrySignatureRef=useRef<string|undefined>(undefined);
  const [choices,setChoices]=useState<WalletChoice[]>([]),[selected,setSelected]=useState('');
  const order=access?.orders?.find(value=>value.plan===plan);
  function attemptFor(value:Invoice|undefined){
    try{return value&&typeof window!=='undefined'?window.localStorage?.getItem(scanPaymentAttemptKey(value))||'':'';}catch{return '';}
  }
  const attempt=attemptFor(order);
  const staging=(typeof document!=='undefined'&&document.documentElement?.dataset?.staging==='1')||(typeof location!=='undefined'&&location.origin===STAGING_ORIGIN);
  const canCheckRetry=staging&&!!order&&isSignature(attempt);
  const retryReady=canCheckRetry&&!!retryReceipt&&retryReceipt.reference===order?.reference&&retryReceipt.signature===attempt;
  orderRef.current=order;retrySignatureRef.current=retryReady?attempt:undefined;
  function usableBlockhash(previousSignature?:string){
    if(!prepared||!order||prepared.reference!==order.reference||(prepared.previousSignature||undefined)!==previousSignature)return null;
    return freshScanBlockhash(prepared);
  }
  function refreshWallets(){
    const next=scanWalletChoices(window,current.current?.wallet);
    setChoices(next);
    setSelected(value=>{
      if(next.some(choice=>choice.id===value))return value;
      const local=next.filter(choice=>!choice.remote);
      if(inWalletBrowser(window)&&local.length===1)return local[0].id;
      return next.length===1?next[0].id:'';
    });
  }

  function retainPending(value:PendingScan|null,wallet?:string){
    setRecovery(value);
    try{
      const address=value?.wallet||wallet;if(!address)return;
      if(value)sessionStorage.setItem(pendingKey(address),JSON.stringify(value));else sessionStorage.removeItem(pendingKey(address));
      setStorageIssue(false);
    }catch{if(value)setStorageIssue(true);}
  }
  function acceptAccess(data:ScanAccess){
    const previous=current.current;
    const changed=previous?.wallet!==data.wallet;
    current.current=data;setAccess(data);
    if(previous?.paid!==data.paid||previous?.expires!==data.expires)window.dispatchEvent(new Event('pot-scan-credits-changed'));
    if(changed){
      historyRequest.current?.abort();setHistory([]);setHistoryStatus('');setReportId('');setResults([]);setSignature('');setSelected('');
      let saved:PendingScan|null=null;
      try{saved=readPendingScan(sessionStorage,data.wallet);}catch{}
      setRecovery(saved);
    }
  }
  async function request(body?:any,background=false,external?:AbortSignal,scanEntry='ranked'){
    if(active.current||!mounted.current)return;
    const controller=new AbortController();active.current=controller;
    const action=body?.action||'access';setBusy(action);
    const finish=action==='scan'?beginScanAttempt('ranked',scanEntry):undefined;
    if(action==='payment-status'){if(!background)setPaymentMessage('Checking for a finalized payment…');}
    else if(action==='payment-retry-check'){setRetryReceipt(null);setPaymentMessage('Checking the previous attempt on Solana…');}
    else if(action==='cancel-checkout')setPaymentMessage('Checking Solana for a payment before cancelling this checkout…');
    else setMessage('');
    if(action==='scan')setResults([]);
    try{
      const response=await fetch('/api/chain-scans',{
        cache:'no-store',credentials:'same-origin',
        ...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(action==='scan'?35000:20000),...(external?[external]:[])]),
      });
      const data=await response.json().catch(()=>null) as any;
      if(!mounted.current||active.current!==controller||external?.aborted)return;
      if(response.status===401&&stagingExpired(data)){
        setMessage(STAGING_SIGN_IN);
        if(checkoutOnly||action==='payment-status'||action==='payment-retry-check'||action==='checkout'||action==='cancel-checkout')setPaymentMessage(STAGING_SIGN_IN);
        return;
      }
      if(response.status===401){current.current=null;historyRequest.current?.abort();setHistory([]);setHistoryStatus('');setReportId('');setAccess(null);setResults([]);setGuest(true);setRecovery(null);}
      else setGuest(false);
      if(!response.ok||!data)throw Object.assign(Error(data?.error||'The scan service could not be reached. Try again.'),{status:response.status});
      if(action==='payment-retry-check'){
        setRetryReceipt(data.retry==='ready'?{reference:body.reference,signature:body.previousSignature}:null);
        setPaymentMessage(data.retry==='ready'?'Retry is available. No payment has been sent.':
          data.retry==='waiting'?'Waiting for the previous transaction to expire. Check again in a minute.':
          data.retry==='check-payment'?'Solana shows activity for this order. Check payment status; do not pay again.':
          'Solana could not verify expiry. The old attempt is still locked.');
        return;
      }
      if(action==='cancel-checkout'&&(data.voided===true||data.settled===true)){
        const saved=current.current?.orders?.find(value=>value.reference===body.reference);
        if(saved)try{
          const key=scanPaymentAttemptKey(saved);
          window.localStorage.removeItem(key);
          window.localStorage.removeItem(key+':submittedAt');
        }catch{/* The new checkout uses a different reference. */}
        setSignature('');setRetryReceipt(null);
      }
      if(data.order){
        const previous=current.current;
        if(previous)acceptAccess({...previous,orders:[...(previous.orders||[]).filter(value=>value.plan!==data.order.plan),data.order]});
        setPaymentMessage('Checkout saved. No payment has been sent.');return;
      }
      if(isAccess(data))acceptAccess(data);
      else if(data.pending&&Array.isArray(data.orders)&&current.current)acceptAccess({...current.current,orders:data.orders});
      else throw Error('The scan service returned incomplete access details. Reload access.');
      if(action==='payment-status'||action==='cancel-checkout'){
        if(action==='cancel-checkout'&&data.voided===true)setPaymentMessage('Saved checkout cancelled. No matching payment was found. You can start a new one.');
        else if(!background||data.settled)setPaymentMessage(paymentStatusMessage(data));
        if(data.settled){setSignature('');setRetryReceipt(null);}
      }
      if(Array.isArray(data.results)){
        if(action==='scan')retainPending(null,data.wallet);
        setReportId(body?.id||'');setResults(data.results);
        if(action==='reopen')setToolsOpen(false);
        if(action==='scan'){finish?.(rankedOutcome(data.results));void loadHistory();}
        setMessage(data.replayed?'Saved scan reopened. No new credits used.':'Scan finished and saved. '+data.cost+' paid '+(data.cost===1?'credit':'credits')+' used.');
      }else if(action==='scan'){throw Error('The report was missing. Recover the same scan to check its result.');}
    }catch(error:any){
      if(!mounted.current||active.current!==controller||external?.aborted)return;
      finish?.(scanProblem(error));
      const text=error?.name==='TimeoutError'||error?.name==='AbortError'
        ? action==='scan'?'The scan response timed out. Recover the same scan below to check its result and avoid a duplicate charge.'
          :'The service took too long to respond. You can try again.'
        : error?.message||'The scan service is unavailable.';
      if(action==='payment-status'||action==='payment-retry-check'||action==='cancel-checkout')setPaymentMessage(text);else setMessage(text);
    }finally{
      if(active.current===controller){active.current=null;if(mounted.current)setBusy('');}
    }
  }
  useEffect(()=>{
    mounted.current=true;
    if(checkoutOnly&&new URLSearchParams(window.location?.search).get('plan')==='single')setPlan('single');
    void request();
    const changed=()=>{active.current?.abort();active.current=null;current.current=null;setAccess(null);setResults([]);setPaymentMessage(rememberedPaymentMessage());setSelected('');setChoices([]);historyRequest.current?.abort();setHistory([]);setHistoryStatus('');setReportId('');setRecovery(null);void request();};
    window.addEventListener('pot-wallet-session-changed',changed);
    return()=>{mounted.current=false;active.current?.abort();active.current=null;historyRequest.current?.abort();window.removeEventListener('pot-wallet-session-changed',changed);};
  },[]);
  useEffect(()=>{
    if(!checkoutOnly||!guest)return;
    const controller=new AbortController();
    void fetch('/api/chain-scans?plans=1',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]),cache:'no-store'})
      .then(async response=>response.ok?await response.json() as PublicPlans:null)
      .then((data:PublicPlans|null)=>{if(data&&!controller.signal.aborted)setCatalog(data);})
      .catch(()=>{});
    return()=>controller.abort();
  },[checkoutOnly,guest]);
  useEffect(()=>{
    if(!focusCheckout.current||!order)return;
    focusCheckout.current=false;
    document.getElementById('scan-checkout-review')?.focus();
  },[order]);
  const pendingRefs=access?.orders?.map(order=>order.reference).join(',')||'';
  useEffect(function watchScanWallets(){
    const listen=()=>{if(checkoutOnly&&current.current?.orders?.length)refreshWallets();};
    listen();window.addEventListener('focus',listen);return()=>window.removeEventListener('focus',listen);
  },[checkoutOnly,pendingRefs,access?.wallet]);
  useEffect(()=>{
    if(!checkoutOnly||!pendingRefs||guest)return;
    let stopped=false,running=false,timer:ReturnType<typeof setTimeout>;
    const controller=new AbortController();
    async function check(){
      if(stopped||running)return;
      clearTimeout(timer);
      if(document.hidden||active.current||approving.current){timer=setTimeout(check,10000);return;}
      running=true;
      try{
        // A saved quote alone does not mean a payment was attempted. Do not
        // disable checkout controls to poll Solana while the buyer is reviewing.
        if(current.current?.orders.some(value=>attemptFor(value)))
          await request(scanPaymentStatusRequest(current.current,attemptFor),true,controller.signal);
      }
      finally{running=false;if(!stopped)timer=setTimeout(check,10000);}
    }
    timer=setTimeout(check,10000);document.addEventListener('visibilitychange',check);window.addEventListener('focus',check);
    return()=>{stopped=true;controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',check);window.removeEventListener('focus',check);};
  },[checkoutOnly,pendingRefs,guest]);
  useEffect(function prefetchScanBlockhash(){
    if(!checkoutOnly)return;
    let stopped=false,running=false,timer:ReturnType<typeof setTimeout>|undefined,latest:PreparedBlockhash|null=null;
    const load=async()=>{
      if(stopped||running)return;
      const currentOrder=orderRef.current,previousSignature=retrySignatureRef.current;
      if(!currentOrder)return;
      clearTimeout(timer);running=true;
      try{
        const response=await fetch('/api/chain-scans',{method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'content-type':'application/json'},
          body:JSON.stringify({action:'payment-blockhash',reference:currentOrder.reference,...(previousSignature?{previousSignature}:{})}),
          signal:AbortSignal.timeout(12000)});
        const data=await response.json().catch(()=>null) as {blockhash?:string;error?:string}|null;
        if(stopped||!mounted.current)return;
        if(response.status===401&&stagingExpired(data)){setMessage(STAGING_SIGN_IN);setPaymentMessage(STAGING_SIGN_IN);return;}
        if(orderRef.current?.reference!==currentOrder.reference||retrySignatureRef.current!==previousSignature)return;
        if(!response.ok||typeof data?.blockhash!=='string'){if(latest&&!freshScanBlockhash(latest)){latest=null;setPrepared(null);}return;}
        const next:PreparedBlockhash={blockhash:data.blockhash,at:Date.now(),reference:currentOrder.reference,...(previousSignature?{previousSignature}:{})};
        if(freshScanBlockhash(next)!==data.blockhash)return;
        latest=next;setPrepared(next);
        try{recordScanPaymentStep(window.sessionStorage,'blockhash-ok');}catch{/* Diagnostic only. */}
      }catch{/* Pay stays off until a later refresh succeeds. */}
      finally{running=false;if(!stopped)timer=setTimeout(load,SCAN_BLOCKHASH_REFRESH_MS);}
    };
    const visible=()=>{
      if(stopped||document.visibilityState!=='visible')return;
      const same=latest&&latest.reference===orderRef.current?.reference&&(latest.previousSignature||undefined)===(retrySignatureRef.current||undefined);
      if(!same||!freshScanBlockhash(latest))void load();
    };
    void load();document.addEventListener('visibilitychange',visible);
    return()=>{stopped=true;clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
  },[checkoutOnly,order?.reference,retryReady]);
  const included=access&&chains.length<=access.tier.width?Math.min(chains.length,access.remaining):0;
  const cost=access?.admin ? 0 : Math.max(0,chains.length-included-(access?.free?1:0));
  async function loadHistory(){
    const wallet=current.current?.wallet;if(!wallet||!mounted.current)return;
    historyRequest.current?.abort();const controller=new AbortController();historyRequest.current=controller;
    setHistoryStatus('Loading saved scans…');
    try{
      const response=await fetch('/api/chain-scans?history=1',{cache:'no-store',credentials:'same-origin',
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
      const data=await response.json() as {history?:HistoryRow[]};
      if(!mounted.current||controller.signal.aborted||current.current?.wallet!==wallet)return;
      if(!response.ok||!Array.isArray(data.history))throw Error('Could not read saved scans.');
      setHistory(data.history);setHistoryStatus(data.history.length?'':'No saved scans yet.');
    }catch{if(mounted.current&&!controller.signal.aborted&&current.current?.wallet===wallet)setHistoryStatus('Saved scans could not load. Close and reopen to retry.');}
  }
  function scan(previous?:PendingScan){
    if(active.current||!current.current)return;
    const value=previous??{version:1,wallet:current.current.wallet,id:crypto.randomUUID(),chains:[...chains],maxCredits:cost,report:rankedScanMode};
    retainPending(value as PendingScan);
    void request({action:'scan',id:value.id,chains:value.chains,maxCredits:value.maxCredits,...(value.report?{report:value.report}:{})},false,undefined,previous?'recovery':'ranked');
  }
  function cancelCheckout(){
    if(!order||approving.current||active.current)return;
    try{
      if(scanPaymentSettling(window.localStorage,order)){
        setPaymentMessage('A payment may still be confirming. Check its status and wait two minutes before cancelling.');
        return;
      }
    }catch{setPaymentMessage('Your browser could not read the payment status. Check your wallet activity first.');return;}
    void request({action:'cancel-checkout',plan:order.plan,reference:order.reference});
  }
  async function copyPaymentLink(link:string){
    if(!order||approving.current||active.current||link!==scanPaymentLink(order,current.current?.wallet))return;
    const revision=readWalletSessionRevision();
    const stillCurrent=()=>mounted.current&&readWalletSessionRevision()===revision&&
      current.current?.wallet===order.wallet&&orderRef.current?.reference===order.reference&&!attemptFor(order);
    approving.current=true;
    setBusy('payment-review');
    try{
      await reviewSolanaPay(order.reference,{
        payer:order.wallet,recipient:order.treasury,amount:lamportsText(order.lamports)+' SOL',
      },stillCurrent,async()=>{
        if(!stillCurrent())throw Error('Check payment status before paying again.');
        // A payment made outside this browser can settle without a returned signature.
        window.localStorage.setItem(scanPaymentAttemptKey(order),'external');
        try{
          await navigator.clipboard.writeText(link);
          setPaymentMessage('Solana Pay request copied. Import it only in the paying wallet shown here.');
        }catch{
          setManualRequest(link);
          setPaymentMessage('Clipboard unavailable. Copy the reviewed Solana Pay request below.');
        }
      },'copy');
    }catch(error){
      if(mounted.current)setPaymentMessage((error as {code?:number})?.code===4001?
        'Payment review cancelled. No request was copied.':'Could not prepare the request. Check payment status before trying again.');
    }finally{
      approving.current=false;
      if(mounted.current&&!active.current)setBusy('');
    }
  }
  async function approvePayment(previousSignature?:string){
    if(!order||!scanPaymentLink(order,current.current?.wallet)||approving.current||active.current)return;
    const chosen=scanWalletChoices(window,order.wallet).find(value=>value.id===selected);
    if(!chosen){refreshWallets();setPaymentMessage('Choose a connected Solana wallet that matches this checkout.');return;}
    if((previousSignature!==undefined&&(!retryReady||attemptFor(order)!==previousSignature))||
        (previousSignature===undefined&&attemptFor(order))){
      setPaymentMessage('Check payment status before paying again.');return;
    }
    const blockhash=usableBlockhash(previousSignature);
    if(!blockhash){setPrepared(current=>current&&freshScanBlockhash(current)?current:null);setPaymentMessage(BLOCKHASH_WAIT);return;}
    approving.current=true;setBusy('payment-review');
    setPaymentMessage('Review the amount and recipient before opening '+chosen.name+'.');
    const revision=readWalletSessionRevision();
    const stillCurrent=()=>mounted.current&&readWalletSessionRevision()===revision&&
      current.current?.wallet===order.wallet&&orderRef.current?.reference===order.reference&&
      current.current?.orders?.some(value=>value.reference===order.reference)===true;
    let submitted='';
    let walletRequested=false;
    try{
      const transaction=buildScanPayment(order,blockhash);
      submitted=await reviewWalletTransaction({
        transaction,provider:chosen.provider,intent:{kind:'scan',reference:order.reference},stillCurrent,
        onApprove:(simulated,submit)=>{
          if(!freshScanBlockhash(prepared))throw Error('The payment review expired. Reopen checkout for a fresh review.');
          walletRequested=true;
          setBusy('wallet-payment');
          setPaymentMessage('Review the request in '+chosen.name+'.');
          return approveScanPayment({order,blockhash,simulated,submit,provider:chosen.provider,storage:window.localStorage,stillCurrent,previousSignature});
        },
      });
      if(stillCurrent()){setSignature(submitted);setPaymentMessage('Submitted. Checking for final confirmation.');}
      try{window.sessionStorage.removeItem(SCAN_PAYMENT_TRACE_KEY);}catch{/* Diagnostic only. */}
    }catch(reason){
      const error=reason as {code?:number;signature?:string;uncertain?:boolean;message?:string};
      if(mounted.current){
        if(error?.uncertain&&error.signature&&isSignature(error.signature)&&stillCurrent()){
          submitted=error.signature;
          setSignature(submitted);
        }
        setPaymentMessage(!walletRequested&&error?.code===4001?'Payment review cancelled. No payment was sent.':
          error?.message||'Payment could not be prepared.');
      }
    }finally{
      approving.current=false;
      if(mounted.current&&!active.current)setBusy('');
    }
    if(submitted&&stillCurrent())void request(scanPaymentStatusRequest(current.current,attemptFor,{reference:order.reference,signature:submitted}),true);
  }
  function beginCheckout(next:Plan){
    if(active.current||approving.current)return;
    setPaymentMessage('');
    const saved=current.current?.orders.find(value=>value.plan===next);
    if(saved&&next===plan){
      document.getElementById('scan-checkout-review')?.focus();
      return;
    }
    focusCheckout.current=true;
    setPlan(next);
    if(saved)return;
    void request({action:'checkout',plan:next});
  }
  const checkout=<ScanCheckout access={access} guest={guest} loading={busy==='access'} busy={busy} plan={plan}
    onCheckout={beginCheckout} onCheck={receipt=>void request(receipt?{action:'payment-status',signature:receipt}:scanPaymentStatusRequest(current.current,attemptFor))}
    onCopy={link=>void copyPaymentLink(link)} manualRequest={manualRequest} signature={signature} onSignature={setSignature} paymentMessage={paymentMessage}
    choices={choices} selected={selected} onSelect={setSelected} onRefreshWallets={refreshWallets}
    onApprove={()=>void approvePayment(retryReady?attempt:undefined)}
    onCancel={order?cancelCheckout:undefined}
    onCheckRetry={canCheckRetry&&order?()=>void request({action:'payment-retry-check',reference:order.reference,previousSignature:attempt}):undefined}
    retryReady={retryReady} attempt={attempt} catalog={catalog} blockhashReady={Boolean(usableBlockhash(retryReady?attempt:undefined))}/>;
  if(checkoutOnly)return <div className="workspace-stack">
    <header className="workspace-heading"><div><h1>Scanner access</h1><p>See what is included, check your credit balance, and manage paid scan access in one place.</p></div></header>
    {checkout}
    <section className="workspace-panel workspace-block" aria-label="Scan credit balance">
      <h2>Paid credit balance</h2>
      {access?<p role="status"><strong>{access.paid.toLocaleString()}</strong> paid {access.paid===1?'credit':'credits'} available.</p>:
        <p>{busy==='access'?'Loading balance…':guest?'Sign in with your wallet to see your balance.':'Balance unavailable.'}</p>}
      {message&&!guest&&<p role="status">{message}</p>}
      <div className={s.actions}><a className="outline-button" href="/?view=bonded&tab=scan">Open Solana scanner</a>
        {!access&&!busy&&!guest&&<button className="outline-button" onClick={()=>void request()}>Reload balance</button>}</div>
    </section>
    <section className="workspace-panel workspace-block"><h2>How access works</h2>
      <p>Each ranked report covers the 5-minute, 1-hour and 24-hour windows. Only a usable new report uses a credit or an included scan. Pro’s ranked allowance resets at midnight UTC. Wallet investigations have a separate refill timer.</p>
      <p>Holder discounts are not offered. The price on the plan is the price you pay in SOL.</p>
      <div className={s.actions}><a className="outline-button" href="/?view=tokens">Ranked reports</a><a className="outline-button" href="/?view=bonded&tab=latest">Launch feed</a><a className="outline-button" href="/?view=portfolio">Wallet research</a></div>
    </section>
  </div>;
  return <section className="workspace-panel scan-workspace scan-report" aria-label="Solana scanner">
    <header className="scan-heading">
      <h1>Ranked token reports</h1>
      <div className="scan-controls">
        {guest?<a className="outline-button" href="/?view=account">Sign in to scan</a>:!access&&!busy?<button className="outline-button" onClick={()=>void request()}>Reload access</button>:
      <button className="outline-button" disabled={!!busy||!access||!chains.length||!!recovery||cost>access.paid} onClick={()=>scan()}>{busy==='scan'?'Scanning…':busy==='access'?'Loading access…':'Scan Solana'+(access?.admin?' · included':cost?' · up to '+cost+' paid '+(cost===1?'credit':'credits'):'')}</button>}
        <button type="button" className="scan-menu-button" aria-expanded={toolsOpen} aria-controls="ranked-report-tools" onClick={() => setToolsOpen(!toolsOpen)}>Report tools</button>
      </div>
    </header>
    <div id="ranked-report-tools" className="scan-options scan-tools" hidden={!toolsOpen}>
      {access&&<details className={s.history} onToggle={event=>{if(event.currentTarget.open)void loadHistory();}}>
        <summary>Saved scans{history.length?' · '+history.length:''}</summary>
        <p>Reopen the original snapshot without using a credit. Showing up to 20 recent scans on this account.</p>
        {historyStatus&&<p role="status">{historyStatus}</p>}
        <ul>{history.map(entry=><li key={entry.id}><button type="button" className="outline-button" disabled={!!busy||entry.id===reportId}
          onClick={()=>void request({action:'reopen',id:entry.id})}>{new Date(entry.completedAt).toLocaleString()} · {entry.chains.map(chain=>setupNetworks[chain]).join(', ')} · {entry.cost} paid{entry.report===rankedScanMode?'':' · older scan'}</button></li>)}</ul>
      </details>}
      <details className={s.history}><summary>Investigate a specific Solana token</summary>
        <label className={s.rankFilter}>Contract address<input value={lookup} onChange={event=>setLookup(event.target.value)} maxLength={44} autoComplete="off" spellCheck={false} placeholder="Solana mint"/></label>
        {caseUrl?<a className="workspace-text-link" href={caseUrl}>Review token investigation</a>:lookup.trim()&&<p>Enter a valid Solana mint.</p>}
      </details>
      <details className={s.history}><summary>Access &amp; credits</summary>
        <p>{access ? access.admin ? 'Admin access · Scans do not use credits.' : access.tier.name+' · '+access.remaining+' daily chain scans remaining' : guest ? 'Sign in to see your balance.' : busy==='access' ? 'Loading credit balance…' : 'Credit balance unavailable.'}</p>
        {access && <p>{access.paid.toLocaleString()} paid {access.paid===1?'credit':'credits'}</p>}
        <a className="workspace-text-link" href="/?view=credits">{access?.admin?'Compare plans & credits':'Plans & credits'}</a>
      </details>
    </div>
    {recovery&&busy!=='scan'&&<aside className={s.recovery} aria-label="Interrupted scan">
      <p>A previous scan is awaiting confirmation: {recovery.chains.map(chain=>setupNetworks[chain]).join(', ')}. Recovering it keeps the original limit of {recovery.maxCredits} paid {recovery.maxCredits===1?'credit':'credits'}.</p>
      <div className={s.actions}><button className="outline-button" disabled={!!busy} onClick={()=>scan(recovery)}>Recover previous scan</button>
        <button className="workspace-text-link" disabled={!!busy} onClick={()=>retainPending(null,recovery.wallet)}>Use a new scan instead</button></div>
      <small>Starting a new scan does not cancel a previous attempt or undo credits it already used.</small>
      {storageIssue&&<p>Keep this page open to recover the scan. This browser could not save its retry reference.</p>}
    </aside>}
    {access&&cost>access.paid&&!recovery&&<p>This selection needs up to {cost} paid credits. {access.payment?<a className="workspace-text-link" href="/?view=credits">Add credits</a>:'New credit purchases are unavailable.'}</p>}
    {message&&<p role="status">{message}</p>}
    {results.some(result=>result.windows)?<RankedScanResults key={reportId} reportId={reportId} results={results as RankedResult[]} copyAddress={copyToken}/>:
    results.map(result=><section key={result.chain}><h3>{setupNetworks[result.chain as SetupNetwork]}</h3>{result.error?<p>{result.error==='Feed unavailable'?'Feed unavailable · no credit used':result.error}</p>:<>
      <small>Scanned {new Date(result.checkedAt*1000).toLocaleString()} · {result.partial?'Some sources returned':'Scan snapshot'}{typeof result.sourceAsOf==='number'?' · Source as of '+new Date(result.sourceAsOf*1000).toLocaleTimeString():''}</small>
      {!result.tokens.length&&<p>No qualifying setups in this scan.</p>}
      {result.tokens.map((token:any)=><div key={token.pool} className={styles.cardHeader}><PoolChartButton className="outline-button" target={{network:result.chain,pool:token.pool,mint:token.mint,name:token.name||token.symbol||token.mint,icon:token.icon}}>{token.symbol||token.name||token.mint.slice(0,8)} ↗</PoolChartButton><span>Setup score {token.rank.score}/100</span></div>)}</>}</section>)}
    {!results.length && !message && !recovery && <p className="scan-note">One scan ranks up to 20 Solana tokens for 5m, 1h and 24h.</p>}
  </section>;
}
