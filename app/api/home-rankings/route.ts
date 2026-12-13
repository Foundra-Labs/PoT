import {receipts} from '@/lib/proof/published-receipts';
import {readExitFeed} from '@/lib/proof/exit-feed';
import {sha256} from '@/lib/proof/store.mjs';
import { createPublicEvidenceReader, launchTokenEvidence } from '@/lib/proof/token-row-evidence';
import { getStore } from '@/lib/proof/runtime';
import { readActiveWalletSample } from '@/lib/proof/active-wallet-feed';
import { buyerEvidenceByMint, buyerSpend } from '@/lib/proof/buyer-evidence.mjs';
import { rankBoughtTokens } from '@/lib/proof/active-wallets.mjs';
import { blockSampleCoverage } from '@/lib/proof/buyer-coverage.mjs';
import { directory } from '@/lib/proof/identity-live';
import { newlyBonded } from '@/lib/proof/newly-bonded';
import { lookupHref } from '@/lib/proof/lookup-links.mjs';
import { tokenOverviewHref } from '@/lib/proof/token-overview.mjs';
import { tokenScanner } from '@/lib/proof/token-scanner';
import { marketBoard } from '@/lib/proof/wire-market';
import type { HomeBoard, HomeRow } from '@/lib/proof/home-boards';
import { findTokenPosts, tokenPostCacheKey, xSearchConfigured } from '@/lib/proof/social-live';
import { summarizeTokenPosts } from '@/lib/proof/x-search';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { env } from 'cloudflare:workers';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';

export const dynamic = 'force-dynamic';
const limit = 20;
const walletHref = (address: string) => lookupHref({kind:'wallet',address}) + '&trail=atlas';

