import { liveScanNetworks } from '@/lib/proof/live-networks.mjs';
import { sameOrigin } from '@/lib/proof/access';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { getStore } from '@/lib/proof/runtime';
import { dailyMarketSupplement, dailyNewPools, tokenScanner } from '@/lib/proof/token-scanner';
import { dailyAccounts, dailyHolders } from '@/lib/proof/daily-condition-sources';
import { ProviderRateLimitError } from '@/lib/proof/gecko-transport.mjs';
import { loadTokenBrief, tokenBriefTarget } from '@/lib/proof/token-brief';
import { tokenKolHolders } from '@/lib/proof/token-overview-live';
import { dailyStateKey, saveDailySnapshot, selectDailyLeader, dailyBriefScreen, dailyEvidenceLimit, dailyEvidenceBatch, dailyMarketBrief, dailyMarketKey, utcScanDay } from '@/lib/proof/daily-deep-scan.mjs';
import { rankedAnomaly } from '@/lib/proof/ranked-anomaly.mjs';

export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const send=(data:unknown,status=200)=>Response.json(data,{status,headers});
const deadline=30_000;
const attemptKey=(day:string)=>'daily-deep-scan:attempt:v2:'+day;
const cooldownMs=90_000;
const noCredits='No credits were used.';

async function authorized(request:Request){
  const access=await workspaceEntitlement(request);
  if(!access.signedIn)return send({error:'Sign in with your Solana wallet to use Daily Deep Scan.'},401);
  if(!access.tools||!['admin','pass'].includes(access.basis))return send({error:'Daily Deep Scan requires an active Pro pass or dev wallet access.'},402);
  return null;
}

function waitUntil<T>(work:Promise<T>, milliseconds:number):Promise<T|null>{
  let timer:ReturnType<typeof setTimeout>;
  const timeout = new Promise<null>(resolve => {timer=setTimeout(() => resolve(null),milliseconds);});
  return Promise.race([work.catch(() => null),timeout]).finally(() => clearTimeout(timer));
}

export async function GET(request:Request){
  try{
    const denied=await authorized(request); if(denied)return denied;
    const day=utcScanDay(),store=getStore(),report=await store.getState(dailyStateKey(day));
    const savedBrief=await store.getState(dailyMarketKey(day));
    const marketBrief=savedBrief?.day===day?savedBrief.brief:null;
    if(report?.day===day)return send({day,status:'ready',report,marketBrief});
    const attempt=await store.getState(attemptKey(day));
    if(attempt?.result?.day===day)return send({...attempt.result,marketBrief});
    return send({day,status:attempt?.startedAt>Date.now()-deadline?'running':'not-run',report:null,marketBrief});
  }catch{return send({error:'Daily Deep Scan could not load. No credits were used.'},503);}
}

