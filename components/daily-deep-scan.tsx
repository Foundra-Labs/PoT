'use client';
import { isLiveScanNetwork } from '@/lib/proof/live-networks.mjs';

import { useCallback, useEffect, useRef, useState } from 'react';
import { conditionSummary, conditionCards, type launchConditions } from '@/lib/proof/daily-conditions.mjs';
import { dailyScreeningSummary } from '@/lib/proof/daily-deep-scan.mjs';
import { nextDailyReset } from '@/lib/proof/review-labels.mjs';
import { tokenOverviewHref } from '@/lib/proof/token-overview.mjs';
import type { TokenBrief, TokenBriefTarget } from '@/lib/proof/token-brief';
import styles from './daily-deep-scan.module.css';

type Coverage={chain:string;status:string;qualified:number;checkedAt:number|null};
type Screening={ranked:number;examined:number;lastRank:number;unexamined:number;limit:number};
type Pick={screening?:Screening;day:string;target:TokenBriefTarget;qualified:number;coverage:Coverage[];score:number;rank:number;
  factors:{price:number;volume:number;liquidity:number;activity:number};sampledAt:number;generatedAt:number;
  rankSnapshot:{change:number;volume:number;liquidity:number;buys:number;sells:number};brief:TokenBrief;
  holders:{status:string;checked:number;attempted:number;holders:{wallet:string;name:string;amount:string}[]}|null;
  launch:{mint:string;creator?:string;payer?:string;signature:string;launchedAt?:string}|null};
type MarketRow=TokenBriefTarget&{symbol:string|null;name:string|null;change:number;volume:number;liquidity:number};
type MarketBrief={conditions?:{launches:ReturnType<typeof launchConditions>;holders:unknown;accounts:unknown};checkedAt:number;sampledPools:number;tracked:number;up:number;down:number;flat:number;median:number|null;
  gainers:MarketRow[];losers:MarketRow[];active:MarketRow[];partial:boolean;sources:{label:string;status:string}[]};
type Reply={day:string;status:'ready'|'not-run'|'running'|'retry'|'no-pick'|'source-unavailable';screening?:Screening;marketBrief?:MarketBrief|null;lastOutcome?:{screening?:Screening;marketBrief?:MarketBrief|null};report?:Pick|null;message?:string;coverage?:Coverage[]};
const chainNames:Record<string,string>={solana:'Solana',bsc:'BNB Smart Chain',robinhood:'Robinhood Chain'};
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6});
const money=(n:number|null|undefined)=>typeof n==='number'&&Number.isFinite(n)?dollars.format(n):'Unknown';
const date=(seconds:number)=>new Date(seconds*1000).toLocaleString();
const safeUrl=(link:unknown)=>{try{const url=new URL(String(link));return typeof link==='string'&&url.protocol==='https:'&&!url.username&&!url.password?url.href:undefined;}catch{return undefined;}};
const checkStatus={concern:'Concern',watch:'Watch',unknown:'Unknown',observed:'Observed'} as const;
const windows=[['m5','5 minutes'],['h1','1 hour'],['h24','24 hours']] as const;
const short=(s:string)=>s.length>16?s.slice(0,7)+'…'+s.slice(-6):s;
const percent=(value:number|null|undefined)=>typeof value==='number'&&Number.isFinite(value)?value.toFixed(2)+'%':'Unknown';

function SampleCoverage({entries}:{entries:Coverage[]}){
  return <ul className={styles.coverage}>{entries.map(row=><li key={row.chain}>
    <strong>{chainNames[row.chain]||row.chain}</strong> <span>{row.status==='unavailable'?'Unavailable':row.status==='partial'?'Partial sample':'Sample returned'}</span>
    {row.status!=='unavailable'&&<span> · {row.qualified} eligible{row.checkedAt?' · '+date(row.checkedAt):''}</span>}
  </li>)}</ul>;
}

