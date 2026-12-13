import {withPublicResearch} from '@/lib/proof/research';
import { investigate } from '@/lib/proof/live';
import { parseInput } from '@/lib/proof/core.mjs';
import {getStore,settings} from '@/lib/proof/runtime';
import {enrichReport} from '@/lib/proof/engine.mjs';
export const dynamic='force-dynamic';
const cache=new Map<string,{expires:number;data:unknown}>();
let active=0;
export async function GET(request:Request) {
 const input=new URL(request.url).searchParams.get('q')||'';
 try { parseInput(input); } catch(e) {return Response.json({error:e instanceof Error?e.message:'Invalid input.'},{status:400});}
 const cached=cache.get(input);if(cached&&cached.expires>Date.now())return Response.json(cached.data,{headers:{'Cache-Control':'private, no-store'}});
 if(active>=4) return Response.json({error:'The scanner is busy. Please try again shortly.'},{status:429});
 active++;
 try {return await withPublicResearch(request,async()=>{const store=getStore();await store.track(input);const parsed=parseInput(input);const report=await investigate(input,{rpcUrl:settings().rpcUrl,onTransaction:tx=>store.storeTransaction(tx)});await enrichReport(store,report);if(cache.size>100)cache.clear();cache.set(input,{expires:Date.now()+60000,data:report});return Response.json(report,{headers:{'Cache-Control':'private, no-store'}});});}
 catch(e){return Response.json({error:e instanceof Error?e.message:'Live scan failed.'},{status:(e as any)?.status||502});}
 finally{active--;}
}
