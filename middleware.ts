import { retiredLiveLookup,retiredNetworkNotice } from './lib/proof/live-networks.mjs';
import { NextResponse } from 'next/server';
import { workspaceEntitlement } from './lib/proof/scanner-entitlements';
import { workspaceGate, publicPostAction, scanHasMint, scanHasPool } from './lib/proof/workspace-gate.mjs';
import { reopenChainJob } from './lib/proof/chain-billing.mjs';
import { getStore } from './lib/proof/runtime';
import { readJsonBody } from './lib/proof/request-security.mjs';

const denied=(error:string,status:number)=>NextResponse.json({error},{status,headers:{'Cache-Control':'private, no-store'}});
export async function middleware(request:Request){
  const url=new URL(request.url);
  if(request.method==='GET'&&url.pathname==='/'&&url.searchParams.get('view')==='admin'&&url.searchParams.get('tools')!=='wallet'){
    return new Response(null,{status:307,headers:{Location:'/admin','Cache-Control':'private, no-store'}});
  }
  if(request.method==='GET' && url.pathname==='/' && url.searchParams.get('view')==='hub'){
    url.searchParams.delete('view');
    return new Response(null,{status:307,headers:{Location:'/'+url.search}});
  }
  if(request.method==='GET'&&url.pathname==='/'&&url.searchParams.get('view')==='daily'){
    return new Response(null,{status:307,headers:{Location:'/daily-deep-scan','Cache-Control':'private, no-store'}});
  }
  if(retiredLiveLookup(url.pathname,url.searchParams))return denied(retiredNetworkNotice,410);
  const kind=workspaceGate(url.pathname,request.method,url.searchParams);
  if(!kind)return NextResponse.next();
  if(kind==='wallet-action' || kind==='case-action'){
    try{const data=await readJsonBody(request.clone(),8192);if(publicPostAction(kind,data?.action))return NextResponse.next();}
    catch{return denied('Invalid wallet request.',400);}
  }
  try {
    const access=await workspaceEntitlement(request);
    if(!access.signedIn)return denied('Sign in with your Solana wallet to continue.',401);
    if(access.tools||(kind==='chart'&&access.charts))return NextResponse.next();
    const scan=url.searchParams.get('scan'), mint=url.searchParams.get('mint');
    if((kind==='report'||kind==='report-pool')&&access.charts&&access.accountId&&scan&&/^[0-9a-f-]{36}$/.test(scan)){
      const report=await reopenChainJob(getStore(),access.accountId,scan);
      if(kind==='report'?scanHasMint(report,mint):scanHasPool(report,url.searchParams.get('network'),mint,url.searchParams.get('pool')))
        return NextResponse.next();
    }
    return denied('This tool requires an active Pro pass. Scan credits are used for ranked reports.',402);
  } catch{return denied('Workspace access could not be verified. Try again shortly.',503);}
}
export const config={matcher:['/','/api/:path*','/case/:path*','/cases/:path*']};
