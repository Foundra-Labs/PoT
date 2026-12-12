'use client';
import MintPostResults from './mint-post-results';
import { recordAction } from '../lib/proof/browser-activity.mjs';
import { compareSolanaMint, tokenXLinks } from '@/lib/proof/token-overview.mjs';
import { marketWindowBuyerCoverage } from '@/lib/proof/buyer-coverage.mjs';
import BuyerCoverageNote from './buyer-coverage-note';
import { isLiveScanNetwork } from '@/lib/proof/live-networks.mjs';
import { useEffect, useRef, useState } from 'react';
import { ChartNoAxesCombined, ChevronDown, Clipboard, Search, CircleCheck, CircleAlert, CircleX } from 'lucide-react';
import { reviewLookupHref } from '@/lib/proof/lookup-links.mjs';
import { setupNetworks, type SetupNetwork } from '@/lib/proof/newly-bonded';
import type { TokenBrief } from '@/lib/proof/token-brief';
import PoolChartButton from './pool-chart';
import { TokenDeployer } from './scanner-desk';
import TokenIcon from './token-icon';
import TokenBundleCheck from './token-bundle-check';
import { riskCounts, riskLabels, toneForRisk, toneForSource } from '@/lib/proof/risk-markers.mjs';
import { updatedAgo } from '@/lib/proof/refresh-age.mjs';
import { overviewFinding, plainReading, READING_ADVICE } from '@/lib/proof/scanner-summary.mjs';
import s from './token-overview.module.css';

type Target={network:SetupNetwork;mint:string;pool:string};
type Window='m5'|'h1'|'h24';
type Overview=TokenBrief&{ratings:Record<Window,number|null>;scanId?:string};
type Holder={wallet:string;name:string;amount:string};
type Holders={holders:Holder[];checked:number;attempted:number;checkedAt:number;status:'complete'|'partial'|'unavailable'|'unsupported'};
type Load={key:string;status:'ok'|'signin'|'access'|'error';data?:Overview};
type Props={target:Target;initialWindow?:Window;preview?:{name?:string;symbol?:string;change?:number|null;asOf?:number};signedIn:boolean;scanId?:string;copyAddress:(address:string)=>Promise<void>};
const windows={m5:'5m',h1:'1h',h24:'24h'} as const;
const windowKeys=Object.keys(windows) as Window[];
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
const priceFmt=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumSignificantDigits:5});
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
const money=(n:unknown)=>finite(n)?usd.format(n):null;
const percent=(n:unknown)=>finite(n)?(n>0?'+':'')+n.toLocaleString('en-US',{maximumFractionDigits:2})+'%':null;
const quantity=(n:unknown)=>finite(n)?n.toLocaleString('en-US'):null;
const short=(a:string)=>a.length>12?a.slice(0,6)+'…'+a.slice(-5):a;
const when=(n:unknown)=>finite(n)&&n>0?new Date(n*1000).toLocaleString():null;
const asAddress=(network:SetupNetwork,v:string)=>network==='solana'?v:v.toLowerCase();
const id=(target:Target)=>[target.network,asAddress(target.network,target.mint),asAddress(target.network,target.pool)].join(':');
const sameTarget=(value:unknown,target:Target)=>Boolean(value&&typeof value==='object'&&
  'network'in value&&value.network===target.network&&'mint'in value&&typeof value.mint==='string'&&'pool'in value&&typeof value.pool==='string'&&id(value as Target)===id(target));
