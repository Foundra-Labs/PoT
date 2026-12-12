import {readExitFeed} from '@/lib/proof/exit-feed';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store'};
export async function GET(){
  try{return Response.json(await readExitFeed(),{headers});}
  catch{return Response.json({error:'The live exit feed is unavailable.'},{status:503,headers});}
}
