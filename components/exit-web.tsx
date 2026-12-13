'use client';
import {useState} from 'react';
import type {ExitTrailRoute} from './exit-trails';
import {lookupHref} from '@/lib/proof/lookup-links.mjs';
import {referenceWallets} from '@/lib/proof/identity-reference';

const directory=new Map(referenceWallets.filter(r=>!r.requiresConfirmation).map(r=>[r.address,r]));
const addr=(a:string)=>a.slice(0,5)+'…'+a.slice(-4);
const fmt=(n:number)=>new Intl.NumberFormat('en',{maximumSignificantDigits:5}).format(n);
export default function ExitWeb({routes,symbol}:{routes:ExitTrailRoute[];symbol:(mint:string)=>string}){
 const [index,setIndex]=useState(0);
 const items=routes.flatMap(route=>route.transfers.flatMap(transfer=>{
   const anchor=route.anchors[transfer.signature];
   const sale=anchor?.sales.filter(s=>s.status==='observed').sort((a,b)=>a.delay-b.delay)[0];
   return sale?[{route,transfer,sale}]:[];
 })).sort((a,b)=>Number(directory.has(b.transfer.source))-Number(directory.has(a.transfer.source))||a.sale.delay-b.sale.delay);
 if(!items.length)return null;
 const {route,transfer,sale}=items[Math.min(index,items.length-1)];
 const label=directory.get(transfer.source);
 const recipientCount=new Set(items.filter(i=>i.transfer.source===transfer.source).map(i=>i.route.recipient)).size;
 const mintCount=new Set(items.filter(i=>i.transfer.source===transfer.source&&i.route.recipient===route.recipient).map(i=>i.route.mint)).size;
 return <section className="exit-web"><div className="ew-head"><div><h3>Side-wallet exit trail</h3><p>Observed transfer and subsequent sale of {symbol(route.mint)}.</p></div>
 {items.length>1&&<label>Matched trail <select value={Math.min(index,items.length-1)} onChange={e=>setIndex(Number(e.target.value))}>{items.map((r,n)=><option key={r.transfer.signature+r.route.id} value={n}>{n+1} · {addr(r.route.recipient)} · {symbol(r.route.mint)}</option>)}</select></label>}</div>
 {recipientCount>1&&<div className="ew-branches"><strong>{label?.name||addr(transfer.source)} →</strong>{[...new Set(items.filter(i=>i.transfer.source===transfer.source).map(i=>i.route.recipient))].map(recipient=><button key={recipient} aria-pressed={route.recipient===recipient} onClick={()=>setIndex(items.findIndex(i=>i.transfer.source===transfer.source&&i.route.recipient===recipient))}>{addr(recipient)}</button>)}</div>}
 <ol className="ew-path"><li><small>Source wallet</small><strong><a href={lookupHref({kind:'wallet',address:transfer.source})!}>{label?.name||addr(transfer.source)}</a></strong><span>{fmt(transfer.amount)} {symbol(route.mint)} sent</span>{label&&<a href={label.sourceUrl} target="_blank" rel="noreferrer">Label from {label.source} ↗</a>}</li>
 <li><small>Recipient wallet</small><strong><a href={lookupHref({kind:'wallet',address:route.recipient})!}>{addr(route.recipient)}</a></strong><span>{transfer.priorDestinationBalance==null?'Prior token balance unknown':'Prior token-account balance '+fmt(transfer.priorDestinationBalance)}</span><a href={'https://explorer.solana.com/tx/'+transfer.signature} target="_blank" rel="noreferrer">Transfer receipt ↗</a></li>
 <li><small>Observed sale</small><strong>{fmt(sale.amount)} {symbol(route.mint)}</strong><span>{sale.delay}s later · {sale.venue}{sale.quote?' · '+fmt(sale.quote.amount)+' '+sale.quote.asset+' received':''}</span><a href={'https://explorer.solana.com/tx/'+sale.signature} target="_blank" rel="noreferrer">Sale receipt ↗</a></li></ol>
 <p>{recipientCount} recipient{recipientCount===1?'':'s'} with matched sales from this source · {mintCount} token{mintCount===1?'':'s'} observed on this route. Common control remains unverified.</p></section>;
}