function safeUrl(value:unknown) {
  if(typeof value!=='string'||value.length>2048)return;
  try{const link=new URL(value);return link.protocol==='https:'&&!link.username&&!link.password?link.href:undefined;}catch{return;}
}
function age(opened:unknown,at:unknown) {
  if(!finite(opened)||!finite(at)||opened<=0||opened>at)return null;
  const seconds=at-opened;
  return seconds>=86400?Math.floor(seconds/86400)+'d':seconds>=3600?Math.floor(seconds/3600)+'h':Math.floor(seconds/60)+'m';
}
const score=(value:unknown)=>finite(value)&&value>=0&&value<=100?String(value):null;
const validId=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function requestUrl(target:Target,scanId?:string,part?:'holders'|'preview'|'bundle'|'x-posts'|'x-post') {
  const params=new URLSearchParams({network:target.network,mint:target.mint,pool:target.pool});
  if(scanId)params.set('scan',scanId);
  if(part)params.set('part',part);
  return '/api/token-overview?'+params.toString();
}
function validOverview(value:unknown,target:Target):value is Overview {
  if(!value||typeof value!=='object')return false;
  const row=value as Overview;
  return sameTarget(row.target,target)&&finite(row.fetchedAt)&&
    (row.market===null||sameTarget(row.market,target))&&Array.isArray(row.checks)&&Array.isArray(row.sources);
}
function holderProof(value:unknown):Holders|undefined {
  if(!value||typeof value!=='object')return;
  const row=value as Holders;
  if(!['complete','partial','unavailable','unsupported'].includes(row.status)||!Array.isArray(row.holders)||
    !Number.isSafeInteger(row.attempted)||!Number.isSafeInteger(row.checked)||row.attempted<0||row.checked<0||row.checked>row.attempted||
    !finite(row.checkedAt))return;
  const seen=new Set();
  const holders=row.holders.slice(0,50).filter(h=>{
    if(!h||typeof h.wallet!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(h.wallet)||seen.has(h.wallet)||
      typeof h.name!=='string'||typeof h.amount!=='string'||!/^\d{1,40}(?:\.\d{1,18})?$/.test(h.amount)||!/[1-9]/.test(h.amount))return false;
    seen.add(h.wallet);return true;
  });
  return {...row,holders};
}
function resumeHref(target:Target,window?:Window,scanId?:string){
  const params=new URLSearchParams({view:'overview',network:target.network,mint:target.mint,pool:target.pool});
  if(scanId)params.set('scan',scanId);
  if(window)params.set('window',window);
  return '/?view=account&connect=1&next='+encodeURIComponent('?'+params.toString());
}
function RiskMark({tone,label}:{tone:string;label:string}){
  const Icon=tone==='red'?CircleX:tone==='green'?CircleCheck:CircleAlert;
  return <span className={s.marker} data-tone={tone}><Icon size={15} aria-hidden="true"/><span>{label}</span></span>;
}

type SocialPost={id:string;url:string;createdAt:string;source:string;author:string|null;handle:string|null;excerpt:string|null;
  metrics?:Record<string,number>|null;match?:'address'|'cashtag';fetchedAt?:string};
