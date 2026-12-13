import { sameOrigin } from '@/lib/proof/access';
import { updateChatPair } from '@/lib/proof/chat-research';
import { env } from 'cloudflare:workers';
import { enforceRequestRate, readJsonBody } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) => Response.json(data,{status,headers:{'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
export async function GET(request: Request) {
  try { return reply(await updateChatPair(request,new URL(request.url).searchParams.get('link'))); }
  catch { return reply({status:'unavailable'},503); }
}
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const {link,action} = await readJsonBody(request,1024);
    if (action!=='approve' && action!=='revoke') return reply({status:'unavailable'},400);
    await enforceRequestRate(getStore(),request,'chat-mint-link',8,env);
    return reply(await updateChatPair(request,link,action));
  } catch (error) { return reply({status:'unavailable'},(error as {status?:number})?.status??503); }
}
