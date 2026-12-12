import {readJsonBody} from '@/lib/proof/request-security.mjs';
import {env} from 'cloudflare:workers';
import {walletAdmin} from '@/lib/proof/accounts';
import {getStore} from '@/lib/proof/runtime';
import {heliusEndpoint,sealSecret,validSettingsKey} from '@/lib/proof/private-vault.mjs';
import {rpcConnectionStatus} from '@/lib/proof/rpc-config';
import {sameOrigin} from '@/lib/proof/access';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const owner=walletAdmin;
export async function GET(request:Request){try{if(!await owner(request))return Response.json({error:'Sign in with the configured dev wallet to configure this connection.'},{status:403,headers});return Response.json({...await rpcConnectionStatus(),ready:validSettingsKey(env.POT_SETTINGS_KEY)},{headers});}catch{return Response.json({error:'Private connection settings are unavailable.'},{status:503,headers});}}
export async function POST(request:Request){try{if(!await owner(request))return Response.json({error:'Only the verified dev wallet can configure this connection.'},{status:403,headers});}catch{return Response.json({error:'Private connection settings are unavailable.'},{status:503,headers});}try{sameOrigin(request);const {apiKey}=await readJsonBody(request,4096);const endpoint=heliusEndpoint(apiKey);if(!validSettingsKey(env.POT_SETTINGS_KEY))throw Object.assign(new Error('Private settings storage is not ready.'),{status:503});
 const read=async(method:string)=>{try{const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:method,method,params:method==='getSlot'?[{commitment:'finalized'}]:[]}),redirect:'manual',signal:AbortSignal.timeout(10000)});const d=await r.json() as any;if(!r.ok||d.error)throw new Error();return d.result;}catch{throw new Error('Helius could not verify this connection. Check that the complete key was copied, then try again.');}};
 const [genesis,slot]=await Promise.all([read('getGenesisHash'),read('getSlot')]);if(genesis!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'||!Number.isSafeInteger(slot)||slot<=0)throw new Error('The endpoint did not return Solana mainnet data.');const checkedAt=new Date().toISOString();const sealed=await sealSecret(endpoint,env.POT_SETTINGS_KEY);await getStore().putState('secret:helius-rpc',{...sealed,checkedAt,slot});return Response.json({configured:true,checkedAt,slot},{headers});
 }catch(error:any){const allowed=['Paste ','Use a Helius','Helius could not','The endpoint','The connection input','Private settings','Request origin'];const message=allowed.some(p=>error?.message?.startsWith(p))?error.message:'The connection could not be saved. Please try again.';return Response.json({error:message},{status:error.status||400,headers});}}
