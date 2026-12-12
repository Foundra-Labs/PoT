import {liveTraderStyles} from '@/lib/proof/trader-discovery';
import {directory} from '@/lib/proof/identity-live';
export const dynamic='force-dynamic';
export async function GET(){
  const headers={'Cache-Control':'private, no-store'};
  try{
    const [board,labels]=await Promise.all([liveTraderStyles().catch(()=>null),directory()]);
    if(!board&&!labels.leaders.length)throw Error('Unavailable');
    return Response.json({...board,profiles:board?.profiles||[],marketUnavailable:!board,leaders:labels.leaders,leaderTime:labels.collectedAt,leaderStatus:labels.status},{headers});
  }
  catch{return Response.json({error:'Live trader discovery is unavailable. Try refreshing shortly.'},{headers,status:503});}
}
