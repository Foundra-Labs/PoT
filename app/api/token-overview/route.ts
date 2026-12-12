import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { getStore } from '@/lib/proof/runtime';
import { recentPoolReport, reopenChainJob } from '@/lib/proof/chain-billing.mjs';
import { scanHasPool } from '@/lib/proof/workspace-gate.mjs';
import { marketMovers, rankedBoards } from '@/lib/proof/ranked-scan.mjs';
import { loadTokenBrief, TokenBriefError, tokenBriefTarget } from '@/lib/proof/token-brief';
import { tokenScanner } from '@/lib/proof/token-scanner';
import { normalizeBundleId } from '@/lib/proof/token-bundle.mjs';
import { env } from 'cloudflare:workers';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { findTokenPosts, loadXPost, xSearchConfigured } from '@/lib/proof/social-live';
import { parsePostLink } from '@/lib/proof/case-signals.mjs';
import { tokenBundleReceipt, tokenKolHolders } from '@/lib/proof/token-overview-live';

export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const send=(body:unknown,status=200)=>Response.json(body,{status,headers});
const validId=(id:string|null)=>!!id&&/^[0-9a-f-]{36}$/.test(id);
export async function GET(request:Request){
  const query=new URL(request.url).searchParams, part=query.get('part');
  try{
    const target=tokenBriefTarget(query.get('network'),query.get('mint'),query.get('pool'));
    if(part==='preview'){
      const window=query.get('window')??'h24';
      if(window!=='h24'&&window!=='h1'&&window!=='m5')return send({error:'Unknown mover timeframe.'},400);
      const feed=await tokenScanner(target.network,request.signal);
      const now=Date.now()/1000;
      const tokens=[...marketMovers(feed,now,20,window),...marketMovers(feed,now,20,window,'decliners')];
      const row=tokens.find((token: {mint:string;pool:string;name?:string;symbol?:string;change:{h24:number|null}})=>token.mint===target.mint&&token.pool===target.pool);
      return send({target,preview:row?{name:row.name,symbol:row.symbol,change:row.change[window],window,asOf:row.checkedAt}:null});
    }
    if(part!==null&&part!=='holders'&&part!=='bundle'&&part!=='x-posts'&&part!=='x-post')return send({error:'Unsupported part of the token overview.'},400);
    const access=await workspaceEntitlement(request);
    if(!access.signedIn)return send({error:'Sign in to unlock the full token overview.'},401);
    let scanId:string|null=null;
    if(!access.tools){
      if(access.charts&&access.accountId){
        const id=query.get('scan'),store=getStore();
        if(validId(id)&&scanHasPool(await reopenChainJob(store,access.accountId,id),target.network,target.mint,target.pool))scanId=id;
        else scanId=await recentPoolReport(store,access.accountId,target);
      }
      if(!scanId)return send({error:'Full overview requires an active Pro pass or an existing paid scan for this exact pool.'},402);
    }
    if(part==='holders')return send(await tokenKolHolders(target.network,target.mint));
    if(part==='bundle'){
      const bundle=normalizeBundleId(query.get('id'));
      if(!bundle)return send({error:'Enter a 64-character hexadecimal Jito bundle ID.'},400);
      if(target.network==='solana')await enforceRequestRate(getStore(),request,'bundle-receipt',8,env);
      return send(await tokenBundleReceipt(target.network,target.mint,bundle,request.signal));
    }
    if(part==='x-posts'||part==='x-post'){
      if(target.network!=='solana')return send({error:'X research is available for Solana only.'},400);
      if(part==='x-posts'){
        if(!await xSearchConfigured())return send({posts:[],status:'unconfigured',capped:false});
        await enforceRequestRate(getStore(),request,'overview-x-search',6,env);
        const brief=await loadTokenBrief(target,request.signal).catch(()=>null);
        return send(await findTokenPosts(target.mint,brief?.market?.symbol));
      }
      let link;
      try{link=parsePostLink(query.get('post'));}catch{return send({error:'Paste an HTTPS link to one public X post.'},400);}
      await enforceRequestRate(getStore(),request,'overview-x-lookup',6,env);
      const post=await loadXPost(link.url);
      const hasMint=typeof post.excerpt==='string'&&new RegExp('(?:^|[^A-Za-z0-9])'+target.mint+'(?![A-Za-z0-9])').test(post.excerpt);
      return send({post,hasMint});
    }
    const brief=await loadTokenBrief(target,request.signal);
    const windows=rankedBoards(brief.market?[brief.market]:[],Date.now()/1000);
    const ratings=Object.fromEntries(Object.entries(windows).map(([key,board])=>[key,board.rows[0]?.score??null]));
    return send({...brief,ratings,...(scanId?{scanId}:{})});
  }catch(error){
    if(request.signal.aborted)return new Response(null,{status:499});
    if((error as {status?:number})?.status===429)return send({error:part==='bundle'?'Bundle checks are rate limited. Try again shortly.':'X checks are rate limited. Try again shortly.'},429);
    if(error instanceof TokenBriefError)return send({error:error.message,code:error.code},error.code==='invalid_target'?400:error.code==='identity_mismatch'?502:503);
    return send({error:'Token overview temporarily unavailable. No scan credit used.'},503);
  }
}