function TokenXPosts({target,scanId,symbol}:{target:Target;scanId?:string;symbol?:string}){
  const links=tokenXLinks(target.mint,symbol);
  const [link,setLink]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [search,setSearch]=useState<{posts:SocialPost[];status:string;capped:boolean}|null>(null);
  const [lookup,setLookup]=useState<{post:SocialPost;hasMint:boolean}|null>(null);
  const work=useRef<AbortController|null>(null);
  useEffect(()=>()=>work.current?.abort(),[]);
  if(!links)return null;
  async function run(single:boolean){
    if(work.current)return;
    const controller=new AbortController();work.current=controller;setBusy(true);setError('');
    if(single)setLookup(null);else setSearch(null);
    try{
      const res=await fetch(requestUrl(target,scanId,single?'x-post':'x-posts')+(single?'&post='+encodeURIComponent(link.trim()):''),
        {cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20_000)])});
      const data=await res.json() as {error?:string;post?:SocialPost;hasMint?:boolean;posts?:SocialPost[];status?:string;capped?:boolean};
      if(!res.ok)throw Error(data.error||'X posts could not be loaded.');
      if(single&&data.post&&typeof data.hasMint==='boolean')setLookup({post:data.post,hasMint:data.hasMint});
      else if(!single&&Array.isArray(data.posts)&&typeof data.status==='string')setSearch({posts:data.posts,status:data.status,capped:data.capped===true});
      else throw Error('X returned an incomplete response.');
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'X posts could not be loaded.');}
    finally{if(!controller.signal.aborted){work.current=null;setBusy(false);}}
  }
  function item(post:SocialPost,label:string){
    const href=/^https:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/\d{13,20}$/.test(post.url)?post.url:null;
    const at=Date.parse(post.createdAt);
    return <li key={post.id}><strong>{label}</strong> · {href?<a href={href} target="_blank" rel="noreferrer">{post.handle?'@'+post.handle:'Open original post'}</a>:null}
      {Number.isFinite(at)&&<small> · <time dateTime={post.createdAt}>{new Date(at).toLocaleString()}</time></small>}
      {post.excerpt?<p>{post.excerpt}</p>:<p>Post text unavailable. The time is derived from the post ID.</p>}
      {post.metrics&&<small>{(['like_count','reply_count','retweet_count'] as const).filter(k=>Number.isFinite(post.metrics?.[k])).map(k=>quantity(post.metrics![k])+' '+({like_count:'likes',reply_count:'replies',retweet_count:'reposts'}[k])).join(' · ')}</small>}
    </li>;
  }
  return <details className={s.panel}><summary>X posts and narrative</summary>
    <p>Look up the exact contract first. Cashtags can refer to unrelated tokens. Posts and engagement do not affect the score or risk checks.</p>
    <div className={s.actions}><a className="outline-button" href={links.mint} target="_blank" rel="noreferrer">Search contract on X</a>
      {links.cashtag&&<a className="outline-button" href={links.cashtag} target="_blank" rel="noreferrer">Search {links.label} on X</a>}
      <button className="outline-button" type="button" disabled={busy} onClick={()=>void run(false)}>Load recent posts</button></div>
    <form className={s.actions} onSubmit={e=>{e.preventDefault();void run(true);}}>
      <label>Public X post link <input type="url" value={link} onChange={e=>setLink(e.target.value)} placeholder="https://x.com/…/status/…" maxLength={600}/></label>
      <button className="outline-button" disabled={busy||!link.trim()}>Inspect post</button>
    </form>
    {busy&&<p role="status">Checking X…</p>}{error&&<p role="alert">{error}</p>}
    {search&&<><p role="status">{search.status==='unconfigured'?'In-app search needs an X API connection. Use the X search links or paste a public post above.':
      search.status==='unavailable'?'X search did not return a usable response.':search.status==='partial'?'Only part of the X search returned.':
      search.posts.length?'Recent X search results.':'No matching posts in the recent search sample.'}{search.capped?' More results may exist.':''}</p>
      <MintPostResults posts={search.posts} render={items=><ul className={s.findings}>{items.map(post=>item(post,post.match==='address'?'Exact contract match':'Cashtag only · token unverified'))}</ul>}/></>}
    {lookup&&<ul className={s.findings}>{item(lookup.post, lookup.hasMint?'Contract shown in excerpt':'Token match not established')}</ul>}
  </details>;
}

