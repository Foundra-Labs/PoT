import {walletActor} from '@/lib/proof/accounts';
import {sameOrigin} from '@/lib/proof/access';
import {getStore} from '@/lib/proof/runtime';
import { env } from 'cloudflare:workers';
import {readJsonBody,enforceRequestRate} from '@/lib/proof/request-security.mjs';
import {validAlertSettings} from '@/lib/proof/setup-alert-policy.mjs';
import {alertKey,alertState,visibleAlerts,checkAlerts} from '@/lib/proof/setup-alerts';
export const dynamic='force-dynamic';
async function handle(req:Request){
  const headers={'Cache-Control':'private, no-store'};
  try{
    if(req.method==='POST')sameOrigin(req);
    const actor=await walletActor(req);
    if(!actor)return Response.json({error:'Sign in to set up alerts.'},{status:401,headers});
    const id=actor.account.id;
    if(req.method==='GET')return Response.json(visibleAlerts(await alertState(id)),{headers});
    const store=getStore(),body=await readJsonBody(req,1024);
    await enforceRequestRate(store,req,'setup-alert',20,env);
    if(body.action==='check')return Response.json(visibleAlerts(await checkAlerts(id)),{headers});
    if(body.action!=='save'||!validAlertSettings(body))return Response.json({error:'Choose Solana and a score from 1 to 100.'},{status:400,headers});
    const key=alertKey(id),owner=crypto.randomUUID();
    if(!await store.acquire(key,owner,120))return Response.json({error:'A check is running. Try saving again shortly.'},{status:409,headers});
    try{
      const state=await alertState(id);
      Object.assign(state,{enabled:body.enabled,threshold:body.threshold,chains:body.chains,push:body.enabled&&body.push,lastChecked:0,unavailable:[]});
      state.topic=state.push?(state.topic||'pot-'+crypto.randomUUID().replaceAll('-','')):null;
      state.pending=[];state.pushDelayed=false;
      await store.putState(key,state);
      return Response.json(visibleAlerts(state),{headers});
    }finally{await store.release(key,owner);}
  }catch(e:any){return Response.json({error:'Alerts are temporarily unavailable.'},{status:e.status||503,headers});}
}
export const GET=handle;
export const POST=handle;
