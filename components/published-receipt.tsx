'use client';
import {useEffect,useState,type MouseEventHandler} from 'react';
import {ArrowLeft,ArrowUpRight,Copy,Link2,Fingerprint,ScanLine} from 'lucide-react';
import {receipts,dollyMint,dollyPaths,dollySender,receiptHref} from '@/lib/proof/published-receipts';
import {lookupHref} from '@/lib/proof/lookup-links.mjs';
import TokenBadge from './token-badge';
type Follow=MouseEventHandler<HTMLAnchorElement>;
const short=(v:string)=>v.slice(0,5)+'…'+v.slice(-5);
const tx=(sig:string)=>'https://explorer.solana.com/tx/'+sig;
type Receipt={mint:string;symbol:string;name?:string;transfer:string;sale:string;at:string;sender?:string;recipient?:string;delay?:number;sent?:number;sold?:number};
export default function PublishedReceipt({mint:selected,proof,follow,copy}:{mint:string;proof?:string|null;follow:Follow;copy:(value:string)=>Promise<void>}){
  const [remote,setRemote]=useState<{id:string;entry:Receipt|null}|null>(null),[attempt,setAttempt]=useState(0);
  const [linkText,setLinkText]=useState('');
  useEffect(()=>{
    if(!proof)return;
    const controller=new AbortController();setRemote(null);
    (async()=>{let entry:Receipt|null=null;try{
      const response=await fetch('/api/home-rankings?proof='+encodeURIComponent(proof),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(9000)])});
      if(response.ok)entry=await response.json();
    }catch{}if(!controller.signal.aborted)setRemote({id:proof,entry});})();
    return ()=>controller.abort();
  },[proof,attempt]);
  if(proof&&remote?.id!==proof)return <p role="status">Opening published receipt…</p>;
  if(!proof&&!selected)return <section className="published-case">
    <header className="receipt-head"><div><span className="wire-overline">Evidence · Solana</span><h1>Receipts</h1></div></header>
    <p className="live-path">Public transfer-and-sale receipts. Open one, or paste a mint in the search to investigate a token. Export JSON from an open case.</p>
    <ol className="proof-steps">{receipts.map(row=><li key={row.mint}><div><strong>{row.symbol}</strong><code>{short(row.mint)}</code></div><a href={receiptHref(row.mint)} onClick={follow}>Open receipt</a></li>)}</ol>
  </section>;
  const entry:Receipt|undefined|null=proof?remote?.entry:receipts.find(row=>row.mint===selected);
  if(!entry)return <section className="published-case"><h1>Receipt unavailable</h1>{proof&&<button className="scan-action" onClick={()=>setAttempt(n=>n+1)}>Retry</button>}<a href="/" onClick={follow}>Return to the wire</a></section>;
  const mint=entry.mint,dolly=!proof&&mint===dollyMint;
  function wallet(id:string){return <a href={lookupHref({kind:'wallet',address:id})!} onClick={follow} title={id}>{short(id)}</a>;}
  function evidence(signature:string,label:string){return <a className="proof-link" href={tx(signature)} target="_blank" rel="noreferrer">{label}<ArrowUpRight size={13}/></a>;}
  return <article className="published-case">
    <a href="/" onClick={follow} className="wire-back"><ArrowLeft size={15}/>Live wire</a>
    <header className="receipt-head"><div><span className="wire-overline">Published receipt · Solana</span><h1><TokenBadge mint={mint} size={39} showName info={{symbol:entry.symbol,name:entry.name}}/></h1>
      <button className="case-mint" onClick={()=>void copy(mint)} title={mint}>{short(mint)} <Copy size={12}/></button></div>
      <div className="receipt-cmds"><button className="scan-action" onClick={async()=>{const href=window.location.href;try{await navigator.clipboard.writeText(href);setLinkText('Link copied');}catch{setLinkText(href);}}}><Link2 size={15}/>{linkText==='Link copied'?linkText:'Copy receipt link'}</button>
      {dolly&&<a className="scan-action" href={'/launch-report/'+mint}>Deep launch report</a>}
      <a className="scan-action" href={lookupHref({kind:'token',address:mint})!} onClick={follow}><ScanLine size={16}/>Run current scan</a></div></header>{linkText.startsWith('http')&&<input aria-label="Receipt link to copy" value={linkText} readOnly onFocus={e=>e.target.select()}/>}
    <section className="feature-case receipt-feature"><div className="feature-story"><span className="feature-label"><Fingerprint size={16}/>Transfer trail</span>
      <h2>{dolly?'Two recipients sold in the same two slots.':entry.delay!=null?'A recipient sold '+entry.delay+' seconds after the transfer.':'A recipient sold after the transfer.'}</h2>
      <p>{dolly?'One sender transferred DOLLY to two wallets. Both balances reached zero after their second sale.':'The sender signed a transfer of this mint. The recipient later signed a sale in a different finalized transaction.'}</p>
      <small>{dolly||proof?'Observed':'Benchmark cutoff'} · {new Date(entry.at).toISOString().replace('T',' ').slice(0,16)} UTC</small></div>
      <div className="case-slip"><span>Transaction receipts</span><b>{dolly?'06':'02'}</b><small>{dolly?'2 transfers / 4 sales':'1 transfer / 1 sale'}</small></div></section>
    {dolly?<section className="path-evidence"><header><h2>Wallet paths</h2><span>Sender {wallet(dollySender)}</span></header>
      <div className="wire-scroll"><table><thead><tr>{['Recipient','DOLLY received','Already held','Slot 474363441','Slot 474363464'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{dollyPaths.map(p=><tr key={p.wallet}><th>{wallet(p.wallet)}</th><td>{evidence(p.transfer,p.amount)}</td><td>{p.before}</td>
      <td>{evidence(p.sales[0],'First sale')}</td><td>{evidence(p.sales[1],'Second sale')}</td></tr>)}</tbody></table></div>
      <p>Both recipients held DOLLY before these transfers. The receipts establish the order of events. They do not identify a common owner or assign individual tokens to either sale.</p></section>:
      <section className="path-evidence"><header><h2>Transaction trail</h2></header>
        {entry.sender&&entry.recipient&&<div className="live-path"><span>Sender {wallet(entry.sender)}</span><span>Recipient {wallet(entry.recipient)}</span><span>Transferred {entry.sent?.toLocaleString()} {entry.symbol}</span><span>Sold {entry.sold?.toLocaleString()} {entry.symbol}</span></div>}
        <ol className="proof-steps">{[[entry.transfer,'Signed transfer'],[entry.sale,'Later recipient sale']].map(([sig,label])=><li key={sig}><div><strong>{label}</strong><code>{short(sig)}</code></div>{evidence(sig,'View transaction')}</li>)}</ol>
        <p>{proof?'The scanner matched this exact mint, recipient and later sale on Solana.':'These two receipts were corroborated during the 20-launch benchmark.'} The sequence alone does not establish how much of the sale came from this transfer.</p></section>}
  </article>;
}
