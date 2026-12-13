import {env} from 'cloudflare:workers';
import {isOperatorWallet} from './account-security.mjs';
import {getStore,settings} from './runtime';
import {sha256} from './store.mjs';
import {session,commitResearchUsage} from './access';
export async function researchIdentity(request:Request){const s=await session(request);if(s?.address)return{owner:s.address,signed:true,admin:isOperatorWallet(s.address,env)};const ip=request.headers.get('cf-connecting-ip')||'unknown';return{owner:'guest:'+await sha256(settings().sourceUrl+'|'+ip),signed:false,admin:false};}
export async function withPublicResearch(request:Request,work:()=>Promise<any>){
  const identity=await researchIdentity(request);
  const store=getStore(),lock='research:'+identity.owner,id=crypto.randomUUID();
  if(!await store.acquire(lock,id,100))throw Object.assign(new Error('A lookup is already running. Please wait for its result.'),{status:429});
  try{
    const interval=30000;
    // The operator has a short provider cooldown, not a credit quota.
    const key=(identity.admin?'admin-research-cooldown:':'public-usage:')+identity.owner;
    const usage=await store.getState(key);
    if(usage?.lastSuccess>Date.now()-interval)throw Object.assign(new Error('Please wait 30 seconds between fresh lookups. Recently cached reports remain available.'),{status:429});
    const result=await work();
    await commitResearchUsage(store,key,lock,id,{lastSuccess:Date.now()});
    return result;
  }finally{await store.release(lock,id);}
}
