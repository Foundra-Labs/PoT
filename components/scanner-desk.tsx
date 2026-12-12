'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bookmark, Search, Star, Users } from 'lucide-react';
import type { Deployer, IntelBoard, Kol } from '@/lib/proof/scanner-intel';
import { walletId } from '@/lib/proof/scanner-intel';
import { accountAgeLabel } from '@/lib/proof/cited-claim.mjs';
import { reportedRate, sortKnown } from '@/lib/proof/list-order.mjs';
import { reviewLookupHref } from '@/lib/proof/lookup-links.mjs';
import type { ScannerToken } from '@/lib/proof/token-scanner';
import type { TokenOpeningEvidence, TokenOpeningCoverage } from '@/lib/proof/token-row-evidence';
import { tokenRowFacts } from './token-results-model';
import KolActivity from './kol-activity';
import { TableSizeScope } from './table-size';
import s from './scanner-desk.module.css';

const short = (addr: string) => addr.slice(0,5) + '…' + addr.slice(-4);
const time = (v: string | null) => v ? new Date(v).toLocaleString([], {month:'short', day:'numeric',hour:'numeric',minute:'2-digit'}) : '';
const walletLink = (wallet: string) => reviewLookupHref({kind:'wallet',address:wallet}) || '/?view=terminal';
const mintLink = (mint: string) => reviewLookupHref({kind:'token',address:mint}) || '/?view=terminal';
const seenAge = accountAgeLabel('newly-seen-in-sample');
const followKey = 'pot-kol-follow-v1:';
const changed = 'pot-desk-preferences';

