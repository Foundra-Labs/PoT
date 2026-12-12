import {authorizeUpdate} from '@/lib/proof/runtime';
import {tick} from '@/lib/proof/tick';
export const dynamic='force-dynamic';
export async function POST(request:Request){if(!await authorizeUpdate(request))return Response.json({error:'Sign in with the configured admin wallet to run maintenance.'},{status:403,headers:{'Cache-Control':'private, no-store'}});return Response.json(await tick(),{headers:{'Cache-Control':'private, no-store'}});}
