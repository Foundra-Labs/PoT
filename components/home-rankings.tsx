'use client';
import { useState, useEffect, type MouseEventHandler } from 'react';
import { ArrowDownLeft, ArrowUpRight, ChartNoAxesCombined, RefreshCw, Rocket, Users } from 'lucide-react';
import type { BoardId, HomeRow } from '@/lib/proof/home-boards';
import { boardSorts, boardValue, orderBoard } from '@/lib/proof/home-leaderboard-sort';
import SignalWire from './signal-wire';
import { MarketWindowSwitch, PoolActivityList } from './pool-activity-list';
import type { MoverSide } from '@/lib/proof/wire-market';
import activityStyles from './pool-activity-list.module.css';
import { useHomeBoard, type BoardState } from './use-home-board';
import TokenBadge from './token-badge';
import {formatSpend} from '@/lib/proof/buyer-evidence.mjs';
import BuyerXMentions from './buyer-x-mentions';
import BuyerCoverageNote from './buyer-coverage-note';
import { refreshLabel, updatedAgo } from '@/lib/proof/refresh-age.mjs';
import { marketLeads } from '@/lib/proof/scanner-summary.mjs';
import s from './home-rankings.module.css';

const boards = [
  {id:'buying', title:'Tokens by unique buyers', detail:'Buying wallets in the sampled slots.', view:'terminal', icon:ArrowDownLeft, headers:['Token','Buyers in sample','Spend','Buys / sells']},
  {id:'movers', title:'Market movers', detail:'Ranked by price gain · $25K minimum pool liquidity', view:'market', icon:ChartNoAxesCombined, headers:['Token','Gain','Volume','Liquidity']},
  {id:'kols', title:'KOL wallets', detail:'Publicly labeled wallets in source order', view:'kols', icon:Users, headers:['Trader','Wallet address']},
  {id:'launches', title:'Newly bonded', detail:'Newest Pump.fun graduations and migrations', view:'bonded', icon:Rocket, headers:['Token','Event','UTC']},
] as const;
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:1});
const ranges={m5:'5m',h1:'1h',h24:'24h'} as const;
const short=(value:string)=>value.slice(0,5)+'…'+value.slice(-4);
const clocks=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
const percent=new Intl.NumberFormat('en',{maximumFractionDigits:2,signDisplay:'always'});
function RankCells({id,row,sample,follow,countLabel}:{id:BoardId;row:HomeRow;sample?:number;follow:MouseEventHandler<HTMLAnchorElement>;countLabel?:string}) {
  const badge=row.mint && <TokenBadge mint={row.mint} info={{symbol:row.symbol,name:row.name,iconUrl:row.icon}} size={23} showName/>;
  const wallet=id==='kols';
  return <>
    <th scope="row"><a className={s.identity} href={row.href} onClick={follow} title={row.address}>{wallet?
      <><i className={s.avatar} aria-hidden="true">{(row.name||row.address).slice(0,2)}</i><span>{row.name||short(row.address)}</span></>:badge}</a></th>
    {id==='buying' && <>
      <td className={s.numeric} title={countLabel || 'Wallets seen buying in the evenly sampled slots'}>{row.signature
        ? <a href={'https://explorer.solana.com/tx/'+row.signature} target="_blank" rel="noreferrer">{row.buyers}</a>
        : row.buyers}</td>
      <td className={s.spend}>{sample ? <a href={'/mint-investigation?mint='+row.address+'&sample='+sample}
        aria-label={'View buyer evidence for '+(row.name || row.symbol || row.address)}>
        {row.spend?.amounts.length ? row.spend.amounts.map(amount=><span key={amount.asset}>{formatSpend(amount.total)} {amount.asset}</span>) : null}
      </a> : null}</td>
      <td><span className={s.tradeCount}><b className={s.buy}>{row.buys}</b> / <b className={s.sell}>{row.sells}</b></span></td></>}
    {id==='movers'&&<><td className={s.gain}>{row.change==null?null:percent.format(row.change)+'%'}</td><td className={s.numeric}>{row.volume==null?null:money.format(row.volume)}</td><td className={s.numeric}>{row.liquidity==null?null:money.format(row.liquidity)}</td></>}
    {id==='kols'&&<td className={s.address} title={row.address}>{short(row.address)}</td>}
    {id==='launches'&&<><td>{row.event}</td><td className={s.numeric}>{row.time?clocks.format(row.time*1000):null}</td></>}
  </>;
}

