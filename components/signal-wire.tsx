'use client';
import {useState,type MouseEventHandler} from 'react';
import {Activity, ArrowRight, ArrowUpRight, Fingerprint, RefreshCw, ChevronLeft, ChevronRight} from 'lucide-react';
import {dollyMint,receiptHref,receipts} from '@/lib/proof/published-receipts';
import {Copy} from 'lucide-react';
import {lookupHref} from '@/lib/proof/lookup-links.mjs';
import type {HomeRow} from '@/lib/proof/home-boards';
import type {BoardState} from './use-home-board';
import TokenBadge from './token-badge';

const categories={all:'All findings',deep:'Deep scans',openings:'Launches',transfers:'Transfers',buying:'Buyers',movers:'Movers',archive:'Receipts'} as const;
const names={deep:'Deep launch report',transfers:'On-chain trail',openings:'Opening supply',buying:'Buyer activity',movers:'Market move',launches:'Launch event',archive:'Receipt archive'};
type Category=keyof typeof categories;
type Source=Exclude<keyof typeof names,'archive'>;
type Finding={kind:keyof typeof names;row:HomeRow;number:string;label:string;at:number;href:string;source?:string};
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:1});
const number=new Intl.NumberFormat('en-US',{maximumFractionDigits:2});
const when=new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function asFindings(kind:Source,state:BoardState,range:string):Finding[]{
  if(!state.data || kind!=='deep' && (state.stale||state.phase==='failed'))return [];
  return state.data.rows.flatMap(row=>{
    const href=lookupHref({kind:'token',address:row.address});if(!href)return [];
    const common={kind,row,href,at:row.time??state.data!.asOf};
    if(kind==='deep')return [{...common,href:row.href,number:row.buyers?row.sells+' / '+row.buyers:'0 buyers',label:row.buyers?'opening buyers later seen selling':'verified in the opening window'}];
    if(kind==='transfers'&&row.delay!=null)return [{...common,href:row.href,number:row.delay<60?row.delay+'s':Math.floor(row.delay/60)+'m',label:'transfer to recipient sale',source:row.signature?'https://explorer.solana.com/tx/'+row.signature:undefined}];
    if(kind==='openings'&&row.share!=null)return [{...common,number:number.format(row.share*100)+'%',label:'held at 10s · '+row.buyers+' buyers',source:row.sourceUrl}];
    if(kind==='buying'&&row.buyers!=null){
      const partial=state.data?.buyerCoverage?.partial!==false;
      return [{...common,number:String(row.buyers),label:'distinct '+(row.buyers===1?'buyer':'buyers')+' in this sample'+(partial?' · partial coverage':''),source:row.signature?'https://explorer.solana.com/tx/'+row.signature:undefined}];
    }
    if(kind==='movers'&&row.change!=null)return [{...common,href:row.href,number:(row.change>0?'+':'')+number.format(row.change)+'%',label:range+' price change',source:row.sourceUrl}];
    if(kind==='launches')return [{...common,href:row.href,number:row.event||'Launch',label:'Pump.fun launch event',source:row.sourceUrl}];
    return [];
  });
}
const archive:Finding[]=receipts.map(r=>({kind:'archive',row:{address:r.mint,mint:r.mint,symbol:r.symbol,href:receiptHref(r.mint)},
  number:r.mint===dollyMint?'6 receipts':'2 receipts',label:'transfer → recipient sale',at:Date.parse(r.at)/1000,href:receiptHref(r.mint)}));
