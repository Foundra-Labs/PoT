import { GET as load, POST as run } from '../api/daily-deep-scan/route';
import { nextDailyReset } from '@/lib/proof/review-labels.mjs';
import { conditionSummary, conditionCards } from '@/lib/proof/daily-conditions.mjs';
import { dailyScreeningSummary } from '@/lib/proof/daily-deep-scan.mjs';
import { isLiveScanNetwork } from '@/lib/proof/live-networks.mjs';
import { tokenOverviewHref, tokenXLinks } from '@/lib/proof/token-overview.mjs';

export const dynamic='force-dynamic';
const path='/daily-deep-scan';
const headers={
  'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com",
  'Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Vary':'Cookie',
};
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const num=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('en-US',{maximumFractionDigits:6}):'Unknown';
const usd=(n:unknown)=>num(n)==='Unknown'?'Unknown':'$'+num(n);
const utc=(ts:unknown)=>typeof ts==='number'&&Number.isFinite(ts)&&ts>0?new Date(ts).toISOString().replace('T',' ').slice(0,16)+' UTC':'Unknown';
const link=(href:string,label:string)=>'<a class="button" href="'+esc(href)+'">'+esc(label)+'</a>';
const metric=(label:string,value:string)=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>';
function page(content:string,status:number){
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Daily Deep Scan | Proof of Touch</title><style>
  *{box-sizing:border-box}html{color-scheme:dark}body{margin:0;background:#111b14;color:#e7f0e5;font:1rem/1.55 system-ui,-apple-system,sans-serif}main{max-width:65rem;margin:auto;padding:clamp(1rem,4vw,2.5rem)}header,section{border:1px solid #3d5542;background:#1a2820;border-radius:14px;padding:clamp(1rem,3vw,1.5rem);margin:1rem 0}h1{font-size:clamp(1.9rem,5vw,2.7rem);margin:.25rem 0}h2{font-size:1.2rem;margin:.25rem 0 .6rem}p{color:#c4d4c6;margin:.5rem 0 .85rem}ul{padding-inline-start:1.25rem}li{margin-block:.35rem}a{color:#c2e5a9}code{overflow-wrap:anywhere}.tag{font-size:.875rem;color:#c2e5a9}.actions{display:flex;gap:.65rem;align-items:center;flex-wrap:wrap}.button,button{display:inline-flex;min-height:44px;align-items:center;border:1px solid #75926f;border-radius:8px;padding:.55rem .8rem;text-decoration:none;color:#c2e5a9;font:inherit;font-weight:650;background:transparent;cursor:pointer}a:focus-visible,button:focus-visible{outline:2px solid #d0ecb5;outline-offset:3px}dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:.6rem}dt{color:#b9cbbb;font-size:.875rem}dd{margin:0;font-weight:650}.finding{border-bottom:1px solid #3d5542;padding:.4rem 0}.finding span{font-weight:700}.finding .concern{color:#ffb7aa}.finding .watch,.finding .unknown{color:#f1d695}.finding .observed{color:#add9b5}.finding p{margin:.2rem 0 .5rem}
  .facts{grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))}.facts div{border:1px solid #3d5542;padding:.75rem;border-radius:8px}.facts dd{font-size:1.4rem}.facts .detail{font-size:.84rem;font-weight:400;color:#c4d4c6}summary{cursor:pointer;padding:.35rem 0}
  </style></head><body><main><nav><a href="/">Workspace hub</a></nav><header><span class="tag">PROOF OF TOUCH · SOLANA</span><h1>Daily Deep Scan</h1><p>A daily Solana market brief covering new pairs, notable launches, holder trends and account creation. A screened token report follows when a candidate qualifies.</p>${content}</main></body></html>`,{status,headers});
}
const alaskaTime=(value:Date)=>new Intl.DateTimeFormat('en-US',{timeZone:'America/Anchorage',month:'short',day:'numeric',
  hour:'numeric',minute:'2-digit',timeZoneName:'short'}).format(value);
const countsLabel:Record<string,string>={anomaly:'Severe market anomaly',concern:'Reported risk concern',security:'Incomplete or stale security coverage',market:'Missing exact-pool market evidence',upstream:'Exact-pool provider unavailable'};
function outcome(data:any){
  const actual=data.lastOutcome??data;
  const counts=actual.counts, summary=dailyScreeningSummary(actual.screening);
  const diagnostics=counts?Object.keys(countsLabel).filter(k=>Number(counts[k])>0).map(k=>'<li>'+esc(countsLabel[k])+': '+num(counts[k])+'</li>').join(''):'';
  return (data.message?'<p role="status">'+esc(data.message)+'</p>':'')+
    (data.lastOutcome?.message?'<p>Last attempt: '+esc(data.lastOutcome.message)+'</p>':'')+
    (summary?'<p>'+esc(summary)+'</p>':Number.isFinite(actual.examined)?'<p>Exact-pool candidates checked: '+num(actual.examined)+'.</p>':'')+
    (diagnostics?'<ul>'+diagnostics+'</ul>':'');
}
function briefing(b:any){
  if(!b||!Number.isFinite(b.checkedAt))return '';
  const movers=(label:string,rows:any[])=>'<section><h2>'+esc(label)+'</h2>'+(Array.isArray(rows)&&rows.length?
    '<ol>'+rows.map(row=>{
      const name=row.symbol||row.name||row.mint, href=tokenOverviewHref(row);
      return '<li><strong>'+esc(name)+'</strong> · '+esc(row.change>0?'+':'')+num(row.change)+'% · '+usd(row.volume)+
        ' volume · '+usd(row.liquidity)+' liquidity'+(href?' · <a href="'+esc(href)+'">Full token breakdown</a>':'')+'</li>';
    }).join('')+'</ol>':'<p>None in this snapshot.</p>')+'</section>';
  const conditions=b.conditions;
  const facts=conditions?'<p>'+esc(conditionSummary(conditions))+'</p><details><summary>Coverage and underlying counts</summary><dl class="facts">'+conditionCards(conditions).map(card=>'<div><dt>'+esc(card.label)+'</dt><dd>'+esc(card.value)+'</dd><dd class="detail">'+esc(card.detail)+'</dd></div>').join('')+'</dl></details>':'';
  const launches=conditions?.launches?.top || [];
  const notable=launches.length?'<h3>Significant new pairs</h3><ul>'+launches.map((row:any)=>{
    const href=tokenOverviewHref(row);
    return '<li><strong>'+(href?'<a href="'+esc(href)+'">'+esc(row.name||row.symbol||row.mint)+'</a>':esc(row.name||row.symbol||row.mint))+'</strong> · '+usd(row.volume)+' volume · '+usd(row.liquidity)+' liquidity · opened '+utc(row.createdAt*1000)+'<details><summary>Check mint and pool</summary>Mint <code>'+esc(row.mint)+'</code><br>Pool <code>'+esc(row.pool)+'</code><br><a href="https://solscan.io/token/'+esc(row.mint)+'">Inspect mint on Solscan</a></details></li>';
  }).join('')+'</ul>':'';
  return '<section><p class="tag">ROLLING 24 HOURS · SOLANA</p><h2>Daily market briefing</h2><p>Snapshot retrieved '+utc(b.checkedAt*1000)+
    (b.partial?' · Partial source coverage.':' · Reported market data.')+
    '</p>'+(b.tracked?'<p><strong>'+num(b.up)+' of '+num(b.tracked)+' qualifying tokens rose</strong> over 24 hours. '+num(b.down)+' fell and '+num(b.flat)+' held steady. The median price change was '+num(b.median)+'%.</p>':'')+
    facts+notable+(conditions?'<p>Pair counts cover observed Solana pools. Holder changes use up to 16 sampled mints ranked by volume. Account creations come from system instructions in the displayed finalized blocks and include program accounts. A wallet’s first appearance in the scanner is a separate observation.</p>':'')+
    '<details><summary>Price breadth and market movers</summary><dl>'+metric('Exact pools sampled',num(b.sampledPools))+metric('Tokens with enough data',num(b.tracked))+
    metric('Up / Down / Flat',num(b.up)+' / '+num(b.down)+' / '+num(b.flat))+
    metric('Median 24h move',b.median===null?'Unknown':num(b.median)+'%')+'</dl>'+
    '<p>One pool per mint, using the deepest sampled pool with 24h history, at least $10K of liquidity and $15K of 24h volume. This sample does not represent all Solana pools. Market movers have not cleared the daily risk checks.</p>'+
    (b.sources?.length?'<details><summary>Market sources</summary><ul>'+b.sources.map((v:any)=>'<li>'+esc(v.label)+' · '+esc(v.status==='ok'?'Returned':'Unavailable')+'</li>').join('')+'</ul></details>':'')+
    movers('Top gainers',b.gainers)+movers('Top decliners',b.losers)+movers('Most active by volume',b.active)+'</details></section>';
}
function report(r:any){
  if(!r?.target||!r?.brief?.market)return '';
  const m=r.brief.market, t=r.target;
  const checks=Array.isArray(r.brief.checks)?r.brief.checks.map((c:any)=>{
    const level=['observed','watch','concern','unknown'].includes(c.level)?c.level:'unknown';
    return '<li class="finding"><span class="'+level+'">'+esc(level)+'</span> · <strong>'+esc(c.title)+'</strong><p>'+esc(c.detail)+'</p></li>';
  }).join(''):'';
  const sources=Array.isArray(r.brief.sources)?r.brief.sources.map((s:any)=>'<li>'+esc(s.label)+' · '+esc(s.status)+' · '+utc(s.checkedAt*1000)+' · '+esc(s.detail)+'</li>').join(''):'';
  const holders=r.holders?.checked>0?'<p>'+num(r.holders.checked)+' of '+num(r.holders.attempted)+' labelled wallets checked. This is not a complete holder census.</p>'+
    (r.holders.holders?.length?'<ul>'+r.holders.holders.map((h:any)=>'<li>'+esc(h.name)+' · '+esc(h.amount)+' tokens</li>').join('')+'</ul>':'<p>No positive finalized balance was observed in the wallets checked.</p>'):'<p>No holder evidence was verified in this snapshot.</p>';
  const launch=r.launch?.mint===t.mint&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(r.launch.signature)?
    link('https://explorer.solana.com/tx/'+r.launch.signature,'Open indexed launch transaction'):'<p>No locally indexed launch receipt returned.</p>';
  const archive=!isLiveScanNetwork(t.network), overview=archive?null:tokenOverviewHref(t);
  const social=archive?null:tokenXLinks(t.mint,m.symbol);
  return `<section><h3>Screened research pick</h3><p class="tag">${esc(r.day)} UTC · Ranked #${num(r.rank)} of ${num(r.qualified)} eligible market candidates</p><h2>${esc(m.name||m.symbol||t.mint)}</h2>
    ${archive?'<p>Archived result from a retired network. New scans cover Solana only.</p>':''}
    <p>Highest-ranked candidate that cleared checks at ${utc(r.generatedAt)}.</p>
    ${dailyScreeningSummary(r.screening)?'<p>'+esc(dailyScreeningSummary(r.screening))+'</p>':''}
    <dl>${metric('Activity score',num(r.score)+'/100')}${metric('24h price change',num(r.rankSnapshot?.change)+'%')}${metric('24h volume',usd(r.rankSnapshot?.volume))}${metric('Exact-pool liquidity',usd(m.liquidity))}${metric('Price',usd(m.priceUsd))}${metric('Market cap',usd(m.marketCap))}</dl>
    <p>Mint: <code>${esc(t.mint)}</code><br>Pool: <code>${esc(t.pool)}</code><br>Saved: ${utc(r.generatedAt)}.</p>
    ${overview?link(overview,'Open full token overview'):''}</section>
    ${social?'<section><h2>X posts and narrative</h2><p>Start with the exact contract. Cashtags may refer to other tokens. Social posts do not affect the daily pick.</p><div class="actions">'+link(social.mint,'Search contract on X')+(social.cashtag?link(social.cashtag,'Search '+social.label+' on X'):'')+'</div></section>':''}
    <section><h2>Risk and launch evidence</h2><ul>${checks}</ul>${launch}<p>Bundle membership was not automatically checked. Unknown results are not clean checks.</p></section>
    <section><h2>Sampled KOL holders</h2>${holders}</section><section><h2>Sources and limits</h2><ul>${sources}</ul><p>This is a bounded market and evidence snapshot, not a safety clearance. No scan credits used.</p></section>`;
}
async function serve(request:Request){
  try{
    const result=await (request.method==='POST'?run(request):load(request));
    const data=await result.json() as any;
    if(!result.ok&&!data.status){
      const next=result.status===401?link('/?view=account&next=%3Fview%3Ddaily','Sign in with wallet'):
        result.status===402?link('/?view=credits','Review scanner access'):link(path,'Reload daily report');
      return page('<p role="alert">'+esc(data.error||'Unable to open the daily scan.')+'</p>'+next+'</header>',result.status);
    }
    const ready=data.status==='ready'&&data.report, running=data.status==='running';
    const retry=typeof data.retryAt==='number'&&data.retryAt>Date.now();
    const actions='<div class="actions">'+((!ready||!data.marketBrief?.conditions)&&!running?'<form method="post" action="'+path+'"><button type="submit">'+(retry?'Check again':ready?'Build market briefing':'Run today’s deep scan')+'</button></form>':'')+
      link(path,running?'Check report progress':'Reload saved report')+'</div>';
    const reset=nextDailyReset(data.day);
    return page(`<p class="tag">${esc(data.day)} UTC · Next reset at midnight UTC${reset?', '+esc(alaskaTime(reset))+' Alaska time':''}.</p>${running?'<p role="status">Today’s scan is already running. Check again shortly.</p>':''}${outcome(data)}${retry?'<p>Retry after '+utc(data.retryAt)+'.</p>':''}${actions}<p>For the verified dev wallet and active Pro passes. No scan credits are needed.</p></header>${briefing(data.marketBrief??data.lastOutcome?.marketBrief)}${ready?report(data.report):''}`,result.status);
  }catch{return page('<p role="alert">The daily report could not open. No scan credits were used.</p>'+link(path,'Reload daily report')+'</header>',503);}
}
export const GET=serve;
export const POST=serve;