function RankingPanel({board,state,follow,standalone=false,range='h1',changeRange}:{board:typeof boards[number];state:BoardState;follow:MouseEventHandler<HTMLAnchorElement>;standalone?:boolean;range?:keyof typeof ranges;changeRange?:(value:keyof typeof ranges)=>void}) {
  const {data,phase,retry,stale}=state;
  const [showX, setShowX] = useState(false);
  useEffect(() => {
    if (board.id==='buying') try { setShowX(sessionStorage.getItem('pot-buyers-show-x')==='1'); } catch {}
  },[board.id]);
  function toggleX(enabled:boolean) {
    setShowX(enabled);
    try { sessionStorage.setItem('pot-buyers-show-x', enabled?'1':'0'); } catch {}
  }
  const [sort, setSort] = useState(board.id==='buying' ? 'buyers' : 'source');
  const [asc, setAsc] = useState(board.id!=='buying');
  const options: Record<string,string> = boardSorts[board.id];
  const rows = orderBoard(data?.rows ?? [], board.id, sort, asc);
  const extra = ['marketCap','net','trades','buyShare','turnover'].includes(sort) || (board.id==='movers' && (sort==='buyers'||sort==='sellers'));
  const textOrder = ['name','address','event'].includes(sort);
  const storageKey='pot-board-sort:v1:'+board.id;
  useEffect(()=>{
    try{
      const stored=JSON.parse(sessionStorage.getItem(storageKey)||'null');
      if(stored&&Object.hasOwn(boardSorts[board.id],stored.sort)&&typeof stored.asc==='boolean'){
        setSort(stored.sort);setAsc(stored.asc);
      }
    }catch{}
  },[board.id,storageKey]);
  function order(metric:string,ascending:boolean){
    setSort(metric);setAsc(ascending);
    try{sessionStorage.setItem(storageKey,JSON.stringify({sort:metric,asc:ascending}));}catch{}
  }
  function choose(metric:string){order(metric,['source','name','address','event'].includes(metric));}
  const Icon=board.icon;
  return <section className={s.panel} data-board={board.id} aria-labelledby={'rank-'+board.id}>
    <header className={s.panelHead}><span className={s.glyph}><Icon size={19} aria-hidden="true"/></span>
      <div><h2 id={'rank-'+board.id}>{board.title}</h2><p>{board.detail}</p></div>
      {board.id==='movers'&&<div className={s.ranges} role="group" aria-label="Market movers timeframe">{(Object.keys(ranges) as (keyof typeof ranges)[]).map(value=><button key={value} type="button" aria-pressed={value===range}
        onClick={()=>changeRange?.(value)}>{ranges[value]}</button>)}</div>}
      {!standalone&&<a className={s.open} aria-label={'Open '+board.title+' tool'} href={'/?view='+board.view} onClick={follow}><ArrowUpRight size={17}/></a>}
    </header>
    {(board.id==='buying' || (board.id==='movers' && (sort==='buyers' || sort==='sellers'))) &&
      <BuyerCoverageNote className={s.coverageNote} coverage={data?.buyerCoverage} status={!data && phase==='loading' ? 'loading' : !data ? 'failed' : rows.length ? 'ready' : 'empty'} />}
    {rows.length>0 && <details className={s.sortMenu}>
      <summary>{board.id==='buying'?'Sort & columns':'Sort'} · {options[sort]} {asc?'↑':'↓'}</summary>
      <div className={s.sortLine}>
      <label>Sort listed {board.id === 'kols' ? 'wallets' : 'tokens'} <select aria-label={'Sort ' + board.title} value={sort} onChange={e => choose(e.target.value)}>
        {Object.entries(options).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <button type="button" aria-label={'Reverse ' + board.title + ' sort direction'} onClick={() => order(sort,!asc)}>{textOrder ? (asc ? 'A–Z' : 'Z–A') : (asc ? '↑ Ascending' : '↓ Descending')}</button>
      </div>
      {board.id==='buying' && <label className={s.socialToggle}><input type="checkbox" checked={showX} onChange={e=>toggleX(e.target.checked)}/>Show X mentions (7d)</label>}
    </details>}
    {showX && rows.length>0 && <p className={s.socialNote}>{data?.xSearchConfigured
      ? 'Counts use recent exact-mint results. Open buyer evidence for the full search window and transaction checks.'
      : 'X API disconnected. Open a mint search on X to check mentions.'}</p>}
    <div className={s.scroll} data-empty={!rows.length} tabIndex={0} role="region" aria-label={board.title+' ranked results'}>
      <table aria-labelledby={'rank-'+board.id}><thead><tr><th scope="col" className={s.rank} title="Source rank">#</th>{board.headers.map(h=><th scope="col" key={h}>{h}</th>)}{extra && <th scope="col" aria-sort={asc ? 'ascending' : 'descending'}>{options[sort]}</th>}{showX && <th scope="col">X mentions · 7d</th>}</tr></thead>
        <tbody> {rows.map(({row,rank}) => {
          const value = boardValue(row, sort);
          return <tr key={row.href + row.address}><td className={s.rank}>{rank}</td><RankCells row={row} id={board.id} sample={data?.sampleId} follow={follow} countLabel={data?.buyerCoverage?.countLabel}/>
            {extra && typeof value === 'number' && <td className={s.numeric}>{sort === 'marketCap' ? money.format(value) : sort==='buyShare' ? Math.round(value)+'%' : sort==='turnover' ? value.toFixed(2)+'×' : value.toLocaleString()}</td>}
            {showX && <BuyerXMentions row={row} configured={data?.xSearchConfigured===true}/>}</tr>;
        })}</tbody></table>
      {!data?.rows.length && <div className={s.empty} role="status">
        {phase==='loading'?<><span className={s.dots} aria-hidden="true"/>Checking source…</>:phase==='failed'?
        <>{board.id==='buying'?'Fresh block sample unavailable.':'Current ranking unavailable.'}<button onClick={retry}>Retry</button></>
        :board.id==='buying'?'No qualifying buys in these blocks.':'No qualifying entries in this sample.'}
      </div>}
    </div>
    <footer><span>{data&&phase==='failed'?<strong className={s.delayed}>{refreshLabel({ at: data.asOf * 1000, failed: true })} · </strong>:data&&stale?<strong className={s.delayed}>{updatedAgo(data.asOf * 1000)} · </strong>:data&&phase==='loading'?'Refreshing · ':''}{data?
      <>{data.source} · <time title={new Date(data.asOf*1000).toUTCString()} dateTime={new Date(data.asOf*1000).toISOString()}>{stale?new Date(data.asOf*1000).toLocaleString('en-GB',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}):clocks.format(data.asOf*1000)} UTC</time></>:
      {buying:'Finalized blocks',movers:'Market scanner',kols:'Kolscan leaderboard',launches:'Pump.fun · past hour'}[board.id]}</span>
      <span>{data?data.rows.length+' shown':'Top 20'}</span></footer>
  </section>;
}