export default function SignalWire({states,range,follow,refresh}:{states:Record<Source,BoardState>;range:string;follow:MouseEventHandler<HTMLAnchorElement>;refresh:()=>void}){
  const [category,setCategory]=useState<Category>('all'),[page,setPage]=useState(0),[paused,setPaused]=useState<Finding[]|null>(null);
  const feeds=(Object.keys(states) as Source[]).flatMap(key=>asFindings(key,states[key],range));
  const [copied,setCopied]=useState('');
  const lead=feeds.find(f=>f.kind==='transfers'&&f.at>Date.now()/1000-3600)||
    feeds.filter(f=>f.kind==='openings'&&(f.row.buyers??0)>1&&f.at>Date.now()/1000-3600).sort((a,b)=>(b.row.share??0)-(a.row.share??0))[0]||
    feeds.find(f=>f.kind==='buying'&&(f.row.buyers??0)>1&&f.at>Date.now()/1000-150);
  const buyerLead=lead?.kind==='buying';
  const sorted=[...feeds,...archive].sort((a,b)=>b.at-a.at);
  const matches=(paused||sorted).filter(f=>category==='all'||category===f.kind||(category==='openings'&&f.kind==='launches'));
  const lastPage=Math.max(0,Math.ceil(matches.length/8)-1),activePage=Math.min(page,lastPage);
  const relevant=(Object.keys(states) as Source[]).filter(s=>category==='all'||category===s||(category==='openings'&&s==='launches'));
  const failed=relevant.filter(s=>states[s].phase==='failed'||states[s].stale),loading=relevant.some(s=>states[s].phase==='loading');
  const partial=relevant.some(s=>states[s].data?.partial);
  const status=paused?'Paused':category==='archive'?'Published records':loading?'Checking sources':failed.length===relevant.length?'Source unavailable':failed.length||partial?'Some sources returned':category==='deep'?'Published records':'Sources checked';
  return <section id="live-wire" className="signal-wire">
    <header className="wire-title"><div><div className="wire-overline"><span className="wire-led"/>Solana mainnet</div><h2>Live wire</h2></div>
      <div className="wire-cmds"><a href="/methodology">Methodology <ArrowUpRight size={13}/></a><button onClick={()=>{setPaused(null);refresh();}}><RefreshCw size={14}/>Refresh</button></div></header>
    <a className="feature-case" href={lead?.href||receiptHref(dollyMint)} onClick={follow}>
      <div className="feature-story"><span className="feature-label"><Fingerprint size={16}/>{lead?names[lead.kind]:'Featured receipt'} <i/> {lead?<TokenBadge size={17} mint={lead.row.address} info={{symbol:lead.row.symbol,name:lead.row.name}}/>:'$DOLLY'}</span>
      <h2>{lead?(lead.kind==='transfers'?'A recipient sold '+lead.number+' after a transfer.':buyerLead?lead.number+' wallets bought the same token.':lead.number+' of supply held at ten seconds.') :<>Two wallets. Four sales.<br/>One sender.</>}</h2>
      <p>{lead?(lead.kind==='transfers'?'Follow the signed transfer and the later sale.':buyerLead?'Distinct buyers in '+(states.buying.data?.source||'the sampled finalized blocks')+'.':lead.row.buyers+' early buyers in the indexed opening window.'):'Both recipients sold DOLLY in the same two slots.'}</p>
      <span className="feature-open">{buyerLead?'Investigate token':lead?.kind==='openings'?'Investigate launch':'Open the receipt'} <ArrowRight size={15}/></span></div>
      <div className="case-slip"><span>{buyerLead?'Distinct buyers':lead?.kind==='openings'?'Opening supply':'Finalized transactions'}</span><b>{lead?(lead.kind==='transfers'?'02':lead.number):'06'}</b><small>{lead?(lead.kind==='transfers'?'1 transfer / 1 sale':buyerLead?'in sampled blocks':lead.row.buyers+' early buyers'):'2 transfers / 4 sales'}</small><em>{lead?when.format(lead.at*1000)+' UTC':'27 NOV 2026 · UTC'}</em></div>
    </a>
    <div id="latest-findings" className="wire-panel"><header className="wire-heading"><div><Activity size={18}/><h2>Latest findings</h2></div>
      <div className="wire-filters" aria-label="Filter findings">{(Object.keys(categories) as Category[]).map(key=><button key={key} aria-pressed={category===key} onClick={()=>{setCategory(key);setPage(0);}}>{categories[key]}</button>)}</div></header>
      <div className="wire-scroll" tabIndex={0} role="region" aria-label="Investigation findings">
        <table className="wire-table"><thead><tr>{['Finding','Token','Source','Market cap','24h','Observed / checked (UTC)'].map(c=><th key={c} scope="col">{c}</th>)}</tr></thead>
        <tbody>{matches.slice(activePage*8,activePage*8+8).map(f=><tr key={f.kind+f.href} data-source={f.kind}>
          <td><a href={f.href} onClick={f.kind==='deep'?undefined:follow} className="wire-finding"><strong>{f.number}</strong><small>{f.label}</small></a></td>
          <th scope="row"><a className="wire-token" href={f.href} onClick={f.kind==='deep'?undefined:follow}><TokenBadge mint={f.row.address} info={{symbol:f.row.symbol,name:f.row.name,iconUrl:f.row.icon}} size={27} showName/></a>
            <button className="wire-contract" title={f.row.address} aria-label={'Copy contract '+f.row.address} onClick={async()=>{try{await navigator.clipboard.writeText(f.row.address);setCopied(f.row.address);}catch{setCopied('manual:'+f.row.address);}}}>
              {copied===f.row.address?'Copied':copied==='manual:'+f.row.address?f.row.address:f.row.address.slice(0,4)+'…'+f.row.address.slice(-4)} <Copy size={9}/></button></th>
          <td>{f.source?<a className="source-chip" href={f.source} target={f.source.startsWith('/')?undefined:'_blank'} rel="noreferrer">{names[f.kind]}<ArrowUpRight size={12}/></a>:<span className="source-chip">{names[f.kind]}</span>}</td>
          <td>{f.row.marketCap!=null?money.format(f.row.marketCap):null}</td><td className={f.row.change24h==null?'':f.row.change24h>=0?'wire-up':'wire-down'}>{f.row.change24h!=null?(f.row.change24h>0?'+':'')+number.format(f.row.change24h)+'%':null}</td>
          <td><time title={f.kind==='archive'&&f.row.mint!==dollyMint?'Published benchmark cutoff (UTC)':undefined} dateTime={new Date(f.at*1000).toISOString()}>{when.format(f.at*1000)}</time></td></tr>)}</tbody></table>
      </div>
      {!matches.length&&<p className="wire-empty" role="status">{loading?'Checking indexed observations…':failed.length?'This source did not return current findings.':'No qualifying findings in the returned sample.'}</p>}
      <footer className="wire-footer"><span title={failed.map(k=>names[k]).join(', ')}><i/>{status}{matches.length?' · '+matches.length+' findings':''}</span>
      <div>{category!=='archive'&&<button aria-pressed={!!paused} onClick={()=>setPaused(paused?null:sorted)}>{paused?'Resume':'Pause order'}</button>}
      <button aria-label="Previous findings" disabled={activePage===0} onClick={()=>setPage(activePage-1)}><ChevronLeft size={15}/></button>
      <span>{activePage+1} / {lastPage+1}</span><button aria-label="Next findings" disabled={activePage>=lastPage} onClick={()=>setPage(activePage+1)}><ChevronRight size={15}/></button></div></footer>
    </div>
  </section>;
}
