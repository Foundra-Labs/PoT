import { env } from 'cloudflare:workers';
import { session } from './access';
import { existingAccountForWallet, existingAccountForX } from './accounts';
import { isOperatorWallet } from './account-security.mjs';
import { getStore } from './runtime';
export type WorkspaceEntitlement={signedIn:boolean;admin:boolean;tools:boolean;charts:boolean;accountId?:string;basis:'preview'|'admin'|'pass'|'credits'};
export async function workspaceEntitlement(request:Request,known?:Awaited<ReturnType<typeof session>>):Promise<WorkspaceEntitlement>{
  const signed=known===undefined?await session(request):known;
  const base={signedIn:!!signed,admin:false,tools:false,charts:false,basis:'preview'} as const;
  if(!signed)return base;
  if(signed.kind==='x'){
    let account=null;
    try { account=await existingAccountForX(signed.xUserId); } catch { return base; }
    if(!account||account.id!==signed.accountId)return base;
    return entitlementFor(base,account);
  }
  const admin=isOperatorWallet(signed.address,env);
  if(admin)return {...base,admin:true,tools:true,charts:true,basis:'admin'};
  const account=await existingAccountForWallet(signed.address);
  if(!account)return base;
  return entitlementFor(base,account);
}
async function entitlementFor(base:WorkspaceEntitlement,account:{id:string}){
  const store=getStore(), pass='scan-month:'+account.id+':', receipt='scan-credit:'+account.id+':';
  const [expires, paid] = await Promise.all([
    store.first('SELECT MAX(CAST(value_json AS INTEGER)) expires FROM system_state WHERE key>=? AND key<?',pass,pass.slice(0,-1)+';'),
    store.first('SELECT key FROM system_state WHERE key>=? AND key<? LIMIT 1',receipt,receipt.slice(0,-1)+';'),
  ]);
  const withId={...base,accountId:account.id};
  if(Number(expires?.expires)>Date.now())return {...withId,tools:true,charts:true,basis:'pass' as const};
  const basis: 'credits' | 'preview' = paid ? 'credits' : 'preview';
  return {...withId,charts:!!paid,basis};
}
