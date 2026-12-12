'use client';
import {isLiveScanNetwork} from '@/lib/proof/live-networks.mjs';

import { rankedAnomaly } from '@/lib/proof/ranked-anomaly.mjs';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChartNoAxesCombined, ChevronDown, Clipboard, EyeOff, Search, ShieldCheck, X } from 'lucide-react';
import { rankedWindows, mergeRankedBoards } from '@/lib/proof/ranked-scan.mjs';
import { marketWindowBuyerCoverage, rankedBuyerCoverage } from '@/lib/proof/buyer-coverage.mjs';
import BuyerCoverageNote from './buyer-coverage-note';
import { matchesRankedRisk, rankedRiskHref, rankedSetupKey, verifiedAvoidReasons } from '@/lib/proof/ranked-scan-risk.mjs';
import type { SetupRisk } from '@/lib/proof/setup-risk';
import { tokenOverviewHref } from '@/lib/proof/token-overview.mjs';
import { reportedCount, sortKnown } from '@/lib/proof/list-order.mjs';
import { reviewLookupHref } from '@/lib/proof/lookup-links.mjs';
import type { ScannerToken } from '@/lib/proof/token-scanner';
import { setupNetworks, type SetupNetwork } from '@/lib/proof/newly-bonded';
import PoolChartButton from './pool-chart';
import TokenIcon from './token-icon';
import { TokenDeployer } from './scanner-desk';
import { TokenResultsTable, TokenFlow, TokenIdentity, TokenProjectLinks } from './token-results';
import table from './token-results.module.css';
import s from './chain-scan.module.css';

const rankOrder={
  score:'Highest score', change:'Biggest price gain', volume:'Highest volume', liquidity:'Highest liquidity',
  cap:'Highest market cap', fdv:'Highest FDV', trades:'Most trades', newest:'Newest pool', name:'Token name A–Z',
} as const;
type RankOrder=keyof typeof rankOrder;
type Window = keyof typeof rankedWindows;
type Row = ScannerToken & {score:number; factors:{price:number;volume:number;liquidity:number;activity:number}};
export type RankedResult = {chain:SetupNetwork; checkedAt?:number; partial?:boolean; reused?:boolean; error?:string; poolsScanned?:number; rateLimited?:boolean;
  windows?:Record<Window,{count:number;rows:Row[]}>; sources?:{label:string;status:string}[]};
const clock=(at:number)=>new Date(at*1000).toLocaleString();
const money=(v:number|null|undefined)=>v==null?null:Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2}).format(v);
const quote=(v:number|null)=>v==null?null:'$'+v.toLocaleString('en-US',{maximumSignificantDigits:5});
const percent=(v:number|null|undefined)=>v==null?null:(v>=0?'+':'')+v.toLocaleString('en-US',{maximumFractionDigits:2})+'%';
const poolAge=(created:number|null,at:number)=>created==null?null:(at-created>=86400?Math.floor((at-created)/86400)+'d':at-created>=3600?Math.floor((at-created)/3600)+'h':Math.floor((at-created)/60)+'m');
const chartTarget=(row:Row)=>({network:row.network,pool:row.pool,mint:row.mint,name:row.name||row.symbol||row.mint,icon:row.icon,restrictBuying:true as const});
const windowKeys=Object.keys(rankedWindows) as Window[];
function fullestWindow(results:RankedResult[]):Window {
  const counts=windowKeys.map(key=>results.reduce((sum,result)=>sum+(result.windows?.[key]?.rows.length??0),0));
  const most=Math.max(-1,...counts);
  if(most<=0)return 'm5';
  return windowKeys.filter((key,index)=>counts[index]===most).at(-1)??'m5';
}
function creditUse(result:RankedResult){
  if(!result.windows||result.error||result.reused)return '';
  return '1 credit used: '+windowKeys.map(key=>rankedWindows[key].label+' '+(result.windows?.[key]?.rows.length??0)).join(', ');
}