export async function POST(request:Request){
  try{sameOrigin(request);}catch{return send({error:'Run Daily Deep Scan from this workspace.'},403);}
  try{
    const denied=await authorized(request); if(denied)return denied;
    const day=utcScanDay(), key=dailyStateKey(day), retryKey=attemptKey(day), store=getStore();
    const replay=await store.getState(key), briefKey=dailyMarketKey(day);
    const priorBrief=await store.getState(briefKey);
    let marketBrief=priorBrief?.day===day?priorBrief.brief:null;
    if(replay?.day===day&&marketBrief?.conditions)return send({day,status:'ready',report:replay,marketBrief,replayed:true});
    const owner=crypto.randomUUID();
    if(!await store.acquire(key,owner,45))return send({day,status:'running',report:null},202);
    let startedAt=0;
    const unavailable=async(status:string,reason:string,message:string,diagnostic:Record<string,unknown>={})=>{
      const requestedRetryAt=Number(diagnostic.sourceRetryAt);
      const retryAt=Math.max(startedAt+cooldownMs,Number.isSafeInteger(requestedRetryAt)?requestedRetryAt:0);
      const result={day,status,reason,report:null,retryAt,marketBrief,message:message+' '+noCredits,...diagnostic};
      if(startedAt)try{await store.putState(retryKey,{startedAt,retryAt,result});}catch{}
      return send(result);
    };
    try{
      const written=await store.getState(key);
      if(written?.day===day&&marketBrief?.conditions)return send({day,status:'ready',report:written,marketBrief,replayed:true});
      const prior=await store.getState(retryKey), last=Number(prior?.startedAt), requestedRetryAt=Number(prior?.retryAt);
      const retryAt=Math.max(Number.isSafeInteger(last)?last+cooldownMs:0,Number.isSafeInteger(requestedRetryAt)?requestedRetryAt:0);
      if(retryAt>Date.now())
        return send({day,status:'retry',report:null,retryAt,marketBrief,
          ...(prior?.result ? {lastOutcome:prior.result} : {}),
          message:'Waiting before another source check. '+noCredits});
      // No matter how many wallets ask, cap provider work at one failed attempt per 90s.
      startedAt=Date.now();
      await store.putState(retryKey,{startedAt});
      const limit=AbortSignal.timeout(deadline);
      const accounts=dailyAccounts(AbortSignal.any([limit,AbortSignal.timeout(6_500)])).catch(()=>null);
      const newPools=dailyNewPools(AbortSignal.any([limit,AbortSignal.timeout(4_500)])).catch(()=>null);
      const reads=await Promise.allSettled(liveScanNetworks.map(chain=>tokenScanner(chain,AbortSignal.any([limit,AbortSignal.timeout(16_000)]))));
      const feeds=reads.flatMap((entry,i)=>entry.status==='fulfilled'&&entry.value.network===liveScanNetworks[i]?[entry.value]:[]);
      let now=Date.now()/1000;
      let selection=selectDailyLeader(feeds,now,tokenBriefTarget,[...liveScanNetworks]);
      // Only expand a usable but undersized sample. Avoid extra provider work during an outage
      // and reserve time for exact-pool/security verification inside the same attempt.
      let additionalWait=0;
      if (selection.qualified<dailyEvidenceLimit && selection.coverage.some(row=>row.status!=='unavailable') &&
          Date.now()-startedAt<12_000) {
        const added=await dailyMarketSupplement(AbortSignal.any([limit,AbortSignal.timeout(4_500)])).catch(error=>{
          if(error instanceof ProviderRateLimitError) additionalWait=error.retryAfterSeconds;
          return null;
        });
        if(added){feeds.push(added);now=Date.now()/1000;selection=selectDailyLeader(feeds,now,tokenBriefTarget,[...liveScanNetworks]);}
      }
      if(day!==utcScanDay())return send({day:utcScanDay(),status:'retry',report:null,message:'A new UTC day just started. Run today’s scan again.'});
      const listing=await newPools;
      const observed=dailyMarketBrief(listing?[...feeds,listing]:feeds,Date.now()/1000,tokenBriefTarget);
      if(observed) {
        const {holderTargets,launches,...breadth}=observed;
        const [holders,accountSample]=await Promise.all([
          dailyHolders(holderTargets,AbortSignal.any([limit,AbortSignal.timeout(3_000)])),accounts
        ]);
        if(day!==utcScanDay())return send({day:utcScanDay(),status:'retry',report:null,message:'A new UTC day just started. Run today’s scan again.'});
        if(!marketBrief?.conditions || observed.checkedAt>=marketBrief.checkedAt && (observed.tracked>0 || marketBrief.tracked===0)) {
          marketBrief={...breadth,conditions:{launches,holders,accounts:accountSample}};
          try{await store.putState(briefKey,{day,brief:marketBrief});}catch{/* Show the available snapshot even when storage is unavailable. */}
        }
      }
      if(written?.day===day)return send({day,status:'ready',report:written,marketBrief,replayed:true});
      const {leaders,qualified,coverage}=selection;
      if(!leaders.length){
        if(coverage.every(feed=>feed.status==='unavailable')){
          const providerWait=reads.reduce((max,entry)=>entry.status==='rejected'&&entry.reason instanceof ProviderRateLimitError&&
            Number.isSafeInteger(entry.reason.retryAfterSeconds)&&entry.reason.retryAfterSeconds>0?Math.max(max,entry.reason.retryAfterSeconds):max,0);
          const sourceRetryAt=Date.now()+providerWait*1000;
          if(providerWait&&Number.isSafeInteger(sourceRetryAt))
            return unavailable('source-unavailable','market-rate-limited','Solana’s market-data provider asked us to wait. A leader could not be ranked.',{coverage,qualified,sourceRetryAt});
          return unavailable('source-unavailable','market-feed','Solana’s market feed did not provide a current sample. A leader could not be ranked.',{coverage,qualified});
        }
        return unavailable('no-pick','insufficient-sample',
          `Only ${qualified} fresh Solana 24-hour candidates qualified; at least five are required to rank a daily leader.`,{coverage,qualified,...(additionalWait>0?{sourceRetryAt:Date.now()+additionalWait*1000}:{})});
      }
      const eligible=leaders.map((row,index)=>({row,rank:index+1})).filter(({row})=>
        !(['h24','h1','m5'] as const).some(window=>rankedAnomaly(row,window,now)?.level==='avoid'));
      // Search in score order with bounded concurrency. A faster lower-ranked response
      // cannot outrank a higher-ranked pass in its batch; stop once a pass is found.
      const remaining=()=>deadline-(Date.now()-startedAt)-1_000;
      const queue=eligible.slice(0,dailyEvidenceLimit);
      const counts={anomaly:leaders.length-eligible.length,concern:0,security:0,market:0,upstream:0};
      let examined=0, lastRank=0;
      const inspect=async ({row,rank}:typeof queue[number],signal:AbortSignal)=>{
        const target=tokenBriefTarget(row.network,row.mint,row.pool);
        const brief=await loadTokenBrief(target,signal).catch(()=>null);
        return {row,rank,target,brief,screen:brief===null?'upstream':dailyBriefScreen(brief,target,Date.now()/1000)};
      };
      let winner:Awaited<ReturnType<typeof inspect>>|undefined;
      for(let offset=0;offset<queue.length&&!winner;offset+=dailyEvidenceBatch){
        const budget=Math.min(6_500,remaining());
        if(budget<750||limit.aborted)break;
        const signal=AbortSignal.any([limit,AbortSignal.timeout(budget)]);
        const batch=queue.slice(offset,offset+dailyEvidenceBatch);
        const checked=await Promise.all(batch.map(candidate=>waitUntil(inspect(candidate,signal),budget)));
        examined+=batch.length;
        lastRank=batch.at(-1)!.rank;
        for(const result of checked){
          const screen=result?.screen??'upstream';
          if(screen==='pass'){if(!winner&&result?.brief)winner=result;}
          else if(screen==='market'||screen==='concern'||screen==='security'||screen==='upstream')counts[screen]++;
        }
      }
      const screening={ranked:leaders.length,examined,lastRank,unexamined:eligible.length-examined,limit:dailyEvidenceLimit,counts};
      if(!winner?.brief){
        const sourceWait=counts.upstream>0&&counts.upstream===examined||examined===0&&eligible.length>0;
        return unavailable(sourceWait?'source-unavailable':'no-pick',sourceWait?'exact-sources':'screening',
          sourceWait?'The exact-pool evidence checks did not finish. No candidate could be verified.':'None of the candidates checked met the daily evidence requirements. The scanner did not replace missing exact-pool or security evidence with a market score.',
          {coverage,qualified,examined,counts,screening,...(additionalWait>0?{sourceRetryAt:Date.now()+additionalWait*1000}:{})});
      }
      const {row:pick,rank,target,brief}=winner;
      const extraBudget=Math.min(4_000,remaining());
      const [holders,launch]=target.network==='solana'&&extraBudget>100?await Promise.all([
        waitUntil(tokenKolHolders(target.network,target.mint),extraBudget),
        waitUntil(store.first('SELECT mint,signature,creator,payer,launched_at AS launchedAt FROM launches WHERE mint=?',target.mint),Math.min(2_000,extraBudget)),
      ]):[null,null];
      if(day!==utcScanDay())return send({day:utcScanDay(),status:'retry',report:null,message:'A new UTC day just started. Run today’s scan again.'});
      const report={version:2,day,target,qualified,coverage,screening,score:pick.score,factors:pick.factors,rank,
        sampledAt:pick.checkedAt,rankSnapshot:{change:pick.change.h24,volume:pick.volume.h24,liquidity:pick.liquidity,
          buys:pick.txns.h24.buys,sells:pick.txns.h24.sells},generatedAt:Date.now(),brief,holders,
        launch:launch?.mint===target.mint?launch:null,creditsUsed:0};
      const saved=await saveDailySnapshot(store,key,report,owner);
      if(saved?.day!==day)return send({day,status:'retry',report:null,message:'The daily report is not ready. Try again shortly.'},503);
      return send({day,status:'ready',report:saved,marketBrief});
    }catch{
      if(startedAt)return unavailable('source-unavailable','temporary-error','The scan could not finish because a dependency did not respond.');
      throw Error('Daily scan storage unavailable.');
    }finally{await store.release(key,owner).catch(()=>{});}
  }catch{return send({error:'Daily Deep Scan could not run. No credits were used.'},503);}
}
