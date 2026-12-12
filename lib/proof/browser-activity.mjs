import { actions, pages, referral } from './activity-labels.mjs';
const day=86400000, idle=30*60000;
const visitorKey='pot:analytics:browser:v1', visitKey='pot:analytics:visit:v1';
function stored(storage,key){
  try {return JSON.parse(storage.getItem(key)||'null');} catch {return null;}
}
let lastScreen='';
function emit(page,action){
  if(typeof window==='undefined'||!Object.hasOwn(pages,page)||(action!==null&&!Object.hasOwn(actions,action)))return;
  try{
    if(navigator.doNotTrack==='1'||navigator.globalPrivacyControl===true)return;
    const now=Date.now();
    let browser=stored(localStorage,visitorKey);
    if(!browser?.id||!(browser.until>now)){
      browser={id:crypto.randomUUID(),until:now+30*day};
      localStorage.setItem(visitorKey,JSON.stringify(browser));
    }
    let visit=stored(sessionStorage,visitKey);
    const fresh=!visit||visit.browser!==browser.id||!(visit.at>now-idle);
    if(fresh)visit={id:crypto.randomUUID(),browser:browser.id,page:null};
    if(action===null&&!fresh&&lastScreen===page&&visit.page===page)return;
    const send=(kind,previous,source)=>{
      const body=JSON.stringify({id:crypto.randomUUID(),browser:browser.id,visit:visit.id,page,kind,previous,source});
      void fetch('/api/analytics',{method:'POST',headers:{'Content-Type':'application/json'},body,
        credentials:'omit',referrerPolicy:'no-referrer',keepalive:true}).catch(()=>{});
    };
    if(action===null||fresh||!visit.page){
      send('page',visit.page,visit.page?null:(lastScreen?'direct':referral(document.referrer,location.origin)));
      visit.page=page;
      lastScreen=page;
    }
    if(action)send(action,null,null);
    visit.at=now;
    sessionStorage.setItem(visitKey,JSON.stringify(visit));
  }catch{/* Analytics must never interrupt a lookup or require browser storage. */}
}
export const recordScreen=page=>emit(page,null);
export const recordAction=(page,action)=>emit(page,action);

// Attempts have their own random ID. A lookup target or billing request ID must never enter this payload.
export function beginScanAttempt(tool,entry){
  const disabled=()=>typeof window==='undefined'||navigator.doNotTrack==='1'||navigator.globalPrivacyControl===true;
  try{
    if(disabled())return ()=>{};
    const id=crypto.randomUUID(),start=performance.now();
    let settled=false;
    const send=(outcome,elapsed)=>{
      const body=JSON.stringify({kind:'scanAttempt',id,tool,entry,outcome,elapsed});
      void fetch('/api/analytics',{method:'POST',headers:{'Content-Type':'application/json'},body,credentials:'omit',referrerPolicy:'no-referrer',keepalive:true}).catch(()=>{});
    };
    send('start',null);
    return outcome=>{
      if(settled||disabled())return;
      settled=true;
      try{send(outcome,Math.min(86400000,Math.max(0,Math.round(performance.now()-start))));}catch{}
    };
  }catch{return ()=>{};}
}