function rowOverview(row:Row, reportId:string|null|undefined, window:Window) {
  return isLiveScanNetwork(row.network)?tokenOverviewHref(row,reportId??undefined,window):null;
}
function PhoneResult({row,window,rank,reportId,onEvidence,onHide,avoid,riskLabel}:{row:Row;window:Window;rank:number;reportId?:string|null;onEvidence:()=>void;onHide:()=>void;avoid:boolean;riskLabel:string}) {
  const name=row.symbol||row.name||row.mint.slice(0,8), label=rankedWindows[window].label, tx=row.txns?.[window];
  const move=row.change?.[window], overview=rowOverview(row,reportId,window);
  return <li className={s.phoneResult}>
    <div className={s.phoneResultHead}>
      <div className={s.phoneResultIdentity}>
        <TokenIcon mint={row.mint} network={row.network} label={name} url={row.icon} size={28}/>
        <div>{overview?<a className={s.phoneOverview} href={overview} aria-label={'Open full token breakdown for '+name}>
          <strong title={row.name||name}>{name}</strong><span>Full breakdown <ArrowUpRight size={12} aria-hidden="true"/></span>
        </a>:<strong title={row.name||name}>{name}</strong>}
        <small>{setupNetworks[row.network]}{row.dex?' · '+row.dex:''}</small></div>
      </div>
      <span className={s.phoneScore} aria-label={'Rank '+rank+', '+label+' score '+row.score+' out of 100'}><b>{row.score}</b><small>Score / 100</small></span>
    </div>
    <dl className={s.phoneFacts}>
      {percent(move) && <div><dt>{label} change</dt><dd data-positive={typeof move==='number'&&move>0}>{percent(move)}</dd></div>}
      {money(row.volume?.[window]) && <div><dt>{label} volume</dt><dd>{money(row.volume?.[window])}</dd></div>}
      {money(row.liquidity) && <div><dt>Liquidity</dt><dd>{money(row.liquidity)}</dd></div>}
      {money(row.marketCap) && <div><dt>Market cap</dt><dd>{money(row.marketCap)}</dd></div>}
      {money(row.fdv) && <div><dt>FDV</dt><dd>{money(row.fdv)}</dd></div>}
      {tx?.buys != null && tx?.sells != null && <div><dt>Buys / sells</dt><dd><TokenFlow buys={tx.buys} sells={tx.sells}/></dd></div>}
    </dl>
    <p className={s.rankRiskLabel} data-avoid={avoid}>{riskLabel}</p>
    <div className={s.phoneRowActions}>
      {isLiveScanNetwork(row.network)&&<PoolChartButton className="outline-button" target={chartTarget(row)}><ChartNoAxesCombined size={15} aria-hidden="true"/>Chart</PoolChartButton>}
      <button type="button" className="outline-button" aria-haspopup="dialog" aria-label={'Evidence for '+name} onClick={onEvidence}><ShieldCheck size={15} aria-hidden="true"/>Evidence</button>
      <button type="button" className="outline-button" aria-label={'Hide '+name} onClick={onHide}><EyeOff size={15} aria-hidden="true"/>Hide</button>
    </div>
  </li>;
}

