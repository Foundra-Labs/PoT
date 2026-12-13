import {configuredRpc} from '@/lib/proof/rpc-config';
import {env} from 'cloudflare:workers';
import {getStore,settings} from '@/lib/proof/runtime';
import {POLICY} from '@/lib/proof/policy.mjs';
import {scheduleRegistration} from '@/lib/proof/operations-state.mjs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
export async function GET(){
  try{
    const config=settings(),store=getStore();
    const [status,registration,rpc]=await Promise.all([store.status(),store.getState('schedule'),configuredRpc()]);
    return Response.json({...status,schedule:scheduleRegistration(registration),policy:POLICY,
      configuration:{receivingWallet:config.receivingWallet||null,dedicatedRpc:Boolean(rpc),
        networkDiscovery:config.networkDiscovery,mode:config.mode,sourceUrl:config.sourceUrl||null,
        pumpProfiles:Boolean(env.POT_PUMP_API_KEY),budgetConfigured:Number(config.monthlyBudgetLamports)>0},
      limitations:['Discovery is a sampled public profile feed unless dedicated program-history indexing or a streaming daemon is configured.',
        'No claim of complete global chain coverage.','An observed operating balance does not imply that vendors are paid automatically.',
        'A saved schedule registration does not verify whether the external scheduler is currently enabled.']}, {headers});
  }catch{return Response.json({error:'Operational database is not available.'},{status:503,headers});}
}
