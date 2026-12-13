import test from 'node:test';
import assert from 'node:assert/strict';
import { encode58 } from '../lib/proof/core.mjs';
import { registerHooks } from 'node:module';
import { dailyBriefScreen, dailyStateKey, selectDailyLeader, utcScanDay } from '../lib/proof/daily-deep-scan.mjs';

const row=(n,change=90,now=Date.now()/1000)=>({network:'solana',mint:encode58(new Uint8Array(32).fill(n)),
  pool:encode58(new Uint8Array(32).fill(100+n)),checkedAt:now,createdAt:now-90_000,priceUsd:2,liquidity:80_000,
  change:{h24:change},volume:{h24:60_000},txns:{h24:{buys:30,sells:20}}});
const feed=(tokens,now)=>({network:'solana',checkedAt:now,partial:false,sources:[{status:'ok'}],tokens});
test('Daily Deep Scan ranks only eligible 24-hour pools across a five-candidate sample',()=>{
  const now=Date.now()/1000;
  const tokens=[1,2,3,4,5].map(n=>row(n,10*n,now));
  assert.equal(selectDailyLeader([feed(tokens.slice(0,4),now)],now).pick,null);
  const mixed=[...tokens,row(6,800,now-180),{...row(7,900,now),network:'bsc'},row(8,-2,now)];
  const result=selectDailyLeader([feed(mixed,now)],now);
  assert.equal(result.pick.mint,tokens[4].mint);
  assert.equal(result.qualified,5);
  assert.deepEqual(result.coverage.map(x=>x.status),['available','unavailable','unavailable']);
  assert.equal(selectDailyLeader([{...feed(tokens,now),sources:[{status:'failed'}]}],now).pick,null);
  assert.equal(utcScanDay(Date.parse('2026-11-28T23:59:59.999Z')),'2026-11-28');
  assert.equal(utcScanDay(Date.parse('2026-11-29T00:00:00.000Z')),'2026-11-29');
});