export default function RankedScanResults({results,copyAddress,reportId}: {results:RankedResult[];reportId?:string|null;copyAddress:(address:string)=>Promise<void>}) {
  const [window,setWindow]=useState<Window>(()=>fullestWindow(results)),[chain,setChain]=useState<SetupNetwork|'all'>('all'),[selected,setSelected]=useState<Row|null>(null),[filter,setFilter]=useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [order,setOrder]=useState<RankOrder>('score'),[limit,setLimit]=useState<10|20>(10);
  const dialog=useRef<HTMLDialogElement>(null);
  const [hideAvoid,setHideAvoid]=useState(true),[hidden,setHidden]=useState<string[]>([]),[lastHidden,setLastHidden]=useState<{key:string;name:string}|null>(null);
  const [now,setNow]=useState(()=>Date.now()/1000),[risk,setRisk]=useState<Record<string,SetupRisk>>({});
  const [riskStatus,setRiskStatus]=useState<Record<string,'checking'|'unavailable'>>({});
  const riskControllers=useRef(new Map<string,AbortController>());
  const storageKey='pot-ranked-hidden-setups-v1';
  const reportShape=results.map(result=>windowKeys.map(key=>result.windows?.[key]?.rows.length??0).join(',')).join('|');
  useEffect(()=>{setWindow(fullestWindow(results));},[reportShape]);
  useEffect(()=>{
    try {
      const stored=JSON.parse(localStorage.getItem(storageKey)||'[]');
      if(Array.isArray(stored))setHidden(stored.filter((key:unknown)=>typeof key==='string'&&key.length<=155).slice(-200));
    } catch { /* Manual hiding is still available for the current visit. */ }
  },[]);
  useEffect(()=>{
    setRisk({});setRiskStatus({});setSelected(null);dialog.current?.close();
    const requests=riskControllers.current;
    return ()=>{for(const request of requests.values())request.abort();requests.clear();};
  },[reportId]);
  const hasRisk=Object.keys(risk).length>0;
  useEffect(()=>{
    if(!hasRisk)return;
    const timer=setInterval(()=>setNow(Date.now()/1000),1000);
    return ()=>clearInterval(timer);
  },[hasRisk]);
  function saveHidden(next:string[]){
    setHidden(next);
    try {localStorage.setItem(storageKey,JSON.stringify(next));} catch { /* Device storage may be disabled. */ }
  }
  function hide(row:Row){
    const key=rankedSetupKey(row);
    if(!hidden.includes(key))saveHidden([...hidden,key].slice(-200));
    setLastHidden({key,name:row.symbol||row.name||row.mint.slice(0,8)});
  }
  function undo(){
    if(lastHidden)saveHidden(hidden.filter(key=>key!==lastHidden.key));
    setLastHidden(null);
  }
  async function checkRisk(row:Row){
    const key=rankedSetupKey(row),href=rankedRiskHref(row,reportId);
    if(!href||riskControllers.current.has(key))return;
    const controller=new AbortController();
    riskControllers.current.set(key,controller);setRiskStatus(old=>({...old,[key]:'checking'}));
    try{
      const response=await fetch(href,{cache:'no-store',credentials:'same-origin',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)])});
      if(!response.ok)throw Error();
      const result:SetupRisk=await response.json();
      if(controller.signal.aborted)return;
      if(!matchesRankedRisk(result,row))throw Error();
      setNow(Date.now()/1000);setRisk(old=>({...old,[key]:result}));
      setRiskStatus(old=>{const next={...old};delete next[key];return next;});
    }catch{
      if(!controller.signal.aborted)setRiskStatus(old=>({...old,[key]:'unavailable'}));
    }finally{if(riskControllers.current.get(key)===controller)riskControllers.current.delete(key);}
  }
  const reasons=(row:Row)=>verifiedAvoidReasons(risk[rankedSetupKey(row)],row,now);
  // Evaluate the same sampled window at its observation time, even when reopening a saved report.
  const anomaly=(row:Row)=>rankedAnomaly(row,window,results.find(result=>result.chain===row.network)?.checkedAt??row.checkedAt);
  const avoid=(row:Row)=>reasons(row).length>0||anomaly(row)?.level==='avoid';
  const riskLabel=(row:Row)=>reasons(row).length?'Verified Avoid':
    anomaly(row)?.level==='avoid'?'Avoid · Activity screen':anomaly(row)?.level==='review'?'Review · High turnover':'Risk unverified';
  function inspect(row:Row){setSelected(row);dialog.current?.showModal();}
  const available=results.filter(result=>result.windows);
  const currentChain=chain==='all'||available.some(result=>result.chain===chain)?chain:'all';
  const top=mergeRankedBoards(available,window,currentChain) as Row[];
  const term=filter.trim().toLowerCase();
  const manuallyHidden=new Set(hidden);
  const visible=top.filter(row=>!manuallyHidden.has(rankedSetupKey(row))&&(!hideAvoid||!avoid(row)));
  const automaticCount=top.filter(row=>!manuallyHidden.has(rankedSetupKey(row))&&avoid(row)).length;
  const manualCount=top.filter(row=>manuallyHidden.has(rankedSetupKey(row))).length;
  const matching=term?visible.filter(row=>[row.name,row.symbol,row.mint].some(value=>typeof value==='string'&&value.toLowerCase().includes(term))):visible;
  const ordered=order==='score'?matching:sortKnown(matching,(row:Row)=>{
    switch(order){
      case 'change':return row.change?.[window];
      case 'volume':return row.volume?.[window];
      case 'liquidity':return row.liquidity;
      case 'cap':return row.marketCap;
      case 'fdv':return row.fdv;
      case 'trades':return reportedCount(row.txns?.[window]?.buys,row.txns?.[window]?.sells);
      case 'newest':return row.createdAt;
      case 'name':return row.symbol||row.name;
    }
  },order==='name'?'asc':'desc');
  const rows=ordered.slice(0,limit);
  const selectedRisk=selected?risk[rankedSetupKey(selected)]:undefined;
  const selectedStatus=selected?riskStatus[rankedSetupKey(selected)]:undefined;
  const selectedReasons=selected?reasons(selected):[];
  const overviewHref=selected?rowOverview(selected,reportId,window):null;
  const reviewSelected=selected?.network==='solana'?reviewLookupHref({kind:'token',address:selected.mint}):null;
  const label=rankedWindows[window].label;
  const filterCount = [Boolean(term), !hideAvoid, currentChain !== 'all'].filter(Boolean).length;
  const columns=[
    {key:'score',label:'Score'},{key:'token',label:'Token',align:'left' as const},{key:'change',label:label+' change'},
    {key:'volume',label:label+' volume'},{key:'trades',label:'Buys / sells'},{key:'liquidity',label:'Liquidity'},
    {key:'cap',label:'Market cap'},{key:'fdv',label:'FDV'},{key:'age',label:'Pool age'},{key:'actions',label:'Details'},
  ];
  return <section className={s.ranked} aria-label="Saved token rankings">
    <header className="scan-heading scan-results-heading">
      <h2>Top {limit} setups · {label}</h2>
      <div className="scan-controls">
        <div className="scan-timeframes" role="group" aria-label="Ranking timeframe" title="Switch windows without using another credit">{(Object.keys(rankedWindows) as Window[]).map(key=>
      <button className="outline-button" aria-pressed={window===key} key={key} onClick={()=>setWindow(key)}>{rankedWindows[key].label}</button>)}</div>
        <button type="button" className="scan-menu-button" aria-expanded={filtersOpen} aria-controls="ranked-filters" onClick={()=>setFiltersOpen(!filtersOpen)}>Filters &amp; sort{filterCount > 0 && <b>{filterCount}</b>}</button>
      </div>
    </header>
    <div className="scan-options" id="ranked-filters" hidden={!filtersOpen}>
      <div className="scan-fields">
        <label className={s.rankFilter}>Filter ranked setups<input type="search" value={filter} onChange={event=>setFilter(event.target.value)} placeholder="Name, symbol, or contract"/></label>
        <label className={s.rankFilter}>Sort ranked setups<select value={order} onChange={event=>setOrder(event.target.value as RankOrder)}>
          {Object.entries(rankOrder).map(([value,text])=><option key={value} value={value}>{text}</option>)}
        </select></label>
        <label className={s.rankFilter}>Show<select value={limit} onChange={event=>setLimit(event.target.value==='20'?20:10)}>
          <option value={10}>Top 10</option><option value={20}>Top 20</option></select></label>
        {available.length>1&&<label>Saved report network <select value={currentChain} onChange={e=>setChain(e.target.value as SetupNetwork|'all')}>
          <option value="all">All scanned networks</option>{available.map(row=><option key={row.chain} value={row.chain}>{setupNetworks[row.chain]}</option>)}</select></label>}
      </div>
      <div className="scan-options-foot">
        <label className="scan-check"><input type="checkbox" checked={hideAvoid} onChange={event=>setHideAvoid(event.target.checked)}/>Hide Avoid setups</label>
        {hidden.length>0&&<button type="button" className="workspace-text-link" onClick={()=>{saveHidden([]);setLastHidden(null);}}>Restore manually hidden</button>}
      </div>
      <p className="scan-note">Hide Avoid removes verified warnings and extreme activity flags. Review and unverified setups stay visible.</p>
    </div>
    <div className="scan-rank-meta">
      <span>{rows.length} shown · {rankOrder[order]}{hideAvoid && automaticCount>0 && ' · '+automaticCount+' Avoid hidden'}{manualCount>0 && ' · '+manualCount+' hidden manually'}{term && ' · “'+filter.trim()+'”'}</span>
      {lastHidden&&<span role="status">Hidden: {lastHidden.name} <button type="button" className="workspace-text-link" onClick={undo}>Undo hide</button></span>}
    </div>
    <div className={s.coverage}>{results.map(result=>{
      const board=result.windows?.[window];
      const buyerCoverage=board?rankedBuyerCoverage({
        checkedAt:result.checkedAt,partial:Boolean(result.partial),poolsScanned:result.poolsScanned??null,windowKey:window,
        rows:board.rows,qualified:board.count,shown:Math.min(limit,board.rows.length),rateLimited:Boolean(result.rateLimited),
        providerError:result.error||null,
      }):null;
      return <div key={result.chain}><p><strong>{setupNetworks[result.chain]}</strong> · {result.checkedAt?clock(result.checkedAt):'No current sample'}
      {!isLiveScanNetwork(result.chain)&&' · Archived coverage'}{result.poolsScanned!=null?' · '+result.poolsScanned+' pools sampled':''}{result.windows?' · '+result.windows[window].count+' qualified in '+label:''}
      {creditUse(result)&&<span> · {creditUse(result)}</span>}
      {result.windows&&!result.error&&result.windows[window].count<5&&<small>Thin window: try a different time range for this chain.</small>}
      {result.partial?' · Partial source coverage':''}{result.reused?' · Same snapshot, no new charge':''}
      {result.error?<small>{result.error==='Feed unavailable'?'Feed unavailable. No credit used for this chain.':result.error}</small>:null}</p>
      <BuyerCoverageNote coverage={buyerCoverage} status={result.windows?'ready':'failed'} unavailable={result.error}/></div>;
    })}</div>
    {rows.length===0?<p role="status">{term?'No matches in the visible rankings.':top.length?'All setups in this window are hidden. Adjust the filters to see them.':'No eligible tokens for '+label+' in this snapshot. Try another window.'}</p>:
    <>
    <ol className={s.phoneRankList} aria-label={label+' ranked tokens'}>{rows.map(row=>
      <PhoneResult key={row.network+':'+row.pool} row={row} rank={top.indexOf(row)+1} window={window} reportId={reportId} avoid={avoid(row)} riskLabel={riskLabel(row)} onEvidence={()=>inspect(row)} onHide={()=>hide(row)}/>)}</ol>
    <div className={s.desktopRank}>
    <TokenResultsTable tableId="ranked-scan" label={label+' ranked tokens'} order={(term?rows.length+' of '+matching.length+' matches shown':rows.length===visible.length?'Top '+rows.length:rows.length+' of '+visible.length+' shown')+' · '+(order==='score'?'highest '+label+' score first':rankOrder[order]+' first')} columns={columns}>
      {rows.map(row=>{
        const id=row.network+':'+row.pool,name=row.symbol||row.name||row.mint.slice(0,8),tx=row.txns[window],overview=rowOverview(row,reportId,window);
        return <tr key={id}>
          <td className={table.scoreCell}><button className={s.rankButton} aria-label={name+' '+label+' score '+row.score+' out of 100'} aria-haspopup="dialog" onClick={()=>inspect(row)}>{row.score}</button></td>
          <td className={table.identityCell} data-align="left"><TokenIdentity rank={top.indexOf(row)+1} label={overview?<a className={s.rankOverview} href={overview} aria-label={'Open full token breakdown for '+name}>{name} <ArrowUpRight size={12} aria-hidden="true"/></a>:<span>{name}</span>} name={name} address={row.mint} copyAddress={copyAddress} projectLinks={row.projectLinks}
            icon={<TokenIcon mint={row.mint} network={row.network} label={name} url={row.icon} size={23}/>}/><small className={s.rowVenue}>{setupNetworks[row.network]}{row.dex?' · '+row.dex:''}</small></td>
          <td>{percent(row.change[window])}</td><td>{money(row.volume[window])}</td><td><TokenFlow buys={tx?.buys} sells={tx?.sells}/></td><td>{money(row.liquidity)}</td>
          <td>{money(row.marketCap)}</td><td>{money(row.fdv)}</td><td>{poolAge(row.createdAt,row.checkedAt)}</td>
          <td><button className={s.rankButton} aria-haspopup="dialog" aria-label={'Evidence for '+name} onClick={()=>inspect(row)}><ChevronDown size={16}/></button>
            <button className={s.rankButton} type="button" aria-label={'Hide '+name} onClick={()=>hide(row)}><EyeOff size={15}/></button>
            <small className={s.rankRiskLabel} data-avoid={avoid(row)}>{riskLabel(row)}</small></td>
        </tr>;
      })}
    </TokenResultsTable></div></>}
    <details className={s.details}><summary>How tokens are scored</summary><p>Score out of 100: price movement (40), volume (30), liquidity (20), and two-sided trades (10). A pool needs history for the full window, at least $10K in reported liquidity, positive price change and enough activity for that window. 5m needs $500 in volume, 1h $3K, and 24h $15K. A higher score describes observed activity; it does not predict returns.</p></details>
    <dialog ref={dialog} className={s.rankDialog} aria-label="Token evidence" onClose={()=>setSelected(null)}>
      {selected&&<div className={s.rankDetails}>
        <header><h3>{selected.name||selected.symbol||selected.mint.slice(0,8)}</h3><button type="button" className={s.rankButton} aria-label="Close token details" onClick={()=>dialog.current?.close()}><X size={18}/></button></header>
        <p className={s.evidenceKicker}>Saved market snapshot</p>
        <p>Price <strong>{quote(selected.priceUsd)}</strong> · Pool as of {clock(selected.checkedAt)}</p>
        <p>Score {selected.score}/100: price {selected.factors.price}/40 · volume {selected.factors.volume}/30 · liquidity {selected.factors.liquidity}/20 · activity {selected.factors.activity}/10.</p>
        <BuyerCoverageNote coverage={marketWindowBuyerCoverage(selected,window,results.find(result=>result.chain===selected.network)?.partial?'partial':'complete')} />
        <dl className={s.windowFacts}>{(Object.keys(rankedWindows) as Window[]).map(key=><div key={key}><dt>{rankedWindows[key].label}</dt><dd>{percent(selected.change[key])} · {money(selected.volume[key])} volume</dd></div>)}</dl>
        <p className={s.poolRef}>Contract: <code>{selected.mint}</code></p>
        <p className={s.poolRef}>Exact pool: <code>{selected.pool}</code></p>
        <div className={s.actions}>{isLiveScanNetwork(selected.network)&&<PoolChartButton className="outline-button" target={chartTarget(selected)}>Open exact chart</PoolChartButton>}
          <button type="button" className="outline-button" onClick={()=>void copyAddress(selected.mint)}><Clipboard size={15} aria-hidden="true"/>Copy contract</button>
          {overviewHref&&<a className="outline-button" href={overviewHref}>Full token overview</a>}
          <a className="outline-button" href={selected.sourceUrl} target="_blank" rel="noreferrer">Market source</a>
          {reviewSelected&&<a className="outline-button" href={reviewSelected}><Search size={15}/>Investigate token</a>}</div>
        {!reviewSelected&&<p>Archived snapshot. Live evidence lookups are no longer available for this network.</p>}
        <TokenProjectLinks name={selected.name||selected.symbol||selected.mint} links={selected.projectLinks}/>
        <section className={s.liveEvidence} aria-label="Setup risk evidence">
          <h4>Setup risk evidence</h4>
          <p data-avoid={avoid(selected)} className={s.rankRiskLabel}>{riskLabel(selected)}{selectedRisk?.checkedAt?' · Checked '+clock(selectedRisk.checkedAt):''}</p>
          {anomaly(selected)&&<p><strong>Activity screen (saved sample):</strong> {anomaly(selected)?.reason}</p>}
          <p>A verified warning is a reason to avoid a setup, not proof of a scam. Source checks do not spend a scan credit.</p>
          <div className={s.actions}>
            {isLiveScanNetwork(selected.network)&&rankedRiskHref(selected,reportId)&&<button type="button" className="outline-button" disabled={selectedStatus==='checking'} onClick={()=>void checkRisk(selected)}>{selectedStatus==='checking'?'Checking risk…':selectedRisk?'Recheck risk':'Check setup risk'}</button>}
            <button type="button" className="outline-button" onClick={()=>{hide(selected);dialog.current?.close();}}>Hide this setup</button>
          </div>
          {isLiveScanNetwork(selected.network)&&!rankedRiskHref(selected,reportId)&&<p>This snapshot has no saved report ID for a live risk lookup.</p>}
          {selectedStatus==='unavailable'&&<p role="status">The risk check is unavailable. Try again or hide this setup manually.</p>}
          {!!selectedRisk?.checks.length&&<ul className={s.riskFindings}>{selectedRisk.checks.map((finding,index)=>
            <li key={finding.title+':'+index}><strong>{finding.title}</strong>{finding.level==='avoid'&&!selectedReasons.includes(finding)?' · Not a verified current warning':''}
              <p>{finding.detail}</p>{finding.source&&<small>{finding.source}</small>}</li>)}</ul>}
        </section>
        {selected.network==='solana'&&<section className={s.liveEvidence} aria-label="Live Solana launch evidence">
          <h4>Live Solana launch evidence</h4>
          <p>Check this exact mint for indexed deployer and opening concentration evidence. This is a separate live lookup. It does not spend another scan credit or change your saved ranking.</p>
          <TokenDeployer key={(reportId??'')+':'+selected.mint} mint={selected.mint} scanId={reportId??undefined}/>
        </section>}
      </div>}
    </dialog>
  </section>;
}