export function useDesk(enabled: boolean) {
  const [data,setData] = useState<IntelBoard>(), [err,setErr] = useState(false), [busy,setBusy] = useState(false);
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true, running = false;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden || running) return;
      running = true; setBusy(true);
      try {
        const r = await fetch('/api/scanner-intel',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(18000)])});
        if (!r.ok) throw Error();
        const next: IntelBoard = await r.json();
        if (active) { setData(next); setErr(false); }
      } catch { if (active) { setData(undefined); setErr(true); } }
      finally { running=false; if(active) setBusy(false); }
    }
    void refresh();
    const timer = window.setInterval(refresh,120000);
    document.addEventListener('visibilitychange',refresh);
    return () => {active=false; controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange',refresh);};
  },[enabled,attempt]);
  return {data,err,busy,retry:() => setAttempt(n=>n+1)};
}
function Rating({wallet}: {wallet:string}) {
  const key='pot-deployer-rating-v1:'+wallet;
  const [value,setValue]=useState(''), [error,setError]=useState(false);
  useEffect(()=>{
    const sync=()=>{try {setValue(localStorage.getItem(key)||'');} catch {setError(true);} };
    sync(); window.addEventListener('storage',sync); window.addEventListener(changed,sync);
    return ()=>{window.removeEventListener('storage',sync);window.removeEventListener(changed,sync);};
  },[key]);
  return <label className={s.rating}><Star size={13}/><select aria-label={'Your rating for '+wallet} value={value} onChange={e=>{
    try { if(e.target.value) localStorage.setItem(key,e.target.value); else localStorage.removeItem(key);
      setValue(e.target.value); setError(false); window.dispatchEvent(new Event(changed)); } catch {setError(true);}
  }}><option value="">Rate</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} / 5</option>)}</select>{error && <small>Storage unavailable</small>}</label>;
}
function DeployerStats({row}:{row:Deployer}) {
  const rate=row.prior && row.graduated!==null ? Math.round(100*row.graduated/row.prior)+'%' : null;
  return <div className={s.stats}>{row.prior != null && <span><b>{row.prior}</b> prior launches</span>}{row.graduated != null && <span><b>{row.graduated}</b> graduated {rate && <b>{rate}</b>}</span>}{row.day != null && <span><b>{row.day}</b> prior 24h</span>}</div>;
}
const openingStatus: Record<TokenOpeningCoverage['status'],string> = {
  available:'Opening holdings verified', settling:'Opening interval settling', 'awaiting-index':'Awaiting source indexing',
  unavailable:'Opening holdings unavailable', stale:'Refresh opening check', 'invalid-response':'Opening record excluded',
  'not-found':'No indexed launch record', 'key-required':'Source access required', 'payment-required':'Source access unavailable',
  'rate-limited':'Source rate limited',
};
const openingTime=(at:number|null|undefined)=>typeof at==='number'&&Number.isFinite(at)&&at>0
  ? new Date(at*1000).toLocaleString([], {year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'})
  : 'Unavailable';
export function OpeningConcentration({mint,opening,coverage,now,loading=false}:{mint:string;opening?:TokenOpeningEvidence|null;coverage?:TokenOpeningCoverage;now:number;loading?:boolean}) {
  const same=coverage?.status==='available'&&opening?.checkedAt===coverage.checkedAt&&opening?.sourceAsOf===coverage.sourceAsOf;
  const fact=tokenRowFacts({network:'solana',mint,opening:same?opening:undefined,now}).bundle;
  const usable=fact.value!=='Unknown';
  const expired=typeof coverage?.checkedAt==='number'&&now-coverage.checkedAt>180;
  const excluded=coverage?.status==='available'&&!usable;
  return <section className={s.opening} aria-label="Opening concentration">
    <h4>Opening concentration <span>Historical first 10 seconds</span></h4>
    {!loading && !usable && !coverage ? null : <p><strong>{loading?'Checking source…':usable?fact.value:expired?'Refresh opening check':excluded?'Opening record excluded':openingStatus[coverage!.status]}</strong></p>}
    {usable?<p>{fact.detail}</p>:loading||coverage?<p role="status">{loading?'Reading this token’s exact launch record.':expired?'This check has expired. Refresh to retrieve the source record again.':excluded?'The opening figures could not be matched to this token and its source timestamps. Refresh to check again.':coverage?.detail}</p>:null}
    {coverage&&<dl className={s.openingClocks}>
      <div><dt>Retrieved</dt><dd>{openingTime(coverage.checkedAt)}</dd></div>
      <div><dt>Source indexed through</dt><dd>{openingTime(coverage.sourceAsOf)}</dd></div>
      <div><dt>Source report</dt><dd>{openingTime(coverage.reportAt)}</dd></div>
      {usable&&<div><dt>Token launched</dt><dd>{openingTime(opening?.createdAt)}</dd></div>}
    </dl>}
    {!usable&&<small>Opening concentration does not establish transaction bundle membership.</small>}
  </section>;
}
export function TokenDeployer({mint,known,scanId}:{mint:string;known?:Deployer;scanId?:string}) {
  type Check={mint:string;row:Deployer|null;opening?:TokenOpeningEvidence|null;openingCoverage?:TokenOpeningCoverage};
  const [check,setCheck]=useState<Check>(),[busy,setBusy]=useState(false),[err,setErr]=useState(false),[now,setNow]=useState(()=>Date.now()/1000);
  const active=useRef<AbortController|null>(null),result=check?.mint===mint?check:undefined;
  const current=known?.mint===mint?known:result?.row?.mint===mint?result.row:undefined;
  useEffect(()=>{
    setCheck(undefined);setBusy(false);setErr(false);setNow(Date.now()/1000);
    return()=>{active.current?.abort();active.current=null;};
  },[mint,scanId]);
  useEffect(()=>{
    if(!result?.openingCoverage)return;
    const timer=setInterval(()=>setNow(Date.now()/1000),30000);return()=>clearInterval(timer);
  },[result?.openingCoverage]);
  async function refresh(){
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setErr(false);setCheck(undefined);
    try{
      const response=await fetch('/api/scanner-intel?mint='+encodeURIComponent(mint)+(scanId?'&scan='+encodeURIComponent(scanId):''),{cache:'no-store',
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
      if(!response.ok)throw Error();
      const body=await response.json() as Omit<Check,'mint'>&{error?:string};
      if(controller.signal.aborted||active.current!==controller)return;
      setCheck({mint,row:body.row?.mint===mint?body.row:null,opening:body.opening,openingCoverage:body.openingCoverage});setErr(!!body.error);setNow(Date.now()/1000);
    }catch{if(!controller.signal.aborted&&active.current===controller){setCheck({mint,row:null});setErr(true);}}
    finally{if(active.current===controller){active.current=null;setBusy(false);}}
  }
  return <div className={s.detail}>
    {current&&<><div className={s.line}><a href={walletLink(current.wallet)}>Deployer {short(current.wallet)} ↗</a><Rating wallet={current.wallet}/></div><DeployerStats row={current}/></>}
    {!current&&result&&<p role="status">{err?'Deployer source unavailable.':'No indexed Pump.fun deployer for this mint.'}</p>}
    <OpeningConcentration mint={mint} opening={result?.opening} coverage={result?.openingCoverage} now={now} loading={busy}/>
    <div className={s.line}><button type="button" disabled={busy} className={s.button} onClick={()=>void refresh()}>{busy?'Checking launch…':result?'Refresh launch evidence':'Check opening concentration & deployer'}</button>
      <a href={'https://pumpdata.fun/check/'+mint} target="_blank" rel="noreferrer">Launch record ↗</a></div>
    {err&&current&&<p role="status">The latest launch check was unavailable. Retry for opening evidence.</p>}
  </div>;
}

export function WalletDirectory({view}: {view: 'deployers' | 'kols'}) {
  const desk = useDesk(true);
  return <DeskPanel view={view} desk={desk}/>;
}

function useFollowed() {
  const [wallets,setWallets]=useState<Record<string,string>>({}),[error,setError]=useState(false);
  useEffect(()=>{
    const sync=()=>{const found:Record<string,string>={};try{for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i); if(!key?.startsWith(followKey)) continue;
      const id=key.slice(followKey.length); if(walletId(id))found[id]=(localStorage.getItem(key)||short(id)).slice(0,80);
    }setWallets(found);}catch{setError(true);}};
    sync();window.addEventListener('storage',sync);window.addEventListener(changed,sync);
    return ()=>{window.removeEventListener('storage',sync);window.removeEventListener(changed,sync);};
  },[]);
  function toggle(id:string,name:string){try{if(wallets[id])localStorage.removeItem(followKey+id);else localStorage.setItem(followKey+id,name);
    setError(false);window.dispatchEvent(new Event(changed));}catch{setError(true);}}
  return {wallets,toggle,error};
}
const deployerOrder={
  latest:'Newest launch', launches:'Most prior launches', graduated:'Most graduations', rate:'Highest graduation rate', day:'Most launches in prior 24h',
} as const;
const kolOrder={
  rank:'Source rank', flow:'Highest SOL net flow', coins:'Most coins traded', hold:'Longest median hold', flips:'Highest flip share', name:'Wallet name A–Z',
} as const;
type DeployerOrder=keyof typeof deployerOrder;
type KolOrder=keyof typeof kolOrder;
export function DeskPanel({view,desk,tokens}:{view:'deployers'|'kols';desk:ReturnType<typeof useDesk>;tokens?:readonly ScannerToken[]}) {
  const {data,busy,err,retry}=desk, followed=useFollowed();
  const [following,setFollowing]=useState(false), [filters,setFilters]=useState({deployers:'',kols:''});
  const [deploySort,setDeploySort]=useState<DeployerOrder>('latest'), [kolSort,setKolSort]=useState<KolOrder>('rank');
  const dep=view==='deployers', input=filters[view], query=input.trim(), isWallet=Boolean(walletId(query));
  const byWallet=new Map<string,Deployer>();
  for(const row of data?.deployers||[]) {
    const matches=!query||(isWallet ? row.wallet===query||row.mint===query :
      (row.wallet+' '+row.mint).toLowerCase().includes(query.toLowerCase()));
    if(matches&&!byWallet.has(row.wallet))byWallet.set(row.wallet,row);
  }
  const kols=data?.kols||[];
  const listing: Array<{wallet:string;name:string;row?:Kol}>=following ? Object.entries(followed.wallets).map(([wallet,name])=>({wallet,name,row:kols.find(k=>k.wallet===wallet)})) : kols.map(row=>({wallet:row.wallet,name:row.name,row}));
  const filteredDeployers=sortKnown([...byWallet.values()],(row:Deployer)=>{
    switch(deploySort){
      case 'latest':return row.at?Date.parse(row.at):null;
      case 'launches':return row.prior;
      case 'graduated':return row.graduated;
      case 'rate':return reportedRate(row.graduated,row.prior);
      case 'day':return row.day;
    }
  });
  const filteredKols=listing.filter(row=>!query||(isWallet ? row.wallet===query : (row.name+' '+row.wallet).toLowerCase().includes(query.toLowerCase())));
  const sortedKols=sortKnown(filteredKols,row=>kolSort==='name'?row.name:row.row?.[kolSort],kolSort==='rank'||kolSort==='name'?'asc':'desc');
  const knownMint=isWallet&&dep&&filteredDeployers.some(row=>row.mint===query);
  const knownDeployer=isWallet&&dep&&filteredDeployers.some(row=>row.wallet===query);
  const shownCount=dep?Math.min(filteredDeployers.length,40):filteredKols.length;
  const sourceError=err||(dep?data?.launchError:data?.kolError);
  return <><TableSizeScope tableId={dep ? 'deployer-leaderboard' : 'kol-leaderboard'}><section className={s.panel}>
    <header><div><h1>{dep?'Deployers':'KOL wallets'}</h1><p>{dep?'Review Pump.fun launch histories, check the exact launch, or trace the deployer wallet.':'Review ranked and followed wallets, then trace trades and transfers for an exact Solana address.'}</p></div><button className={s.button} disabled={busy} onClick={retry}>{busy?'Refreshing…':'Refresh'}</button></header>
    <div className={s.searchTools}>
      <label><Search aria-hidden="true" size={15}/><input value={input} onChange={e=>setFilters({...filters,[view]:e.target.value})} aria-label={dep?'Filter deployers by wallet or mint':'Filter wallets by name or address'} placeholder={dep?'Filter by deployer wallet or mint':'Filter by wallet name or address'} maxLength={100} autoComplete="off" autoCapitalize="none" spellCheck={false}/></label>
      <label className={s.listSort}>{dep?'Sort deployers':'Sort wallets'}
        {dep?<select value={deploySort} onChange={e=>setDeploySort(e.target.value as DeployerOrder)}>
          {Object.entries(deployerOrder).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>:<select value={kolSort} onChange={e=>setKolSort(e.target.value as KolOrder)}>
          {Object.entries(kolOrder).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>}
      </label>
      {isWallet&&!knownMint&&<a className={s.button} href={walletLink(query)}>Review wallet investigation <ArrowUpRight aria-hidden="true" size={13}/></a>}
      {isWallet&&dep&&!knownDeployer&&<a className={s.button} href={mintLink(query)}>Review token investigation <ArrowUpRight aria-hidden="true" size={13}/></a>}
    </div>
    <div className={s.meta}>{dep?<><span>Solana · Pump.fun launch sample</span><span>Fetched {time(data?.launchTime||null)}</span></>:<><button aria-pressed={!following} onClick={()=>setFollowing(false)}>Ranked wallets</button><button aria-pressed={following} onClick={()=>setFollowing(true)}>Following · {Object.keys(followed.wallets).length}</button><span>Ranking {time(data?.kolTime||null)}</span></>}<span>{shownCount} shown{dep&&filteredDeployers.length>shownCount?' · first 40':''}</span></div>
    {sourceError&&<p role="status">Current source data is unavailable. Refresh to try again.</p>}
    {dep ? filteredDeployers.slice(0,40).map(row=><article className={s.item} key={row.wallet}>
      <div><a title={row.wallet} href={walletLink(row.wallet)}>{short(row.wallet)} <ArrowUpRight size={13}/></a><small><a href={'https://pumpdata.fun/check/'+row.mint} target="_blank" rel="noreferrer">Launch record ↗</a> · {time(row.at)}</small></div><DeployerStats row={row}/>
      <div className={s.rowActions}><Rating wallet={row.wallet}/><a className={s.button} href={mintLink(row.mint)}>Investigate launch <ArrowUpRight aria-hidden="true" size={13}/></a><a className={s.button} href={walletLink(row.wallet)}>Trace deployer <ArrowUpRight aria-hidden="true" size={13}/></a></div>
    </article>) : sortedKols.map(({wallet,name,row})=><article className={s.item} key={wallet}><div><a title={wallet} href={walletLink(wallet)}>{row && <em>#{row.rank}</em>} {name} <ArrowUpRight size={13}/></a><small>{short(wallet)} · {row?<a href={row.source} target="_blank" rel="noreferrer">Kolscan ↗</a>:'Outside current rank sample'}</small></div>
      {row && <div className={s.stats}><span className={s.tag} title={row.label===seenAge.label?seenAge.note:undefined}>{row.label}</span>{row.flow!==null && <span><b>{row.flow.toLocaleString(undefined,{maximumFractionDigits:1})}</b> SOL net flow</span>}{row.coins!=null && <span><b>{row.coins}</b> coins</span>}{row.hold!==null && <span><b>{row.hold<60?Math.round(row.hold)+'s':Math.round(row.hold/60)+'m'}</b> median hold</span>}{row.flips!==null && <span><b>{Math.round(row.flips*100)+'%'}</b> flip share</span>}</div>}
      <div className={s.rowActions}><button className={s.button} aria-pressed={!!followed.wallets[wallet]} onClick={()=>followed.toggle(wallet,name)}><Bookmark size={13}/>{followed.wallets[wallet]?'Following':'Follow'}</button><a className={s.button} href={walletLink(wallet)}>Trace trades &amp; transfers <ArrowUpRight aria-hidden="true" size={13}/></a></div></article>)}
    {!shownCount&&<p role="status">{busy?'Loading wallet records…':query?'No matching record in this sample.':!dep&&following?'Follow a ranked wallet to save it here.':dep?'No recent deployers returned.':'No ranked wallets available.'}</p>}
    {followed.error&&!dep&&<p role="status">This browser could not save followed wallets.</p>}
    <footer>{dep?'Each history is measured before that wallet’s listed launch. Graduation means completion of the bonding curve. Ratings are yours and saved on this device. No physical location is inferred or displayed.':('Trading record '+time(data?.recordTime||null)+'. Signals cover sampled Pump.fun and PumpSwap trades; net flow is not total profit, and names are directory labels, not verified identities. '+seenAge.label+'. '+seenAge.note+' '+(data?.recordsError?'Performance source unavailable.':''))}</footer>
  </section></TableSizeScope>
  {!dep && <KolActivity activity={data?.kolActivity} tokens={tokens} loading={busy} error={err} onRefresh={retry}/> }</>;
}