function CompareMint({mint}:{mint:string}){
  const [address,setAddress]=useState('');
  const result=compareSolanaMint(mint,address);
  return <details className={s.panel}><summary>Compare contract address</summary>
    <p>Mint for this Solana market<br/><code className={s.fullMint}>{mint}</code></p>
    <label className={s.compare}>Address from the issuer or listing
      <input value={address} onChange={e=>setAddress(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="Paste the full mint address"/>
    </label>
    <p role="status">{result==='match'?'Exact match. Both addresses identify the same mint.':result==='different'?'Different mint. The full addresses differ.':result==='invalid'?'Enter a complete Solana mint address.':''}</p>
    <a href={'https://solscan.io/token/'+mint} target="_blank" rel="noreferrer">Inspect this mint on Solscan</a>
  </details>;
}

export default function TokenOverview({target,preview,signedIn,scanId,copyAddress,initialWindow}:Props){
  const key=id(target)+':'+(scanId||'')+':'+(initialWindow||'');
  const range=initialWindow??'h24';
  const [bundleVerified,setBundleVerified]=useState(false);
  const [load,setLoad]=useState<Load|null>(null),[attempt,setAttempt]=useState(0),[window,setWindow]=useState<Window>(range);
  const [holders,setHolders]=useState<{key:string;data:Holders}|null>(null),[holdersBusy,setHoldersBusy]=useState(false),[holdersError,setHoldersError]=useState(false);
  const [loadedPreview,setLoadedPreview]=useState<{key:string;data?:Props['preview'];status:'ready'|'unlisted'|'failed'}|null>(null);
  const holderRequest=useRef<AbortController|null>(null);
  const {network,mint,pool}=target;
  useEffect(()=>{
    setLoad(null);setBundleVerified(false);setHolders(null);setHoldersBusy(false);setHoldersError(false);
    const controller=new AbortController();
    if(signedIn&&isLiveScanNetwork(network)){
      void (async()=>{
        try{
          const response=await fetch(requestUrl({network,mint,pool},scanId),{cache:'no-store',credentials:'same-origin',
            signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
          if(controller.signal.aborted)return;
          if(response.status===401){setLoad({key,status:'signin'});return;}
          if(response.status===402||response.status===403){setLoad({key,status:'access'});return;}
          if(!response.ok)throw Error();
          const data:unknown=await response.json();
          if(controller.signal.aborted)return;
          if(!validOverview(data,{network,mint,pool}))throw Error();
          const available=(['h24','h1','m5'] as const).find(window=>finite(data.ratings?.[window]));
          setWindow(initialWindow??available??'h24');
          setLoad({key,status:'ok',data});recordAction('overview','tokenOverview');
        }catch{if(!controller.signal.aborted)setLoad({key,status:'error'});}
      })();
    }
    return ()=>{controller.abort();holderRequest.current?.abort();holderRequest.current=null;};
  },[network,mint,pool,scanId,key,signedIn,attempt,initialWindow]);
  const state=load?.key===key?load:undefined;
  const brief=signedIn?state?.data:undefined;
  const needsPreview=isLiveScanNetwork(network)&&(!signedIn||state?.status==='signin'||state?.status==='access');
  useEffect(()=>{
    if(!needsPreview)return;
    const controller=new AbortController();
    void (async()=>{
      try{
        const response=await fetch(requestUrl({network,mint,pool},undefined,'preview')+'&window='+range,{cache:'no-store',
          credentials:'same-origin',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
        if(!response.ok)throw Error();
        const body=await response.json() as {target?:unknown;preview?:Record<string,unknown>|null};
        if(controller.signal.aborted)return;
        if(!sameTarget(body?.target,target))throw Error();
        if(body.preview===null){setLoadedPreview({key,status:'unlisted'});return;}
        const item=body.preview;
        if(!item||item.window!==range||!finite(item.change)||!finite(item.asOf)||item.asOf<=0)throw Error();
        setLoadedPreview({key,status:'ready',data:{
          name:typeof item.name==='string'?item.name.slice(0,120):undefined,
          symbol:typeof item.symbol==='string'?item.symbol.slice(0,40):undefined,
          change:item.change,asOf:item.asOf
        }});
      }catch{if(!controller.signal.aborted)setLoadedPreview({key,status:'failed'});}
    })();
    return ()=>controller.abort();
  },[network,mint,pool,key,range,needsPreview,attempt]);
  const observation=loadedPreview?.key===key?loadedPreview:undefined;
  const teaser=observation?.data??preview;
  const authorizedScanId=validId(brief?.scanId)?brief.scanId:scanId;
  const market=brief?.market;
  const bundleLevel=bundleVerified?'watch':'unknown';
  const checks=brief?[...brief.checks.slice(0,80),{ id:'bundle-receipt',title:'Verified bundle membership',
    level:bundleLevel,detail:network!=='solana'?'Receipt verification isn’t available on this network.':
      bundleVerified?'A finalized receipt matched a transaction with a balance change for this exact mint. Receipt membership is not proof of abuse.':
      'Membership is unknown unless a finalized receipt passes the token match below.' }]:[];
  const counts=riskCounts(checks);
  const needsReview=counts.watch+counts.unknown;
  const finding=overviewFinding(checks);
  const reading=plainReading(checks.map(check=>({title:check.title,level:check.level,alert:check.level==='concern',href:'url' in check?safeUrl(check.url):undefined})));
  const name=market?.name||market?.symbol||teaser?.name||teaser?.symbol||short(mint);
  const title=market?.symbol||teaser?.symbol||name;
  const currentHolders=holders?.key===key?holders.data:undefined;
  const investigate=network==='solana'?reviewLookupHref({kind:'token',address:mint}):null;
  const sourceUrl=safeUrl(market?.sourceUrl);
  const signInUrl=resumeHref(target,initialWindow,scanId);
  async function checkHolders(){
    if(!brief||network!=='solana'||holderRequest.current)return;
    const controller=new AbortController();holderRequest.current=controller;
    setHoldersBusy(true);setHoldersError(false);
    try{
      const response=await fetch(requestUrl(target,authorizedScanId,'holders'),{cache:'no-store',credentials:'same-origin',
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
      if(!response.ok)throw Error();
      const data=holderProof(await response.json());
      if(!data)throw Error();
      if(!controller.signal.aborted)setHolders({key,data});
    }catch{if(!controller.signal.aborted)setHoldersError(true);}
    finally{if(holderRequest.current===controller){holderRequest.current=null;setHoldersBusy(false);}}
  }
  if(!isLiveScanNetwork(network))return <section className={s.card}><h1>Live coverage retired</h1><p>The original report is still in Saved Scans. New scans cover Solana only.</p><a href="/?view=tokens">Open Saved Scans</a></section>;
  return <section className={s.card} aria-label="Token overview">
    <header className={s.header}>
      <TokenIcon network={network} mint={mint} label={title} url={market?.icon} size={40}/>
      <div className={s.identity}><small>{setupNetworks[network]} · Exact-pool overview</small><h1>{title}</h1>{title!==name&&<p>{name}</p>}</div>
      {<button className="outline-button" type="button" onClick={()=>void copyAddress(mint)} aria-label="Copy exact contract"><Clipboard size={15} aria-hidden="true"/>Copy contract</button>}
    </header>
    {brief&&<section className={s.finding} aria-label="Plain reading">
      <h2>{reading.headline}</h2>
      <p>{READING_ADVICE}</p>
      {reading.reasons.length>0&&<ul>{reading.reasons.map(reason=>{const links=Array.isArray(reason.links)&&reason.links.length?reason.links:reason.href?[reason.href]:[];const clock=typeof reason.asOf==='string'&&reason.asOf.length>=16?reason.asOf.slice(11,16)+' UTC':'';const suffix=clock?' as of '+clock:'';const timed=clock&&reason.title.endsWith(suffix);return <li key={reason.title}>{timed?<>{reason.title.slice(0,-clock.length)}<time dateTime={reason.asOf} title={reason.asOf}>{clock}</time></>:reason.title} {links.length?links.map(href=><a key={href} href={href} target="_blank" rel="noreferrer">{links.length>1?'Account ↗':'Evidence ↗'}</a>):<span>source unavailable</span>}</li>;})}</ul>}
    </section>}
    {brief&&<section className={s.finding} data-tone={finding.tone} aria-labelledby="token-finding">
      <span className={s.findingLabel}>Risk snapshot</span>
      <h2 id="token-finding">{finding.title}</h2>
      <p>{finding.detail}</p>
      <p className={s.findingMeta}>{checks.length} checks · {brief.status==='complete'?'Sources returned':brief.status==='partial'?'Partial source coverage':'Source coverage unavailable'}{when(brief.fetchedAt)?' · '+when(brief.fetchedAt):''}</p>
    </section>}
    {!brief?<div className={s.teaser}>
      <h2>{observation?.status==='ready'?'Market move':'Market preview'}</h2>
      {network==='solana'&&<details className={s.panel}><summary>Verify this contract address</summary><CompareMint key={mint} mint={mint}/></details>}
      {network==='solana'&&<div className={s.actions}>
        <a className="outline-button" href={'/?case=token&address='+encodeURIComponent(mint)}>Investigate token</a>
        <a className="outline-button" href={'https://dexscreener.com/solana/'+encodeURIComponent(pool)} target="_blank" rel="noreferrer">Pool chart ↗</a>
        <a className="outline-button" href={'https://solscan.io/token/'+encodeURIComponent(mint)} target="_blank" rel="noreferrer">On-chain records ↗</a></div>}
      {finite(teaser?.change)&&<p><strong>{percent(teaser.change)}</strong> {windows[range]} price change · {observation?.status==='ready'?'Mover sample':'Board snapshot'}{teaser.asOf?' · '+when(teaser.asOf):''}</p>}
      {needsPreview&&observation?.status==='unlisted'&&<p>This pool is outside the latest public top 20 gainers and decliners for {windows[range]}.</p>}
      {needsPreview&&observation?.status==='failed'&&<p role="status">Current mover data is unavailable. <button type="button" className="outline-button" onClick={()=>setAttempt(n=>n+1)}>Retry market data</button></p>}
      {!signedIn||state?.status==='signin'?<><p>Sign in to open the full rating, holder evidence and interactive pool chart.</p><a className="outline-button" href={signInUrl}>Sign in to view overview</a></>:
       state?.status==='access'?<><p>This market teaser doesn’t include the full paid overview. Open your saved scan for this pool, or review scanner access.</p><div className={s.actions}><a className="outline-button" href="/?view=tokens">Open scanner and saved scans</a><a className="outline-button" href="/?view=credits">Scanner access</a></div></>:
       state?.status==='error'?<><p role="status">This overview could not be loaded. No scan credits were used.</p><button type="button" className="outline-button" onClick={()=>setAttempt(v=>v+1)}>Retry overview</button></>:
       <p role="status">Loading this exact pool’s overview…</p>}
    </div>:<>
      <div className={s.windowPicker} role="group" aria-label="Market timeframe">{windowKeys.map(key=><button type="button" className="outline-button" key={key} aria-pressed={window===key} onClick={()=>setWindow(key)}>{windows[key]}</button>)}</div>
      <dl className={s.stats}>
        {score(brief.ratings?.[window]) && <div><dt>{windows[window]} rating</dt><dd>{score(brief.ratings?.[window])}<small> /100</small></dd></div>}
        {money(market?.liquidity) && <div><dt>Pool liquidity</dt><dd>{money(market?.liquidity)}</dd></div>}
        {percent(market?.change?.[window]) && <div><dt>{windows[window]} price change</dt><dd>{percent(market?.change?.[window])}</dd></div>}
        {money(market?.volume?.[window]) && <div><dt>{windows[window]} volume</dt><dd>{money(market?.volume?.[window])}</dd></div>}
      </dl>
      <p className={s.muted}>{finite(market?.checkedAt) ? updatedAgo(market.checkedAt * 1000) : 'Market data was not returned'} · {brief.status==='complete'?'Sources returned':brief.status==='partial'?'Some sources returned':'Sources unavailable'}. Ratings describe observed activity, not safety or future returns.</p>
      <BuyerCoverageNote className={s.muted} coverage={market?marketWindowBuyerCoverage(market,window,brief.status):null} status={brief.status==='unavailable'?'failed':market?'ready':'empty'} />
      <div className={s.actions}>
        <PoolChartButton className="outline-button" target={{network,pool,mint,name:title,icon:market?.icon,restrictBuying:true}}><ChartNoAxesCombined size={16} aria-hidden="true"/>Exact-pool chart</PoolChartButton>
        {investigate&&<a className="outline-button" href={investigate}><Search size={16} aria-hidden="true"/>Trace wallet movements</a>}
      </div>
      <section className={s.panel} aria-label="Sampled KOL holders">
        <div className={s.sectionHead}><div><h2>KOL holders</h2><p>Balances for a small labelled wallet sample, not a complete holder list.</p></div>
          {network==='solana'&&<button type="button" className="outline-button" disabled={holdersBusy} onClick={()=>void checkHolders()}>{holdersBusy?'Checking…':currentHolders?'Refresh sample':'Check holders'}</button>}</div>
        {network!=='solana'?<p className={s.muted}>On-chain holder checks aren’t available for this network yet.</p>:
          holdersError?<p role="status">The latest holder check failed. Try again. Any result below is from the earlier check.</p>:
          !currentHolders&&!holdersBusy?<p className={s.muted}>Holder checks are on demand and use no scan credits.</p>:null}
        {currentHolders&&<><p className={s.muted} role="status">{currentHolders.checked} of {currentHolders.attempted} sampled wallets checked · {when(currentHolders.checkedAt)}{currentHolders.status!=='complete'&&' · '+currentHolders.status+' coverage'}</p>
          {currentHolders.holders.length>0?<ul className={s.holderList}>{currentHolders.holders.map(h=><li key={h.wallet}>
            <a href={reviewLookupHref({kind:'wallet',address:h.wallet})||undefined} title={h.wallet}>{h.name||short(h.wallet)}</a><span>{h.amount} tokens</span>
          </li>)}</ul>:<p>{currentHolders.checked>0?'No positive balance found among checked wallets.':'No verified balance was returned.'} This does not establish that no KOL holds the token.</p>}</>}
      </section>
      <details className={s.panel}><summary><ChevronDown size={17} aria-hidden="true"/>Market details</summary>
        {network==='solana'&&<CompareMint key={mint} mint={mint}/>}
        <dl className={s.details}>
          {finite(market?.priceUsd) && <div><dt>Price</dt><dd>{priceFmt.format(market.priceUsd)}</dd></div>}
          {money(market?.marketCap) && <div><dt>Market cap</dt><dd>{money(market?.marketCap)}</dd></div>}
          {money(market?.fdv) && <div><dt>FDV</dt><dd>{money(market?.fdv)}</dd></div>}
          {age(market?.createdAt,market?.checkedAt) && <div><dt>Pool age at sample</dt><dd>{age(market?.createdAt,market?.checkedAt)}</dd></div>}
          {quantity(market?.txns?.[window]?.buys) && quantity(market?.txns?.[window]?.sells) && <div><dt>{windows[window]} buys / sells</dt><dd>{quantity(market?.txns?.[window]?.buys)} / {quantity(market?.txns?.[window]?.sells)}</dd></div>}
          {Number.isSafeInteger(market?.txns?.[window]?.buyers) && <div><dt>{windows[window]} unique buyers</dt><dd>{quantity(market?.txns?.[window]?.buyers)}</dd></div>}
          {market?.dex && <div><dt>Venue</dt><dd>{market.dex}</dd></div>}
          <div><dt>Contract</dt><dd><code>{mint}</code></dd></div>
          <div><dt>Exact pool</dt><dd><code>{pool}</code></dd></div>
        </dl>
        {sourceUrl&&<a href={sourceUrl} target="_blank" rel="noreferrer">Exact-pool market source</a>}
      </details>
      {network==='solana'&&<TokenXPosts key={key+':'+(authorizedScanId??'')} target={target} scanId={authorizedScanId} symbol={market?.symbol}/>}
      <details className={s.panel}><summary className={s.riskHeader}><span><ChevronDown className={s.chevron} size={17} aria-hidden="true"/>Risk, launch and sources</span>
          <span className={s.riskCounts} aria-label={checks.length+' total checks'}><small>{checks.length} checks</small><RiskMark tone="red" label={counts.concern+' concerns'}/><RiskMark tone="yellow" label={needsReview+' review'}/><RiskMark tone="green" label={counts.observed+' observed'}/></span></summary>
        <p className={s.muted}>{finite(brief.fetchedAt) ? updatedAgo(brief.fetchedAt * 1000) : 'This overview has no retrieval time'} · {checks.length} checks. Yellow is a review item. Green means observed without a concern on that check, not safe.</p>
        <ul className={s.findings}>{checks.map((check,i)=>{
          const source='source'in check?check.source:undefined,url='url'in check?safeUrl(check.url):undefined;
          const label=check.level==='unknown'?'Unverified':Object.hasOwn(riskLabels,check.level)?riskLabels[check.level as keyof typeof riskLabels]:'Unverified';
          return <li key={check.id+':'+i} data-level={check.level}><div className={s.checkHeading}><RiskMark tone={toneForRisk(check.level)} label={label}/><strong>{check.title}</strong></div><p>{check.detail}</p>
            {source&&(url?<a href={url} target="_blank" rel="noreferrer">{source}</a>:<span>{source}</span>)}</li>;
        })}</ul>
        {network==='solana'&&<><TokenBundleCheck key={key} mint={mint} url={requestUrl(target,authorizedScanId,'bundle')} onStatus={setBundleVerified}/>
          <div className={s.deployer}><h3>Exact launch and deployer</h3><TokenDeployer key={key} mint={mint} scanId={authorizedScanId}/></div></>}
        {brief.sources.length>0&&<><h3>Sources</h3><ul className={s.findings}>{brief.sources.slice(0,30).map((source,i)=>{
          const url=safeUrl(source.url);return <li key={source.id+':'+i}><div className={s.checkHeading}><RiskMark tone={toneForSource(source.status)} label={source.status==='ok'?'Returned':source.status==='partial'?'Partial':source.status==='unsupported'?'Unsupported':'Unavailable'}/><strong>{url?<a href={url} target="_blank" rel="noreferrer">{source.label}</a>:source.label}</strong></div><small>{when(source.checkedAt)}</small><p>{source.detail}</p></li>;
        })}</ul></>}
        {!!brief.limitations?.length&&<><h3>Coverage limits</h3><ul>{brief.limitations.slice(0,20).map((text,i)=><li key={i}>{text}</li>)}</ul></>}
      </details>
    </>}
  </section>;
}
