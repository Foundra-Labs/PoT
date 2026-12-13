import { rejectedRedirect } from './x-auth.mjs';
const property='sc-domain:proofoftouch.com';
const tokenUrl='https://oauth2.googleapis.com/token';
const endpoint='https://www.googleapis.com/webmasters/v3/sites/'+encodeURIComponent(property)+'/searchAnalytics/query';
const cache=new Map();
const encoder=new TextEncoder();
const encoded=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const jsonPart=v=>encoded(encoder.encode(JSON.stringify(v)));
function pacificDay(now){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}
async function readJson(url,options,send){
  const response=await send(url,{...options,signal:AbortSignal.timeout(4000),redirect:'manual'});
  if(rejectedRedirect('search-console',response)){
    await response.body?.cancel?.().catch(()=>{});
    throw Error('Search Console unavailable');
  }
  if(!response.ok)throw Error('Search Console unavailable');
  return response.json();
}
function metrics(row){
  if(!row||!['clicks','impressions','ctr','position'].every(k=>typeof row[k]==='number'&&Number.isFinite(row[k])&&row[k]>=0))throw Error('Incomplete search data');
  return {clicks:row.clicks,impressions:row.impressions,ctr:row.ctr,position:row.position};
}
export async function searchPerformance(secret,days,now=Date.now(),send=fetch){
  if(!secret)return {status:'unconfigured'};
  try{
    const account=JSON.parse(secret);
    const today=Date.parse(pacificDay(now)+'T00:00:00Z'),day=86400000;
    const iso=t=>new Date(t).toISOString().slice(0,10);
    const startDate=iso(today-days*day),endDate=iso(today-day);
    const key=[account.client_email,account.private_key_id,startDate,endDate].join('|');
    const hit=cache.get(key);
    if(hit&&hit.until>now)return hit.result;
    const seconds=Math.floor(now/1000);
    const claim=jsonPart({alg:'RS256',typ:'JWT'})+'.'+jsonPart({iss:account.client_email,scope:'https://www.googleapis.com/auth/webmasters.readonly',aud:tokenUrl,iat:seconds,exp:seconds+600});
    const raw=atob(account.private_key.replace(/-----[^-]+-----|\s/g,''));
    const signingKey=await crypto.subtle.importKey('pkcs8',Uint8Array.from(raw,c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
    const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',signingKey,encoder.encode(claim));
    const token=await readJson(tokenUrl,{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:claim+'.'+encoded(new Uint8Array(signature))})},send);
    if(typeof token.access_token!=='string'||!token.access_token)throw Error('No access token');
    async function query(dimensions){
      const result=await readJson(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token.access_token,'Content-Type':'application/json'},
        body:JSON.stringify({startDate,endDate,type:'web',dimensions,dataState:'final',rowLimit:dimensions.length?10:1})},send);
      if(result.rows!==undefined&&!Array.isArray(result.rows))throw Error('Missing rows');
      return (result.rows||[]).map(row=>({...metrics(row),label:dimensions.length?String(row.keys?.[0]||'').slice(0,400):''}));
    }
    const [total,queries,landing]=await Promise.all([query([]),query(['query']),query(['page'])]);
    const result={status:'connected',startDate,endDate,total:total[0]||null,queries,landing};
    if(cache.size>12)cache.clear();
    cache.set(key,{until:now+3600000,result});
    return result;
  }catch{return {status:'unavailable'};}
}