function useMarketRange(){
  const [range,setRange]=useState<keyof typeof ranges>('h24');
  useEffect(()=>{try{
    const value=sessionStorage.getItem('pot-mover-window');
    if(value&&Object.hasOwn(ranges,value))setRange(value as keyof typeof ranges);
  }catch{}},[]);
  function choose(value:keyof typeof ranges){
    setRange(value);
    try{sessionStorage.setItem('pot-mover-window',value);}catch{}
  }
  return [range,choose] as const;
}

export function PublicMarket({auto,follow}:{auto:boolean;follow:MouseEventHandler<HTMLAnchorElement>}) {
  const metrics: Record<string,string> = boardSorts.movers;
  const [range,setRange]=useMarketRange();
  const [side,setSide]=useState<MoverSide>('gainers');
  const [optionsOpen,setOptionsOpen]=useState(false);
  const [metric,setMetric]=useState('source'), [asc,setAsc]=useState(true);
  useEffect(()=>{
    try {
      if(sessionStorage.getItem('pot-market-side')==='decliners')setSide('decliners');
      const prefs=JSON.parse(sessionStorage.getItem('pot-board-sort:v1:movers')||'null');
      if(prefs && Object.hasOwn(metrics,prefs.sort) && typeof prefs.asc==='boolean') {
        setMetric(prefs.sort);setAsc(prefs.asc);
      }
    }catch{}
  },[]);
  function chooseSide(value:MoverSide) {
    setSide(value);
    try{sessionStorage.setItem('pot-market-side',value);}catch{}
  }
  function order(key:string,ascending:boolean) {
    setMetric(key);setAsc(ascending);
    try{sessionStorage.setItem('pot-board-sort:v1:movers',JSON.stringify({sort:key,asc:ascending}));}catch{}
  }
  const {data,phase,retry}=useHomeBoard('movers',auto,0,range,true,side);
  const items=orderBoard(data?.rows??[],'movers',metric,asc);
  return <section className={s.home+' scan-workspace'}><header className="scan-heading"><h1>Market scanner</h1>
    <p><a href="/?view=early" onClick={follow}>Early pools</a> from 15 minutes to 48 hours old.</p>
    <div className="scan-controls">
      <MarketWindowSwitch value={range} onChange={setRange}/>
      <button type="button" className="scan-menu-button" aria-expanded={optionsOpen} aria-controls="public-market-options" onClick={()=>setOptionsOpen(!optionsOpen)}>Filters &amp; sort</button>
      <button type="button" className="scan-refresh" aria-label="Refresh market data" onClick={retry} disabled={phase==='loading'}><RefreshCw size={15}/></button>
      {data ? <span>{phase==='failed' ? refreshLabel({ at: data.asOf * 1000, failed: true }) : updatedAgo(data.asOf * 1000)}</span> : null}
    </div></header>
    <div id="public-market-options" className="scan-options" hidden={!optionsOpen}>
      <div className="scan-fields">
        <label>Market direction<select value={side} onChange={e=>chooseSide(e.target.value as MoverSide)}>
          <option value="gainers">Gainers</option><option value="decliners">Decliners</option></select></label>
        <label>Sort listed tokens<select aria-label="Sort Market movers" value={metric} onChange={e=>order(e.target.value,e.target.value==='source')}>
          {Object.entries(metrics).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label>Sort direction<select value={asc?'asc':'desc'} onChange={e=>order(metric,e.target.value==='asc')}>
          <option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
      </div>
      <p className="scan-note">Top 20 {side} in sampled Solana pools with at least $25K in liquidity.</p>
    </div>
    <div className={activityStyles.status} role="status"><strong>{side==='gainers'?'Gainers':'Decliners'}</strong> · {metrics[metric]} {asc?'↑':'↓'} · {data?<>{phase==='failed'?refreshLabel({ at: data.asOf * 1000, failed: true })+' · ':phase==='loading'?'Refreshing · ':updatedAgo(data.asOf * 1000)+' · '}{data.source}
      · <time dateTime={new Date(data.asOf*1000).toISOString()}>{new Date(data.asOf*1000).toLocaleString('en-GB',{timeZone:'UTC',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})} UTC</time> · {items.length} pools</>:phase==='loading'?'Checking pools…':'Current market data unavailable.'}</div>
    <BuyerCoverageNote className={s.coverageNote} coverage={data?.buyerCoverage} status={!data && phase==='loading' ? 'loading' : !data ? 'failed' : items.length ? 'ready' : 'empty'} />
    <div className={activityStyles.frame}>{items.length?<PoolActivityList items={items} range={range} follow={follow}/>:<div className={activityStyles.feedback}>
      {phase==='failed'?<button onClick={retry}>Retry market data</button>:phase==='loading'?'Loading market activity…':'No qualifying '+side+' in this sample.'}</div>}</div>
    <details className={activityStyles.note}><summary>How metrics are counted</summary><p>Buys and sells count trades. Buyers and sellers count wallets reported on each side. A wallet can appear on both sides. Volume / liquidity compares traded volume in the selected window with current pool liquidity.</p></details>
  </section>;
}

export default function HomeRankings({auto,follow,rankingsOnly=false}:{auto:boolean;follow:MouseEventHandler<HTMLAnchorElement>;rankingsOnly?:boolean}) {
  const [revision,refresh]=useState(0),[range,setRange]=useMarketRange();
  const buying=useHomeBoard('buying',auto,revision),movers=useHomeBoard('movers',auto,revision,range);
  const kols=useHomeBoard('kols',auto,revision),launches=useHomeBoard('launches',auto,revision);
  const openings=useHomeBoard('openings',auto,revision,undefined,!rankingsOnly);
  const deep=useHomeBoard('deep',auto,revision,undefined,!rankingsOnly);
  const transfers=useHomeBoard('transfers',auto,revision,undefined,!rankingsOnly);
  const states={buying,movers,kols,launches};
  const leads=marketLeads(movers);
  return <section className={s.home}>
    <header className={s.mast}><div><h1>{rankingsOnly?'Leaderboards':'What moved on Solana'}</h1><p>{rankingsOnly?'Top 20 by category':'Start with a market move. Open the exact pool to see the evidence.'}</p></div>
      <div className={s.mastActions}>{rankingsOnly&&<a href="/mint-investigation?report=abr">Replay the ABR buyer sample</a>}{!rankingsOnly&&<><a href="#latest-findings">Latest findings</a><a href="/?view=daily" onClick={follow}>Daily brief</a></>}
      <button className={s.refresh} onClick={()=>refresh(n=>n+1)}><RefreshCw size={15}/>Refresh</button>
      {buying.fetchedAt ? <span>{updatedAgo(buying.fetchedAt)}</span> : null}</div></header>
    {!rankingsOnly && <section className={s.leads} aria-labelledby="market-leads">
      <div className={s.leadHeading}><div><h2 id="market-leads">Start here</h2><p>Largest gains in the sampled pools with at least $25K in liquidity. A move is not a safety signal.</p></div>
        <MarketWindowSwitch value={range} onChange={setRange}/></div>
      {leads.length ? <ol className={s.leadList}>{leads.map(row=><li key={row.href}>
        <a className={s.leadRow} href={row.href} onClick={follow}>
          <span className={s.leadIdentity}><TokenBadge mint={row.mint??row.address} info={{symbol:row.symbol,name:row.name,iconUrl:row.icon}} size={27} showName/></span>
          <span className={s.leadNumbers}>{typeof row.change==='number'&&Number.isFinite(row.change)&&<strong>{percent.format(row.change)}% <small>· {ranges[range]}</small></strong>}
            {typeof row.volume==='number'&&Number.isFinite(row.volume)&&<span>{money.format(row.volume)} volume</span>}
            {typeof row.liquidity==='number'&&Number.isFinite(row.liquidity)&&<span>{money.format(row.liquidity)} liquidity</span>}</span>
          <span className={s.leadAction}>Open pool <ArrowUpRight size={15} aria-hidden="true"/></span>
        </a></li>)}</ol> : <p className={s.leadStatus} role="status">{movers.phase==='failed'||movers.stale?'Current market data is unavailable.':movers.phase==='loading'?'Checking the current market sample…':'No gainers met the liquidity threshold in this sample.'}</p>}
      {leads.length>0&&movers.data&&<p className={s.leadStatus}>{movers.data.source} · {updatedAgo(movers.data.asOf*1000)}{movers.data.partial?' · Partial coverage':''}</p>}
    </section>}
    {rankingsOnly ? <div className={s.grid}>{boards.map(board=><RankingPanel key={board.id} board={board} state={states[board.id]} range={range} changeRange={setRange} follow={follow}/>)}</div> :
      <details className={s.boardDetails}><summary>All rankings: buyers, market movers, KOL wallets and new launches</summary>
        <div className={s.grid}>{boards.map(board=><RankingPanel key={board.id} board={board} state={states[board.id]} range={range} changeRange={setRange} follow={follow}/>)}</div>
      </details>}
    {!rankingsOnly&&<SignalWire states={{buying,movers,launches,openings,transfers,deep}} range={ranges[range]} follow={follow} refresh={()=>refresh(n=>n+1)}/>}
  </section>;
}