async function buying(): Promise<HomeBoard> {
  const data = await readActiveWalletSample();
  const newest = data.blocks.at(-1);
  if (!newest || Date.now()/1000-newest.time > 150) throw Error('Waiting for current finalized blocks.');
  const rankedAll = rankBoughtTokens(data.trades);
  const ranked = rankedAll.slice(0, limit);
  const evidence = buyerEvidenceByMint(data.trades, ranked.map(row => row.mint));
  const rows: HomeRow[] = ranked.map(row => {
    const trades = evidence.get(row.mint) ?? [];
    return { ...row, address: row.mint, signature: trades[0]?.signature, spend: buyerSpend(trades),
      name: data.names?.[row.mint], symbol: data.symbols[row.mint], href: lookupHref({kind:'token',address:row.mint})! };
  });
  const configured = await xSearchConfigured();
  if (configured && rows.length) {
    try {
      const byKey = new Map(rows.map(row => [tokenPostCacheKey(row.address, null), row]));
      const recent = new Date(Date.now() - 300_000).toISOString();
      const cached = await getStore().all(
        `SELECT key,value_json FROM system_state WHERE updated_at >= ? AND key IN (${rows.map(() => '?').join(',')})`,
        recent, ...byKey.keys());
      for (const item of cached) {
        const row = byKey.get(item.key);
        if (row) row.social = summarizeTokenPosts(JSON.parse(item.value_json).result);
      }
    } catch { /* Social coverage is optional. Keep the finalized buyer sample available. */ }
  }
  const buyerCoverage = blockSampleCoverage(data, { ranked: rankedAll.length, shown: ranked.length });
  return {rows, asOf:newest.time, source:data.blocks.length+' of '+(data.plan?.slots.length ?? data.requested)+' evenly sampled slots', partial:buyerCoverage.partial, buyerCoverage,
    sampleSlots:data.blocks.map(block=>block.slot), samplePlan:data.plan, sampleId:data.checkedAt, requestedBlocks:data.requested, xSearchConfigured:configured};
}
async function movers(signal: AbortSignal, window:'m5'|'h1'|'h24', side:'gainers'|'decliners'): Promise<HomeBoard> {
  return marketBoard(await tokenScanner('solana',signal),window,undefined,side);
}
async function kols(): Promise<HomeBoard> {
  const snapshot = await directory();
  if (snapshot.status!=='available' || !snapshot.collectedAt) throw Error('KOL rankings unavailable.');
  const rows = snapshot.leaders.slice(0,limit).map(row => ({address:row.address,name:row.name,href:walletHref(row.address)}));
  return {rows,asOf:Date.parse(snapshot.collectedAt)/1000,source:'Kolscan leaderboard'};
}
async function launches(): Promise<HomeBoard> {
  const feed = await newlyBonded();
  const now = Date.now()/1000;
  if (!feed.sourceAsOf || now-feed.sourceAsOf>900) throw Error('Launch feed is delayed.');
  const rows = feed.tokens.slice(0,limit).map(t => ({address:t.mint,mint:t.mint,symbol:t.symbol,icon:t.icon,
    name:t.name,marketCap:t.market?.marketCap??undefined,sourceUrl:t.eventOrigin?.sourceUrl,time:t.bondedAt??t.migratedAt,event:t.bondedAt?'Graduated':'Migrated',
    href:(t.pool && tokenOverviewHref({network:'solana',mint:t.mint,pool:t.pool})) || lookupHref({kind:'token',address:t.mint})!}));
  return {rows,asOf:feed.sourceAsOf,source:'Pump.fun · past hour',partial:feed.truncated};
}
const readOpenings = createPublicEvidenceReader({
  readState: key => getStore().getState(key),
  writeState: (key,snapshot) => getStore().putState(key,snapshot),
});
async function openings(): Promise<HomeBoard> {
  const snapshot = await readOpenings('desk-launch-evidence:v1','/launches/since.json?limit=500&check=1');
  const result = launchTokenEvidence(snapshot);
  if (result.coverage.status==='unavailable'||result.coverage.status==='stale') throw Error('Launch index unavailable');
  const rows = Object.values(result.tokens).flatMap(({mint,launch}) => {
    if (!launch || launch.earlyBuyers===null || launch.earlySupplyShare===null || !launch.earlySourceAsOf) return [];
    return [{address:mint,mint,share:launch.earlySupplyShare,buyers:launch.earlyBuyers,time:launch.createdAt+10,
      sourceUrl:launch.sourceUrl,href:lookupHref({kind:'token',address:mint})!}];
  }).sort((a,b)=>b.time-a.time).slice(0,limit);
  return {rows,asOf:snapshot.checkedAt,source:'PumpData opening holdings',partial:result.coverage.status==='partial'};
}
async function transfers():Promise<HomeBoard>{
  const feed=await readExitFeed();
  if(!feed.latestDataAt)throw Error('Waiting for a usable transaction sample.');
  const store=getStore();
  const rows=await Promise.all(feed.flags.map(async ({token,transfer,sale})=>{
    const mint=transfer.mint;
    const id=await sha256([mint,transfer.signature,sale.signature,transfer.recipient]);
    const entry={mint,name:token?.name,symbol:token?.symbol||'',transfer:transfer.signature,sale:sale.signature,at:sale.time,
      sender:transfer.source,recipient:transfer.recipient,delay:sale.delay,sent:transfer.amount,sold:sale.amount};
    // A public observation is immutable even if a later scan discovers a longer path.
    await store.run('INSERT OR IGNORE INTO system_state(key,value_json,updated_at) VALUES(?,?,?)','wire-receipt:'+id,JSON.stringify(entry),new Date().toISOString());
    return {address:mint,mint,name:token?.name,symbol:token?.symbol,icon:token?.icon,signature:sale.signature,
      delay:sale.delay,time:Date.parse(sale.time)/1000,href:'/?view=receipt&proof='+id};
  }));
  return {rows,asOf:feed.latestDataAt/1000,source:'Finalized transfer and sale',partial:feed.status!=='sampled'};
}
async function deep():Promise<HomeBoard>{
  // The wire features benchmark mints that already have published transaction receipts.
  const keys=receipts.map(row=>'public-launch-depth:v1:'+row.mint);
  const saved=await getStore().all(`SELECT json_extract(value_json,'$.mint') AS mint,json_extract(value_json,'$.symbol') AS symbol,
    json_extract(value_json,'$.name') AS name,json_extract(value_json,'$.at') AS checked,json_array_length(value_json,'$.buyers') AS buyers,
    (SELECT COUNT(*) FROM json_each(s.value_json,'$.buyers') WHERE json_type(value,'$.sale')='object') AS sellers
    FROM system_state s WHERE key IN (${keys.map(()=>'?').join(',')}) AND json_extract(value_json,'$.status') IN ('limit','exhausted')
    ORDER BY checked DESC`,...keys);
  return {rows:saved.map((r:any)=>({mint:r.mint,address:r.mint,name:r.name,symbol:r.symbol,buyers:r.buyers,sells:r.sellers,
    time:r.checked/1000,href:'/launch-report/'+r.mint})),asOf:Date.now()/1000,source:'Published benchmark deep scans'};
}
const readers = {buying,movers,kols,launches,openings,transfers,deep};
export async function GET(request: Request) {
  const params=new URL(request.url).searchParams;
  if(params.has('proof')){
    const id=params.get('proof')||'';
    if(!/^[0-9a-f]{64}$/.test(id))return Response.json({error:'Invalid receipt ID.'},{status:400});
    try{const receipt=await getStore().getState('wire-receipt:'+id);
      return receipt?Response.json(receipt,{headers:{'Cache-Control':'public, max-age=86400, immutable'}}):Response.json({error:'Receipt not found.'},{status:404});
    }catch{return Response.json({error:'Receipt temporarily unavailable.'},{status:503});}
  }
  const board=params.get('board'), window=params.get('window')??'h24';
  if (params.has('socialMint')) {
    const mint = params.get('socialMint') ?? '';
    const reply = (body: unknown, status=200) => Response.json(body, {status, headers:{'Cache-Control':'private, no-store'}});
    if (board !== 'buying' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return reply({error:'Choose a mint from the buyer leaderboard.'},400);
    if (!await xSearchConfigured()) return reply({error:'X API is disconnected. Use the mint search on X.'},503);
    try {
      const access = await workspaceEntitlement(request);
      if (!access.tools) return reply({error:'Live X checks require a Pro pass or admin access.'}, access.signedIn ? 402 : 401);
      await enforceRequestRate(getStore(),request,'leaderboard-x-check',6,env);
      const sample = await buying();
      const row = sample.rows.find(token => token.mint === mint);
      if (!row) return reply({error:'This mint has left the current buyer sample.'},404);
      if (row.social?.exactCoverage === 'complete') return reply(row.social);
      const result = await findTokenPosts(mint);
      if (result.status === 'unavailable') return reply({error:'X search is unavailable. Try again shortly.'},503);
      return reply(summarizeTokenPosts(result));
    } catch (error) {
      if ((error as {status?:number})?.status === 429) return reply({error:'Please wait a minute before checking again.'},429);
      return reply({error:'The buyer sample or X search is unavailable.'},503);
    }
  }
  if(window!=='m5'&&window!=='h1'&&window!=='h24')return Response.json({error:'Unknown ranking window.'},{status:400});
  if (!board || !Object.hasOwn(readers,board)) return Response.json({error:'Unknown ranking.'},{status:400});
  const side=params.get('side')??'gainers';
  if(side!=='gainers'&&side!=='decliners')return Response.json({error:'Unknown mover side.'},{status:400});
  try {
    const result = await readers[board as keyof typeof readers](request.signal,window,side);
    return Response.json(result,{headers:{'Cache-Control':'public, max-age=15'}});
  } catch {
    return Response.json({error:'The source could not provide a current ranking.'},{status:503,headers:{'Cache-Control':'no-store'}});
  }
}
