import {getStore} from '@/lib/proof/runtime';
export const dynamic='force-dynamic';
export async function GET(){try{return Response.json({launches:await getStore().all('SELECT * FROM launches ORDER BY first_seen DESC LIMIT 50'),coverage:'Only successfully decoded launches ingested by this deployment.'});}catch{return Response.json({error:'Launch index unavailable'},{status:503});}}
