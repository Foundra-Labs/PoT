'use client';
import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight,Check,ChevronLeft,ChevronRight,Copy,GitFork,Layers3,Network,Pause,ScanLine} from 'lucide-react';
import type {DepthReport,FundingPath,PathEnd} from '@/lib/proof/deep-launch';
import {HISTORY_LIMIT,FUNDING_HOPS,openingBuyerPayments} from '@/lib/proof/deep-launch';
import {deepLaunchBuyerCoverage} from '@/lib/proof/buyer-coverage.mjs';
import {lookupHref} from '@/lib/proof/lookup-links.mjs';
import BuyerCoverageNote from './buyer-coverage-note';

const short=(v:string)=>v.slice(0,5)+'…'+v.slice(-4);
const quantity=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const utc=(n:number)=>new Date(n).toISOString().slice(0,16).replace('T',' ')+' UTC';
const pathEnds:Record<PathEnd,string>={
  limit:'Six verified hops reached.',cycle:'A wallet repeats here. The trace stops at this payment.',
  empty:'The index returned no earlier incoming native SOL in the 24-hour window.',
  unverified:'The sample yielded no qualifying, directly signed SOL payment.',
  unavailable:'The provider could not verify the next payment. The confirmed links are saved.',
  paused:'The request reached its time limit. Continue from the last verified payment.'
};
function tx(signature:string,label:string){return <a href={'https://explorer.solana.com/tx/'+signature} target="_blank" rel="noreferrer" title={signature}>{label} <ArrowUpRight size={11}/></a>;}
function address(id:string){return <a href={lookupHref({kind:'wallet',address:id})!} title={id}>{short(id)}</a>;}
function sharedPaths(paths:FundingPath[]){
  const senders=new Map<string,Set<string>>();
  for(const path of paths)for(const sender of new Set(path.edges.map(edge=>edge.sender))){
    const buyers=senders.get(sender)??new Set();buyers.add(path.wallet);senders.set(sender,buyers);
  }
  return [...senders.entries()].filter(([,buyers])=>buyers.size>1).sort((a,b)=>b[1].size-a[1].size);
}
type Props={mint:string;ticket?:string;initial?:DepthReport|null;onUpdate?:(data:DepthReport)=>void;standalone?:boolean};
export default function DeepLaunchPanel({mint,ticket,initial,onUpdate,standalone}:Props){
  const [report,setReport]=useState<DepthReport|null>(initial??null),[busy,setBusy]=useState(''),[notice,setNotice]=useState('');
  const [filter,setFilter]=useState('all'),[page,setPage]=useState(0),[activeWallet,setActiveWallet]=useState(''),[copied,setCopied]=useState(false);
  const active=useRef(false),mounted=useRef(true),pause=useRef(false),pathDetails=useRef<HTMLElement>(null);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;pause.current=true;};},[]);
  async function request(action:string,extra:Record<string,unknown>){
    const r=await fetch('/api/terminal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,ticket,...extra})});
    const body=await r.json().catch(()=>null) as {depth?:DepthReport;error?:string}|null;
    if(!r.ok||!body?.depth)throw Error(body?.error??'The provider did not return a launch report.');
    const data=body.depth as DepthReport;
    if(mounted.current){setReport(data);onUpdate?.(data);}
    return data;
  }
  async function work(kind:string,run:()=>Promise<void>){
    if(active.current)return;active.current=true;pause.current=false;setNotice('');setBusy(kind);
    try{await run();}catch(error){if(mounted.current)setNotice(error instanceof Error?error.message:'The scan was interrupted.');}
    finally{active.current=false;if(mounted.current)setBusy('');}
  }
  function scan(){
    void work('history',async()=>{
      let pages=report?.pages??0, asOf=report?.asOf, refresh=!!report&&report.status!=='scanning';
      do{
        const next=await request('launch-depth',{pages,asOf,refresh});
        if(next.status!=='scanning')break;
        if(next.pages===pages&&next.asOf===asOf)throw Error('The index did not advance. Resume to try the next page.');
        pages=next.pages;asOf=next.asOf;refresh=false;
      }while(mounted.current&&!pause.current);
    });
  }
  function trace(wallet:string){
    setActiveWallet(wallet);
    void work('funding',async()=>{
      await request('launch-path',{buyer:wallet});
      if(mounted.current)pathDetails.current?.scrollIntoView({block:'nearest'});
    });
  }
  const buyers=[...(report?.buyers??[])].sort((a,b)=>b.bought-a.bought||a.wallet.localeCompare(b.wallet));
  const crossPayments=report?openingBuyerPayments(report):[];
  const paths=Object.values(report?.paths??{}),common=sharedPaths(paths);
  const filtered=buyers.filter(b=>filter==='all'||!!b.sale);
  const lastPage=Math.max(0,Math.ceil(filtered.length/8)-1),currentPage=Math.min(page,lastPage);
  const featuredPath=[...paths].sort((a,b)=>b.edges.length-a.edges.length)[0];
  const path=report?.paths[activeWallet||featuredPath?.wallet];
  const reportUrl='/launch-report/'+mint;
  const canUpdate=!!report&&(report.status==='exhausted'||report.status==='stalled')&&Date.now()/1000-report.asOf>=60;
  const canScan=!!ticket&&(!report||report.status==='scanning'||canUpdate);
  return <section className="depth-panel" id="deep-launch" aria-label="Deep launch scan">
    <header className="depth-header"><div><span className="depth-kicker"><Layers3 size={14}/>Launch evidence</span><h3>Deep launch scan</h3></div>
      <div className="depth-actions">{canScan&&(busy==='history'?<button onClick={()=>{pause.current=true;setNotice('Pausing after this batch.');}}><Pause size={14}/>Pause</button>:
        <button className="depth-primary" disabled={!!busy} onClick={scan}><ScanLine size={15}/>{canUpdate?'Update history':report?.pages?'Resume scan':'Run deep scan'}</button>)}
      {report&&!standalone&&<a href={reportUrl} target={standalone?undefined:'_blank'} rel="noreferrer" aria-label="Open public launch report">{standalone?'Permalink':'Public report'} <ArrowUpRight size={13}/></a>}</div></header>
    {!report?<p>Scan up to 2,000 finalized mint-address transactions from creation. Inspect opening buyers, later sales and signed SOL funding paths.</p>:<>
      <div className="depth-metrics"><div><strong>{report.decoded.toLocaleString()}</strong><small>Transactions read</small></div>
        <div><strong>{buyers.length}</strong><small>Opening buyers</small></div><div><strong>{buyers.filter(b=>b.sale).length}</strong><small>Later sellers seen</small></div>
        <div><strong>{paths.filter(p=>p.edges.length>0).length}</strong><small>Buyer paths found</small></div></div>
      <div className="depth-progress"><progress value={report.fetched} max={HISTORY_LIMIT} aria-label="Indexed history scan progress"/>
        <span>{report.status==='limit'?'2,000-row limit reached':report.status==='exhausted'?'Reached end of indexed history':report.status==='stalled'?'Index pagination stopped':busy==='history'?'Scanning oldest first':'Scan paused'} · {report.pages} pages · {report.fetched.toLocaleString()} rows returned</span></div>
      <BuyerCoverageNote className="trail-coverage" coverage={deepLaunchBuyerCoverage(report)} />
      {!!crossPayments.length&&<section className="depth-common depth-cross"><h4><GitFork size={16}/>Payments between opening buyers</h4>
        {crossPayments.map(({edge,senderBuy,recipientBuy})=><div className="depth-cross-row" key={edge.signature+edge.recipient}>
          <p>{address(edge.sender)} sent <strong>{(edge.lamports/1e9).toLocaleString('en-US',{maximumFractionDigits:9})} SOL</strong> to {address(edge.recipient)} before the recipient’s buy.</p>
          <div>{tx(edge.signature,'SOL payment')}{tx(senderBuy,'Sender’s opening buy')}{tx(recipientBuy,'Recipient’s opening buy')}</div></div>)}
      </section>}
      <div className="depth-tools"><h4>Opening wallets</h4><div role="group" aria-label="Filter opening wallets">
        <button aria-pressed={filter==='all'} onClick={()=>{setFilter('all');setPage(0);}}>All buyers</button><button aria-pressed={filter==='sales'} onClick={()=>{setFilter('sales');setPage(0);}}>Later sale</button></div></div>
      <div className="depth-scroll"><table><thead><tr>{['Wallet','First buy','Bought in 25 slots','Later sale','SOL path'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>
        {filtered.slice(currentPage*8,(currentPage+1)*8).map(b=><tr key={b.wallet}><th scope="row">{address(b.wallet)}</th><td>{tx(b.buy.signature,'Slot +'+(b.buy.slot-report.slot))}</td><td title={b.bought.toLocaleString()}>{quantity.format(b.bought)} {report.symbol}</td>
          <td>{b.sale?tx(b.sale.signature,'+'+(b.sale.slot-b.buy.slot)+' slots'):'—'}</td><td>{report.paths[b.wallet]?<button onClick={()=>{setActiveWallet(b.wallet);pathDetails.current?.scrollIntoView({block:'nearest'});}}>{report.paths[b.wallet].edges.length} {report.paths[b.wallet].edges.length===1?'hop':'hops'}</button>:
          ticket?<button disabled={!!busy} onClick={()=>trace(b.wallet)} aria-label={'Trace SOL for '+b.wallet}>Trace SOL</button>:<span>—</span>}</td></tr>)}</tbody></table></div>
      {!filtered.length&&<p>{filter==='sales'?'No later seller verified in the scanned receipts.':'No opening buyer verified in the scanned receipts.'}</p>}
      <div className="depth-pager"><span>{filtered.length} wallets · ordered by observed buy amount</span><button aria-label="Previous buyer page" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}><ChevronLeft size={14}/></button><span>{currentPage+1} / {lastPage+1}</span><button aria-label="Next buyer page" disabled={currentPage>=lastPage} onClick={()=>setPage(currentPage+1)}><ChevronRight size={14}/></button></div>
      {path&&<section className="depth-path" ref={pathDetails}><header><h4><GitFork size={15}/>Funding path</h4><span>{address(path.wallet)} · {path.edges.length} / {FUNDING_HOPS} hops</span></header>
        {path.edges.length>0&&<ol>{path.edges.map((edge,i)=><li key={edge.signature+edge.recipient}><span className="depth-hop">{i+1}</span><div>{address(edge.sender)} → {address(edge.recipient)}<small>{utc(edge.time*1000)}</small></div><strong>{(edge.lamports/1e9).toLocaleString('en-US',{maximumFractionDigits:9})} SOL</strong>{tx(edge.signature,'Receipt')}</li>)}</ol>}
        {buyers.some(b=>b.wallet===path.wallet)&&path.edges[0]&&path.buySol!=null&&path.buySol>0&&<p><strong>First-buy context</strong> · The first incoming payment was {new Intl.NumberFormat('en-US',{maximumSignificantDigits:3}).format(100*path.edges[0].lamports/1e9/path.buySol)}% of the {quantity.format(path.buySol)} SOL outflow observed in the buy transaction. {tx(buyers.find(b=>b.wallet===path.wallet)!.buy.signature,'Buy receipt')}</p>}
        <p>{pathEnds[path.end]} {ticket&&(path.methodVersion!==3||['paused','unavailable'].includes(path.end))&&<button disabled={!!busy} onClick={()=>trace(path.wallet)}>Continue trace</button>}</p>
      </section>}
      {!!common.length&&<section className="depth-common"><h4><Network size={15}/>Shared upstream senders</h4>{common.map(([sender,targets])=><p key={sender}>{address(sender)} appears on {targets.size} buyer paths. {[...targets].map(w=><button key={w} onClick={()=>setActiveWallet(w)}>{short(w)}</button>)}</p>)}</section>}
      <footer className="depth-foot"><details><summary>Coverage and selection</summary><p>Opening buyers signed a decoded buy in slots +0 through +24. Later sales must follow their first buy. Amounts sum observed opening buys. Mint-address history can miss token-account activity.</p>
        <p>{tx(report.creation,'Creation receipt')} · Slot {report.slot.toLocaleString()} · Index cutoff {utc(report.asOf*1000)} · {report.excluded} unusable and {report.duplicates} duplicate rows.</p>
        <p>Each hop follows the largest verified SOL payment in the preceding 24-hour sample. It checks the three largest candidates among up to 100 indexed payments and searches up to 40 wallet transactions. The size comparison provides context for a purchase. The receipts establish individual payments. Every displayed hop links an earlier, wallet-signed System Program transfer. The path can include exchanges and unrelated payments.</p></details>
        <button onClick={async()=>{try{await navigator.clipboard.writeText(new URL(reportUrl,location.origin).href);setCopied(true);}catch{setNotice('Use the Public report link to copy the URL.');}}}>{copied?<Check size={12}/>:<Copy size={12}/>} {copied?'Copied':'Copy report link'}</button></footer>
    </>}
    {(busy||notice)&&<p className="depth-status" role="status">{notice||(busy==='history'?'Reading finalized transactions…':'Checking signed funding receipts…')}</p>}
  </section>;
}

