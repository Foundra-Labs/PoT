'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { normalizeBundleId } from '@/lib/proof/token-bundle.mjs';
import s from './token-overview.module.css';

type Result={mint:string;bundleId:string;status:string;slot:number|null;checked:number;total:number;matches:string[];checkedAt:number};
const outcomes:Record<string,string>={
  verified:'Verified receipt for this token',
  'not-found':'Receipt not found in recent Jito history',
  'no-match':'No balance change for this mint in the receipt',
  unverified:'Token match could not be verified',
  unavailable:'Bundle source unavailable',
};
export default function TokenBundleCheck({mint,url,onStatus}:{mint:string;url:string;onStatus:(verified:boolean)=>void}){
  const input=useId(),[value,setValue]=useState(''),[result,setResult]=useState<Result|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function check(event:FormEvent){
    event.preventDefault();
    const id=normalizeBundleId(value);
    if(!id||active.current)return;
    const controller=new AbortController();active.current=controller;
    const timer=setTimeout(()=>controller.abort(),12000);
    setBusy(true);setError('');setResult(null);onStatus(false);
    try{
      const response=await fetch(url+'&id='+encodeURIComponent(id),{cache:'no-store',credentials:'same-origin',signal:controller.signal});
      const data=await response.json() as Result&{error?:string};
      if(!response.ok)throw Error(data.error||'Bundle check failed. Try again.');
      if(data.mint!==mint||data.bundleId!==id||!Object.hasOwn(outcomes,data.status)||!Array.isArray(data.matches)||
        !Number.isSafeInteger(data.total)||data.total<0||data.total>5||!Number.isSafeInteger(data.checked)||data.checked<0||data.checked>data.total||
        !Number.isSafeInteger(data.checkedAt))throw Error('The source did not return a usable receipt.');
      setResult(data);onStatus(data.status==='verified');
    }catch(e){setError(controller.signal.aborted?'Bundle check timed out. Try again.':e instanceof Error?e.message:'Bundle check failed. Try again.');}
    finally{clearTimeout(timer);if(active.current===controller){active.current=null;setBusy(false);}}
  }
  return <section className={s.deployer} aria-label="Jito bundle receipt">
    <h3>Verify a Jito bundle receipt</h3>
    <p className={s.muted}>Opening concentration is not proof of a bundle. If you have a Jito bundle ID, check whether one of its finalized transactions changed this exact token’s balance. No scan credits used.</p>
    <form className={s.bundleForm} onSubmit={check}>
      <label htmlFor={input}>Jito bundle ID<input id={input} value={value} maxLength={64} placeholder="64-character hexadecimal ID" autoCapitalize="none" autoComplete="off" spellCheck={false}
        onChange={event=>{setValue(event.target.value);setResult(null);setError('');onStatus(false);}} disabled={busy}/></label>
      <button className="outline-button" type="submit" disabled={busy||!normalizeBundleId(value)}>{busy?'Checking…':'Check receipt'}</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {result&&<div role="status"><p><strong>{outcomes[result.status]}.</strong> {result.total>0&&<>{result.checked} of {result.total} transaction records checked{result.slot?' · Solana slot '+result.slot:''}.</>}</p>
      {result.status==='verified'&&<ul>{result.matches.slice(0,5).filter(tx=>/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(tx)).map(tx=><li key={tx}><a href={'https://explorer.solana.com/tx/'+tx} target="_blank" rel="noreferrer">Finalized transaction {tx.slice(0,8)}…{tx.slice(-5)}</a></li>)}</ul>}
      <p className={s.muted}>{result.status==='verified'?'This proves transaction membership, not who controlled it or whether activity was malicious.':'This does not rule out bundles. Jito receipts cover only recent history.'}</p>
    </div>}
  </section>;
}
