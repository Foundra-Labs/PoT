import {settings,getStore} from './runtime';
import {sha256,canonicalJson} from './store.mjs';
import {accessPolicy,walletAddress} from './wallet.mjs';
import {rpc} from './wallet-live';
const cookieName='pot_session';
export function sameOrigin(request:Request){const origin=request.headers.get('origin');if(origin!==new URL(request.url).origin)throw Object.assign(new Error('Request origin does not match this app.'),{status:403});}
// Phantom's in-app browser keeps a SameSite=Lax cookie and drops a Strict
// session cookie set from the sign-in response. Wallet and X sign-in both
// set SameSite=Lax. The cookie is HttpOnly and host-only.
export const sessionCookie=(token:string,age=86400,sameSite:'Strict'|'Lax'='Strict')=>`${cookieName}=${token}; HttpOnly; Secure; SameSite=${sameSite==='Lax'?'Lax':'Strict'}; Path=/; Max-Age=${age}`;
function sessionToken(request: Request) {
  const token = request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const uuid = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}){2}$/;
  return token && (uuid.test(token) || /^[0-9a-f]{64}$/.test(token)) ? token : null;
}
export async function session(request: Request) {
  const token = sessionToken(request);
  if (!token) return null;
  const current = await getStore().getState('session:' + await sha256(token));
  if (!current || !Number.isFinite(current.expires) || current.expires <= Date.now() ||
      (current.origin && current.origin !== new URL(request.url).origin)) return null;
  if (current.kind === 'x') {
    if (current.address || !/^\d{1,20}$/.test(current.xUserId || '') || !/^[A-Za-z0-9_]{1,15}$/.test(current.xHandle || '')
      || typeof current.accountId !== 'string' || !/^[0-9a-f-]{36}$/i.test(current.accountId)) return null;
    return current;
  }
  if (current.kind === 'wallet') {
    if (typeof current.accountId !== 'string' || !/^[0-9a-f-]{36}$/i.test(current.accountId)) return null;
    try { walletAddress(current.address); } catch { return null; }
    return current;
  }
  try { walletAddress(current.address); } catch { return null; }
  return current;
}
export async function revokeSession(request: Request) {
  const token = sessionToken(request);
  if (token) await getStore().run('DELETE FROM system_state WHERE key=?', 'session:' + await sha256(token));
}
export async function accessFor(address:string){
  const config=settings(),warnings:string[]=[];
  let runway:number|null=null;
  if(config.receivingWallet&&Number(config.monthlyBudgetLamports)>0){
    try{
      walletAddress(config.receivingWallet);
      const balance=await rpc('getBalance',[config.receivingWallet,{commitment:'finalized'}]);
      runway=balance.value/Number(config.monthlyBudgetLamports);
    }catch{warnings.push('Operating balance could not be verified. Conservative timer applied.');}
  }else warnings.push('Operating balance is unverified. Wallet allowance refills every 24 hours.');
  const policy=accessPolicy({runway});
  const state=await getStore().getState('usage:'+address)||{lastSuccess:0,day:'',used:0};
  const nextAt=state.lastSuccess?new Date(state.lastSuccess+policy.intervalHours*3600000).toISOString():null;
  return {...policy,remaining:!nextAt||Date.parse(nextAt)<=Date.now()?1:0,nextAt,warnings,
    checkedAt:new Date().toISOString(),usage:state};
}
export async function commitResearchUsage(store:ReturnType<typeof getStore>,key:string,lease:string,owner:string,value:unknown){
  const write=await store.run(`INSERT INTO system_state(key,value_json,updated_at)
    SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
    key,canonicalJson(value),new Date().toISOString(),lease,owner);
  if(write.meta.changes!==1)throw Object.assign(new Error('This lookup expired before its allowance could be recorded. Please try again.'),{status:409});
}
export async function withAllowance(request:Request,work:()=>Promise<any>){
  const s=await session(request);
  if(!s?.address)throw Object.assign(new Error('Connect and verify your wallet to run a live investigation.'),{status:401});
  const store=getStore(),owner=crypto.randomUUID(),lock='usage:'+s.address;
  if(!await store.acquire(lock,owner,120))throw Object.assign(new Error('Another scan is already running for this wallet.'),{status:429});
  try{
    const policy=await accessFor(s.address);
    if(!policy.remaining)throw Object.assign(new Error(`Allowance used. Next scan: ${policy.nextAt}.`),{status:429});
    const result=await work(),day=new Date().toISOString().slice(0,10);
    await commitResearchUsage(store,lock,lock,owner,{lastSuccess:Date.now(),day,used:policy.usage.day===day?policy.usage.used+1:1});
    return result;
  }finally{await store.release(lock,owner);}
}
