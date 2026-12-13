import { getStore } from '@/lib/proof/runtime';
import { sameOrigin } from '@/lib/proof/access';
import { env } from 'cloudflare:workers';
import { enforceRequestRate, readJsonBody } from '../../../lib/proof/request-security.mjs';
import { validScanAttempt } from '../../../lib/proof/scan-attempt.mjs';
import { saveScanAttempt } from '../../../lib/proof/scan-attempt-store.mjs';
import { acceptActivity, validActivity } from '../../../lib/proof/site-analytics.mjs';

export const dynamic='force-dynamic';
const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex'};
export async function POST(request:Request){
  try {sameOrigin(request);} catch {return new Response(null,{status:403,headers});}
  if(request.headers.get('dnt')==='1'||request.headers.get('sec-gpc')==='1')return new Response(null,{status:204,headers});
  let event;
  try {event=await readJsonBody(request,768);} catch(error:any){return new Response(null,{status:error.status||400,headers});}
  const attempt=event.kind==='scanAttempt';
  if(!(attempt?validScanAttempt(event):validActivity(event)))return new Response(null,{status:400,headers});
  try {
    const store=getStore();
    await enforceRequestRate(store,request,'site-activity:'+new Date().toISOString().slice(0,10),180,env);
    if(attempt)await saveScanAttempt(store,event);
    else await acceptActivity(store,event);
    return new Response(null,{status:204,headers});
  } catch(error:any){return new Response(null,{status:error.status===429?429:503,headers});}
}
