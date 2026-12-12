import {getStore} from './runtime';
import {rejectedRedirect} from './x-auth.mjs';
import {newlyBonded,type SetupNetwork} from './newly-bonded';
import {alertChains,liveAlertPreferences,newMatches} from './setup-alert-policy.mjs';
export const alertDefaults={enabled:false,push:false,threshold:95,chains:alertChains};
const prefix='setup-alert:';
export const alertKey=(account:string)=>prefix+account;
export async function alertState(account:string){const state=await getStore().getState(alertKey(account));return state?liveAlertPreferences(state):{...alertDefaults,history:[]};}
export function visibleAlerts(state:any){
  const {enabled,push,threshold,chains,topic,history,lastChecked,unavailable,pushDelayed}=state;
  return {enabled,push,threshold,chains,topic:push?topic:null,history,lastChecked,unavailable,pushDelayed};
}
export async function checkAlerts(account:string){
  const store=getStore(),key=alertKey(account),owner=crypto.randomUUID();
  if(!await store.acquire(key,owner,120))return alertState(account);
  try{
    const state=await alertState(account),now=Date.now();
    if(!state.enabled||now-(state.lastChecked||0)<60000)return state;
    const seen=Object.fromEntries(Object.entries(state.seen||{}).filter(([,at])=>Number(at)>now-86400000));
    const fetched=await Promise.allSettled((state.chains as SetupNetwork[]).map(async chain=>{
      const feed=await newlyBonded();
      return newMatches(feed,chain,state,seen,now);
    }));
    const fresh=fetched.flatMap(r=>r.status==='fulfilled'?r.value:[]);
    state.history=[...fresh,...state.history||[]].slice(0,30);
    state.seen=seen;state.lastChecked=now;
    state.unavailable=state.chains.filter((_:any,i:number)=>fetched[i].status==='rejected');
    const pending=[...state.pending||[],...fresh].filter(item=>now-item.at<=900000).slice(-30);
    state.pending=state.push?pending:[];
    await store.putState(key,state);
    if(state.push&&state.pending.length&&state.topic){
      try{
        const best=[...pending].sort((a,b)=>b.score-a.score)[0];
        const res=await fetch('https://ntfy.sh',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),
          headers:{'content-type':'application/json'},body:JSON.stringify({topic:state.topic,title:'Proof of Touch · setup alert',
          message:best.name+' scored '+best.score+'/100 on '+best.chain+(pending.length>1?' · '+(pending.length-1)+' other matches':''),
          click:'https://www.geckoterminal.com/'+best.chain+'/pools/'+encodeURIComponent(best.pool)})});
        if(rejectedRedirect('setup-alert',res)){await res.body?.cancel?.().catch(()=>{});throw Error('Push unavailable');}
        if(!res.ok)throw Error('Push unavailable');
        state.pending=[];state.pushDelayed=false;
      }catch{state.pushDelayed=true;}
      await store.putState(key,state);
    }
    return state;
  }finally{await store.release(key,owner);}
}
export async function checkAlertBatch(){
  const rows=await getStore().all("SELECT key FROM system_state WHERE key>=? AND key<? AND json_extract(value_json,'$.enabled')=1 AND EXISTS (SELECT 1 FROM json_each(json_extract(system_state.value_json,'$.chains')) WHERE value='solana') ORDER BY updated_at LIMIT 4",prefix,'setup-alert;');
  for(const row of rows)await checkAlerts(row.key.slice(prefix.length));
}