function MarketBriefing({brief}:{brief:MarketBrief}){
  const groups=[['Top gainers',brief.gainers],['Top decliners',brief.losers],['Most active by volume',brief.active]] as const;
  return <section className={styles.panel} aria-label="Daily market briefing">
    <p className={styles.label}>Rolling 24 hours · Solana</p><h2>Daily market briefing</h2>
    <p>Snapshot retrieved {date(brief.checkedAt)}{brief.partial?' · Partial source coverage':''}.</p>
    {brief.tracked>0&&<p><strong>{brief.up} of {brief.tracked} qualifying tokens rose</strong> over 24 hours. {brief.down} fell and {brief.flat} held steady. The median price change was {percent(brief.median)}.</p>}
    {brief.conditions&&<>
      <p>{conditionSummary(brief.conditions)}</p>
      <details><summary>Coverage and underlying counts</summary><dl className={styles.conditions}>{conditionCards(brief.conditions).map(card=><div key={card.label}><dt>{card.label}</dt><dd>{card.value}</dd><dd className={styles.detail}>{card.detail}</dd></div>)}</dl></details>
      {brief.conditions.launches.top.length>0&&<section><h3>Significant new pairs</h3><ul className={styles.launches}>{brief.conditions.launches.top.map((row:TokenBriefTarget&{name:string|null;symbol:string|null;volume:number;liquidity:number;createdAt:number})=><li key={row.pool}>
        <strong><a href={tokenOverviewHref(row)??undefined}>{row.name||row.symbol||short(row.mint)}</a></strong>{row.name&&row.symbol?' · '+row.symbol:''}
        <span>{money(row.volume)} volume · {money(row.liquidity)} liquidity · opened {date(row.createdAt)}</span>
        <details><summary>Check mint and pool</summary><p>Mint <code>{row.mint}</code><br/>Pool <code>{row.pool}</code></p><a href={'https://solscan.io/token/'+row.mint} target="_blank" rel="noreferrer">Inspect mint on Solscan</a></details>
      </li>)}</ul></section>}
      <p className={styles.label}>Pair counts cover observed Solana pools. Holder changes use up to 16 sampled mints ranked by volume. Account creations come from system instructions in the displayed finalized blocks and include program accounts. A wallet’s first appearance in the scanner is a separate observation.</p>
    </>}
    <details><summary>Price breadth and market movers</summary>
    <dl className={styles.metrics}><div><dt>Exact pools sampled</dt><dd>{brief.sampledPools}</dd></div>
      <div><dt>Tokens with enough data</dt><dd>{brief.tracked}</dd></div>
      <div><dt>Up / Down / Flat</dt><dd>{brief.up} / {brief.down} / {brief.flat}</dd></div>
      <div><dt>Median 24h move</dt><dd>{percent(brief.median)}</dd></div></dl>
    <p>One pool per mint: the deepest sampled pool with 24h history, at least $10K liquidity and $15K 24h volume. This sample does not represent all Solana pools. Movers have not cleared the daily risk checks.</p>
    {groups.map(([label,rows])=><section key={label}><h3>{label}</h3>{rows.length?<ol>{rows.map(row=>{
      const href=tokenOverviewHref(row),name=row.symbol||row.name||short(row.mint);
      return <li key={row.mint}>{href?<a href={href}>{name}</a>:<strong>{name}</strong>} · {row.change>0?'+':''}{percent(row.change)} · {money(row.volume)} volume · {money(row.liquidity)} liquidity</li>;
    })}</ol>:<p>None in this snapshot.</p>}</section>)}
    </details>
    {!!brief.sources.length&&<details><summary>Market sources</summary><ul>{brief.sources.map(source=><li key={source.label}>{source.label} · {source.status==='ok'?'Returned':'Unavailable'}</li>)}</ul></details>}
  </section>;
}
export default function DailyDeepScan(){
  const [data,setData]=useState<Reply|null>(null),[busy,setBusy]=useState<'read'|'run'|null>('read'),[error,setError]=useState('');
  const controller=useRef<AbortController|null>(null);
  const request=useCallback(async(method:'GET'|'POST')=>{
    if(controller.current)return;
    const current=new AbortController();controller.current=current;setBusy(method==='POST'?'run':'read');setError('');
    try{
      const response=await fetch('/api/daily-deep-scan',{method,cache:'no-store',signal:current.signal});
      const body=await response.json() as Reply&{error?:string};
      if(!response.ok&&!body.status)throw Error(body.error||'The daily report could not load.');
      if(controller.current===current)setData(body);
    }catch(e){if(!current.signal.aborted)setError(e instanceof Error?e.message:'Daily scan temporarily unavailable.');}
    finally{if(controller.current===current){controller.current=null;setBusy(null);}}
  },[]);
  useEffect(()=>{
    void request('GET');
    const walletChanged=()=>{controller.current?.abort();controller.current=null;setData(null);void request('GET');};
    window.addEventListener('pot-wallet-session-changed',walletChanged);
    return()=>{controller.current?.abort();controller.current=null;window.removeEventListener('pot-wallet-session-changed',walletChanged);};
  },[request]);
  const reset=nextDailyReset(data?.day);
  const resetLabel=reset?.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  const pick=data?.status==='ready'?data.report:null, market=pick?.brief.market;
  const marketBrief=data?.marketBrief??data?.lastOutcome?.marketBrief;
  const sweep=dailyScreeningSummary(pick?.screening??data?.screening??data?.lastOutcome?.screening);
  const pair=pick&&isLiveScanNetwork(pick.target.network)&&tokenOverviewHref(pick.target);
  const launchHref=pick?.launch&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(pick.launch.signature)?'https://explorer.solana.com/tx/'+pick.launch.signature:undefined;
  return <div className={styles.daily}>
    <section className={styles.panel}>
      <p className={styles.label}>Workspace research · one shared report per UTC day</p>
      <h1>Daily Deep Scan</h1>
      {resetLabel&&<p>Next daily reset: <time dateTime={reset?.toISOString()}>{resetLabel}</time> (your local time).</p>}
      <p>New pairs, notable launches, holder trends and account creation across the Solana sample. When a token clears the evidence checks, its research report follows the market brief.</p>
      <p>Available to the verified dev wallet and active Pro passes. Running or reopening it uses no scan credits.</p>
      <div className={styles.actions}>
        {(!pick||!marketBrief?.conditions)&&<button className="outline-button" type="button" disabled={busy!==null} onClick={()=>void request(data?.status==='running'?'GET':'POST')}>{data?.status==='running'?'Check daily report':pick?'Build market briefing':'Run today’s deep scan'}</button>}
        <button className="outline-button" type="button" disabled={busy!==null} onClick={()=>void request('GET')}>Reload saved report</button>
      </div>
      {busy&&<p role="status">{busy==='run'?'Checking live market data and evidence…':'Opening today’s saved report…'}</p>}
      {error&&<p role="alert">{error}</p>}
      {!busy&&data?.status==='running'&&<p role="status">Today’s scan is already running. Check again shortly.</p>}
      {data?.message&&<p role="status">{data.message}</p>}
      {!pick&&sweep&&<p>{sweep}</p>}
      {!pick&&data?.coverage&&<SampleCoverage entries={data.coverage}/>}
    </section>
    {marketBrief&&<MarketBriefing brief={marketBrief}/>}
    {pick&&market&&<>
      <section className={styles.panel} aria-label="Daily top pick">
        <h3>Screened research pick</h3>
        <p className={styles.label}>{pick.day} UTC · {chainNames[pick.target.network]} · {pick.qualified} eligible 24-hour candidates</p>
        {!isLiveScanNetwork(pick.target.network)&&<p>Archived result from a retired network. New daily scans cover Solana only.</p>}
        <h2>{market.name||market.symbol||short(pick.target.mint)}</h2>
        <p><strong>{pick.score}/100</strong> · Rank #{pick.rank} in the 24-hour market sample at {date(pick.sampledAt)}. Highest-ranked candidate that cleared checks at {date(pick.generatedAt/1000)}. The ranking weighs upward movement, volume, liquidity, and two-sided activity. It does not predict returns or establish safety.</p>
        {sweep&&<p>{sweep}</p>}
        <dl className={styles.metrics}>
          <div><dt>Price movement</dt><dd>{pick.factors.price}/40 · {percent(pick.rankSnapshot.change)}</dd></div>
          <div><dt>Volume</dt><dd>{pick.factors.volume}/30 · {money(pick.rankSnapshot.volume)}</dd></div>
          <div><dt>Liquidity</dt><dd>{pick.factors.liquidity}/20 · {money(pick.rankSnapshot.liquidity)}</dd></div>
          <div><dt>Trade activity</dt><dd>{pick.factors.activity}/10 · {pick.rankSnapshot.buys} buys, {pick.rankSnapshot.sells} sells</dd></div>
        </dl>
        <p>Mint <code>{pick.target.mint}</code><br/>Pool <code>{pick.target.pool}</code></p>
        {pair&&<a className="outline-button" href={pair}>Open full token overview</a>}
        <details><summary>Chains sampled</summary><SampleCoverage entries={pick.coverage}/></details>
      </section>
      <section className={styles.panel}>
        <h2>Exact-pool market</h2>
        <p>Snapshot at {date(market.checkedAt)}. Reopening the daily report does not refresh these numbers.</p>
        <dl className={styles.metrics}>
          <div><dt>Price</dt><dd>{money(market.priceUsd)}</dd></div>
          <div><dt>Liquidity</dt><dd>{money(market.liquidity)}</dd></div>
          <div><dt>Market cap</dt><dd>{money(market.marketCap)}</dd></div>
          <div><dt>FDV</dt><dd>{money(market.fdv)}</dd></div>
          {windows.map(([id,label])=><div key={id}><dt>{label} price / volume</dt><dd>{percent(market.change[id])} · {money(market.volume[id])}</dd></div>)}
        </dl>
      </section>
      <section className={styles.panel}>
        <h2>Risk and launch evidence</h2>
        <ul className={styles.checks}>{pick.brief.checks.map((check,index)=><li key={check.id+'-'+index}><span data-level={check.level}>{checkStatus[check.level]||'Unknown'}</span> <strong>{check.title}</strong><p>{check.detail}</p></li>)}</ul>
        {pick.target.network==='solana'&&<p>{pick.launch?<>{launchHref?<a href={launchHref} target="_blank" rel="noreferrer">Open indexed launch transaction</a>:'An exact-mint launch was indexed.'}{pick.launch.creator&&<> · Creator: <code>{pick.launch.creator}</code></>}{pick.launch.launchedAt&&<> · {new Date(pick.launch.launchedAt).toLocaleString()}</>}</>:
          'The workspace has no locally indexed launch receipt for this mint. That does not mean no launch occurred.'}</p>}
        <p>Bundle membership was not automatically checked. If you have a bundle ID, use the exact token overview to verify it.</p>
      </section>
      <section className={styles.panel}>
        <h2>Sampled KOL holders</h2>
        {pick.holders&&pick.holders.checked>0?<><p>{pick.holders.checked} of {pick.holders.attempted} labelled wallets checked. This is not a complete holder census.</p>
          {pick.holders.holders.length?<ul>{pick.holders.holders.map(holder=><li key={holder.wallet}>{holder.name} ({short(holder.wallet)}): {holder.amount} tokens</li>)}</ul>:
            <p>No positive finalized balance was observed in the wallets checked.</p>}</>:
          <p>{pick.target.network==='solana'?'No holder evidence could be verified in this snapshot.':'This check is currently supported only on Solana.'}</p>}
      </section>
      <section className={styles.panel}>
        <h2>Sources and coverage limits</h2>
        <ul>{pick.brief.sources.map(source=><li key={source.id}>{safeUrl(source.url)?<a href={safeUrl(source.url)} target="_blank" rel="noreferrer">{source.label}</a>:source.label} · {source.status}{source.checkedAt?' · '+date(source.checkedAt):''}. {source.detail}</li>)}</ul>
        {pick.brief.limitations.length>0&&<ul>{pick.brief.limitations.map((text,index)=><li key={index}>{text}</li>)}</ul>}
        <p>Unknown findings are not clean checks. Report saved {date(pick.generatedAt/1000)}; no scan credits used.</p>
      </section>
    </>}
  </div>;
}