const fixture='data:text/javascript,'+encodeURIComponent(`
  import { ProviderRateLimitError } from '${new URL("../lib/proof/gecko-transport.mjs",import.meta.url).href}';
  export const state={access:{signedIn:false,tools:false},store:new Map(),held:false,feeds:[],scannerCalls:0,supplementCalls:0,supplement:null,briefCalls:0,fail:false,failedMints:{},wait:null,providerWait:0};
  export async function workspaceEntitlement(){return state.access;}
  export function sameOrigin(r){if(r.headers.get('origin')!==new URL(r.url).origin)throw Error();}
  export function getStore(){return {
    first:async()=>null,
    getState:k=>state.store.get(k),
    putState:(k,v)=>state.store.set(k,v),
    acquire:async()=>{if(state.held)return false;state.held=true;return true;},
    release:async()=>{state.held=false;},
    run:async(_sql,k,v)=>{if(state.store.has(k))return {meta:{changes:0}};state.store.set(k,JSON.parse(v));return {meta:{changes:1}};},
  };}
  export async function tokenScanner(chain){state.scannerCalls++;if(state.wait)await state.wait;if(state.providerWait)throw new ProviderRateLimitError(state.providerWait);return state.feeds.find(f=>f.network===chain)??{network:chain};}
  export async function dailyMarketSupplement(){state.supplementCalls++;return state.supplement??{network:"solana"};}
  export function tokenBriefTarget(network,mint,pool){return {network,mint,pool};}
  export async function loadTokenBrief(target){state.briefCalls++;
    const mode=state.failedMints[target.mint], checkedAt=Date.now()/1000;
    return {target,market:{...target,pool:state.fail?'wrong-pool':target.pool,checkedAt,priceUsd:1,liquidity:25_000},
      checks:[{id:'security-0',level:mode==='concern'?'concern':mode==='unknown'?'unknown':'observed'}],
      sources:[{id:'market',status:'ok'},{id:'security',status:mode==='unknown'?'partial':'ok',checkedAt}]};
  }
  export async function tokenKolHolders(){return null;}
  export async function dailyNewPools(){return null;}
  export async function dailyAccounts(){return null;}
  export async function dailyHolders(mints){return {attempted:mints.length,covered:0};}
`);
const hook=registerHooks({resolve(specifier,context,next){
  if(specifier==='@/lib/proof/daily-conditions.mjs')return {url:new URL('../lib/proof/daily-conditions.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier==='@/lib/proof/review-labels.mjs')return {url:new URL('../lib/proof/review-labels.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier==='@/lib/proof/gecko-transport.mjs')return {url:new URL('../lib/proof/gecko-transport.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier==='@/lib/proof/live-networks.mjs')return {url:new URL('../lib/proof/live-networks.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier==='@/lib/proof/daily-deep-scan.mjs')return {url:new URL('../lib/proof/daily-deep-scan.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier==='@/lib/proof/ranked-anomaly.mjs')return {url:new URL('../lib/proof/ranked-anomaly.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier==='@/lib/proof/token-overview.mjs')return {url:new URL('../lib/proof/token-overview.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier==='../api/daily-deep-scan/route')return {url:new URL('../app/api/daily-deep-scan/route.ts',import.meta.url).href,shortCircuit:true};
  if(specifier.startsWith('@/lib/proof/'))return {url:fixture,shortCircuit:true};
  return next(specifier,context);
}});
const { GET,POST }=await import('../app/api/daily-deep-scan/route.ts');
const htmlRoute=await import('../app/daily-deep-scan/route.ts');
const {state}=await import(fixture);
hook.deregister();
const request=(method='GET',origin='https://proof.example')=>new Request('https://proof.example/api/daily-deep-scan',{method,headers:{origin}});
const authorized=basis=>{state.access={signedIn:true,tools:true,basis};};
const prepare=()=>{state.store.clear();state.held=false;state.scannerCalls=0;state.supplementCalls=0;state.supplement=null;state.briefCalls=0;state.fail=false;state.failedMints={};state.providerWait=0;
  const now=Date.now()/1000; state.feeds=[feed([1,2,3,4,5].map(n=>row(n,5*n,now)),now)];};

test('resolver rejects signed-out, credit-only, and cross-origin callers without provider work',async()=>{
  prepare();state.access={signedIn:false,tools:false,basis:'preview'};
  assert.equal((await GET(request())).status,401);
  state.access={signedIn:true,tools:false,basis:'credits'};
  assert.equal((await POST(request('POST'))).status,402);
  authorized('admin');
  assert.equal((await POST(request('POST','https://foreign.example'))).status,403);
  assert.equal((await (await GET(request())).json()).status,'not-run');
  assert.equal(state.scannerCalls,0);
});

test('one in-flight scan is shared and the completed snapshot is reused across eligible wallets',async()=>{
  prepare();authorized('admin');
  let finish;state.wait=new Promise(resolve=>{finish=resolve;});
  const pending=POST(request('POST'));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal((await POST(request('POST'))).status,202);
  finish();state.wait=null;
  const completed=await (await pending).json();
  assert.equal(completed.status,'ready');assert.equal(completed.report.creditsUsed,0);
  assert.equal(completed.report.target.mint,state.feeds[0].tokens[4].mint);
  authorized('holder');
  assert.equal((await GET(request())).status,402);
  authorized('pass');
  const replay=await (await POST(request('POST'))).json();
  assert.equal(replay.replayed,true);
  assert.deepEqual(replay.report,completed.report);
  assert.equal(state.scannerCalls,1);assert.equal(state.briefCalls,3);
});

test('a mismatched pool does not publish a fallback or burn the day',async()=>{
  prepare();authorized('admin');state.fail=true;
  const response=await (await POST(request('POST'))).json();
  assert.equal(response.status,'no-pick'); assert.match(response.message,/missing exact-pool or security evidence/i);
  assert.deepEqual((await (await GET(request())).json()).counts,{anomaly:0,concern:0,security:0,market:5,upstream:0});
  const replay=await (await POST(request('POST'))).json();
  assert.equal(replay.status,'retry');assert.deepEqual(replay.lastOutcome,response);
  assert.equal(state.scannerCalls,1);
});


test('daily promotion skips a severe anomaly, a reported concern, and partial security, then stops at the first screened candidate',async()=>{
  prepare();authorized('admin');
  const tokens=state.feeds[0].tokens;
  tokens[4].volume.h1=2_400_000;
  tokens[4].txns.h1={buys:300,sells:300};
  state.failedMints[tokens[3].mint]='concern';
  state.failedMints[tokens[2].mint]='unknown';
  const result=await (await POST(request('POST'))).json();
  assert.equal(result.status,'ready');assert.equal(result.report.target.mint,tokens[1].mint);
  assert.equal(result.report.rank,4);
  assert.equal(state.briefCalls,3);
});
test('incomplete security never becomes the daily pick',async()=>{
  prepare();authorized('admin');
  for(const token of state.feeds[0].tokens)state.failedMints[token.mint]='unknown';
  const result=await (await POST(request('POST'))).json();
  assert.equal(result.status,'no-pick');
  assert.equal(state.briefCalls,5);
  assert.equal((await (await GET(request())).json()).report,null);
});


test('old or missing exact-mint security coverage is not a daily pass',()=>{
  const now=Date.now()/1000, market=row(1,90,now), target={network:market.network,mint:market.mint,pool:market.pool};
  const freshSecurity={id:'security',status:'ok',checkedAt:now};
  const brief={target,market,checks:[{id:'security-0',level:'observed'}],sources:[{id:'market',status:'ok'},freshSecurity]};
  assert.equal(dailyBriefScreen(brief,target,now),'pass');
  assert.equal(dailyBriefScreen({...brief,sources:[brief.sources[0],{...freshSecurity,checkedAt:now-121}]},target,now),'security');
  assert.equal(dailyBriefScreen({...brief,checks:[]},target,now),'security');
});

test('rollover saves a separate next-day report; simultaneous reopens do not rescan',async t=>{
  const original=Date.now;
  t.after(()=>{Date.now=original;});
  Date.now=()=>Date.parse('2026-11-28T23:59:59.999Z');
  prepare();authorized('admin');
  const prior=await (await POST(request('POST'))).json();
  assert.equal(prior.report.day,'2026-11-28');
  Date.now=()=>Date.parse('2026-11-29T00:00:00.000Z');
  const current=await (await GET(request())).json();
  assert.equal(current.day,'2026-11-29');assert.equal(current.report,null);
  const next=await (await POST(request('POST'))).json();
  assert.equal(next.report.day,'2026-11-29');
  const results=await Promise.all([GET(request()),GET(request()),POST(request('POST'))]);
  for(const res of results)assert.deepEqual((await res.json()).report,next.report);
  assert.equal(state.scannerCalls,2);
  assert.deepEqual(state.store.get(dailyStateKey('2026-11-28')),prior.report);
});

test('a run still in flight at midnight cannot overwrite either UTC day',async t=>{
  const original=Date.now;
  t.after(()=>{Date.now=original;state.wait=null;});
  Date.now=()=>Date.parse('2026-11-28T23:59:59.999Z');
  prepare();authorized('admin');
  let finish;state.wait=new Promise(resolve=>{finish=resolve;});
  const pending=POST(request('POST'));
  await new Promise(resolve=>setTimeout(resolve,0));
  Date.now=()=>Date.parse('2026-11-29T00:00:00.000Z');
  finish();state.wait=null;
  const aborted=await (await pending).json();
  assert.equal(aborted.status,'retry');
  assert.equal(aborted.day,'2026-11-29');
  assert.equal(state.store.has(dailyStateKey('2026-11-28')),false);
  assert.equal(state.store.has(dailyStateKey('2026-11-29')),false);
  assert.equal((await (await POST(request('POST'))).json()).report.day,'2026-11-29');
});


test('unavailable feed differs from a live sample with too few leaders',async()=>{
  prepare();authorized('admin');state.feeds=[];
  const unavailable=await (await POST(request('POST'))).json();
  assert.equal(unavailable.status,'source-unavailable');assert.equal(unavailable.reason,'market-feed');
  assert.equal((await (await GET(request())).json()).reason,'market-feed');assert.equal(state.briefCalls,0);
  prepare();state.feeds[0].tokens=state.feeds[0].tokens.slice(0,3);
  const short=await (await POST(request('POST'))).json();
  assert.equal(short.status,'no-pick');assert.equal(short.reason,'insufficient-sample');
  assert.equal(short.qualified,3);assert.equal(state.briefCalls,0);
});

test('native daily page does not load site scripts and still enforces wallet and same-origin checks',async()=>{
  prepare();state.access={signedIn:false,tools:false};
  const guest=await htmlRoute.GET(request());
  assert.equal(guest.status,401); assert.match(await guest.text(),/Sign in with wallet/);
  authorized('admin');
  const foreign=await htmlRoute.POST(request('POST','https://foreign.example'));
  assert.equal(foreign.status,403);
  const start=await htmlRoute.GET(request());const html=await start.text();
  assert.match(html,/<form method="post" action="\/daily-deep-scan">/);
  assert.doesNotMatch(html,/<script|_next\/static/);
  assert.match(start.headers.get('content-security-policy'),/form-action 'self'/);
  assert.equal(state.scannerCalls,0);
  const completed=await htmlRoute.POST(request('POST'));
  assert.equal(completed.status,200);
  assert.match(await completed.text(),/Open full token overview/);
});


test('provider cooldown is visible and honored beyond the default 90 seconds',async t=>{
  const original=Date.now,start=Date.parse('2026-11-28T04:05:00Z');
  t.after(()=>{Date.now=original;});
  Date.now=()=>start;
  prepare();authorized('admin');state.providerWait=120;
  const first=await (await POST(request('POST'))).json();
  assert.equal(first.status,'source-unavailable');assert.equal(first.reason,'market-rate-limited');
  assert.equal(first.retryAt,start+120_000);assert.match(first.message,/provider asked us to wait/);
  Date.now=()=>start+91_000;
  const cooldown=await (await POST(request('POST'))).json();
  assert.equal(cooldown.status,'retry');assert.equal(cooldown.retryAt,start+120_000);
  assert.equal(cooldown.lastOutcome.reason,'market-rate-limited');assert.equal(state.scannerCalls,1);
  assert.equal((await (await GET(request())).json()).reason,'market-rate-limited');
});

test('undersized Daily sample checks bounded extra discovery without counting a mint twice', async()=>{
  prepare();authorized('admin');
  const now=Date.now()/1000;
  const four=[1,2,3,4].map(n=>row(n,15*n,now));
  state.feeds=[feed(four,now)];
  state.supplement=feed([four[3],{...four[0],pool:row(9,80,now).pool},row(5,95,now)],now);
  const result=await (await POST(request('POST'))).json();
  assert.equal(state.supplementCalls,1);
  assert.equal(result.status,'ready');
  assert.equal(result.report.qualified,5);
  assert.equal(result.report.creditsUsed,0);
  assert.equal(result.report.target.mint,row(5,95,now).mint);
});

test('finds a pass at rank 8 after two fully rejected batches and saves actual coverage',async()=>{
  prepare();authorized('admin');
  const now=Date.now()/1000, tokens=Array.from({length:14},(_,i)=>row(i+1,100-i*4,now));
  state.feeds=[feed(tokens,now)];
  const ranked=selectDailyLeader(state.feeds,now,undefined,['solana']).leaders;
  for(const token of ranked.slice(0,7))state.failedMints[token.mint]='unknown';
  const reply=await (await POST(request('POST'))).json();
  assert.equal(reply.status,'ready');
  assert.equal(reply.report.rank,8);
  assert.equal(reply.report.target.mint,ranked[7].mint);
  assert.equal(reply.report.creditsUsed,0);
  assert.equal(state.briefCalls,9);
  assert.equal(state.supplementCalls,0);
  assert.deepEqual(reply.report.screening,{ranked:14,examined:9,lastRank:9,unexamined:5,limit:12,
    counts:{anomaly:0,concern:0,security:7,market:0,upstream:0}});
  const html=await (await htmlRoute.GET(new Request('https://proof.example/daily-deep-scan'))).text();
  assert.match(html,/9 of 14 ranked in the sample .*Reached rank #9.*not every Solana pool/);
});

test('no-pick discloses the screening cap and never implies every pool was checked',async()=>{
  prepare();authorized('admin');
  const now=Date.now()/1000, tokens=Array.from({length:15},(_,i)=>row(i+1,100-i*4,now));
  state.feeds=[feed(tokens,now)];
  for(const token of tokens)state.failedMints[token.mint]='concern';
  const reply=await (await POST(request('POST'))).json();
  assert.equal(reply.status,'no-pick');
  assert.equal(state.briefCalls,12);
  assert.equal(reply.screening.unexamined,3);
  assert.match(reply.message,/None of the candidates checked.*No credits were used/);
  assert.match(await (await htmlRoute.GET(new Request('https://proof.example/daily-deep-scan'))).text(),/12 of 15 ranked in the sample.*3 were not investigated/);
});

test('no-pick still saves and reopens daily breadth and exact-pool movers, including decliners', async()=>{
  prepare();authorized('admin');
  const now=Date.now()/1000;
  const up={...row(1,50,now),symbol:'UPTOKEN'};
  const down={...row(2,-33,now),symbol:'DOWNTOKEN',volume:{h24:80000}};
  const flat={...row(3,0,now),symbol:'FLATTOKEN'};
  const thin={...row(4,900,now),liquidity:100,symbol:'THIN'};
  const stale={...row(5,-90,now-400),symbol:'STALE'};
  const alt={...up,pool:row(9,80,now).pool,liquidity:20000,change:{h24:82}};
  state.feeds=[feed([up,down,flat,thin,stale,alt],now)];
  const result=await (await POST(request('POST'))).json();
  assert.equal(result.status,'no-pick');
  assert.equal(result.report,null);
  assert.equal(result.marketBrief.sampledPools,5);
  assert.equal(result.marketBrief.tracked,3);
  assert.deepEqual([result.marketBrief.up,result.marketBrief.down,result.marketBrief.flat,result.marketBrief.median],[1,1,1,0]);
  assert.equal(result.marketBrief.gainers[0].pool,up.pool);
  assert.equal(result.marketBrief.losers[0].pool,down.pool);
  assert.equal(result.marketBrief.active[0].mint,down.mint);
  const saved=await (await GET(request())).json();
  assert.deepEqual(saved.marketBrief,result.marketBrief);
  assert.deepEqual((await (await POST(request('POST'))).json()).marketBrief,result.marketBrief);
  const html=await (await htmlRoute.GET(new Request('https://proof.example/daily-deep-scan'))).text();
  assert.match(html,/Daily market briefing.*Top gainers.*UPTOKEN.*Top decliners.*DOWNTOKEN.*Most active/s);
  assert.ok(html.includes('pool='+down.pool));
  assert.doesNotMatch(html,/THIN|STALE/);
});
