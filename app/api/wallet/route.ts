import {lookupLink} from '../../../lib/proof/lookup-input.mjs';
import {resolveSolanaPool} from '../../../lib/proof/pool-lookup.mjs';
import {env} from 'cloudflare:workers';
import {labelReport,lookupNames} from '@/lib/proof/identity-live';
import {identityQuery} from '@/lib/proof/identity.mjs';
import {configuredRpc} from '@/lib/proof/rpc-config';
import {researchIdentity,withPublicResearch} from '@/lib/proof/research';
import {getStore} from '@/lib/proof/runtime';
import {sha256} from '@/lib/proof/store.mjs';
import {publicError} from '@/lib/proof/public-error.mjs';
import {walletAddress,assessBundleReceipt} from '@/lib/proof/wallet.mjs';
import {rpcRequest} from '@/lib/proof/live';
import {session,revokeSession,sessionCookie,sameOrigin,accessFor,withAllowance} from '@/lib/proof/access';
import {portfolio,assessMint,exploreWallet,profile} from '@/lib/proof/wallet-live';
import {accountForWallet,linkAccountWallet} from '@/lib/proof/accounts';
import {consumeWalletProof,isOperatorWallet} from '@/lib/proof/account-security.mjs';
import {enforceAuthRate,enforceRequestRate,readJsonBody} from '../../../lib/proof/request-security.mjs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'no-store'};
async function resolveWallet(request:Request, input: unknown, kind: unknown) {
 const value = typeof input === 'string' ? input.trim() : '';
 const link=lookupLink(value);
 if(link?.type==='mint'||link?.type==='account')return {address:link.value};
 if(link?.type==='pool'){
  await enforceRequestRate(getStore(),request,'pool-lookup',30,env);
  return resolveSolanaPool(link.value);
 }
 if(link?.type==='unsupported')throw new Error('Use a Solana mainnet token, account or pool link, or paste the address.');
 const query = identityQuery(link?.type==='profile'?link.value:value);
 if (query?.type === 'address') return { address: query.value };
 if (kind === 'token') throw new Error('Enter a Solana mint, token link or Solana pool link.');
 if (!query) throw new Error('Enter a wallet address, trader name, @handle, or X profile link.');
 const { records, exact, publicProfileStatus } = await lookupNames(link?.type==='profile'?link.value:value, { publicProfiles: true });
 if (exact.length === 1 && !exact[0].requiresConfirmation) return { address: exact[0].address, identity: exact[0] };
 if (records.length) {
  const message = exact.some(row => row.requiresConfirmation) ? 'This is a platform username match; the person behind it is unverified. Review the listing before choosing a wallet.' : exact.length > 1 ? 'Several wallets match. Choose the address you want to trace.' :
   'Choose a listed wallet from the search results.';
  throw Object.assign(new Error(message), { status: 409, choices: exact.length > 1 ? exact : records });
 }
 if (query.type === 'name') {
  const found = await profile(value);
  const data = 'data' in found ? found.data : null;
  const address = data?.walletAddress;
  if (found.status === 'platform-reported' && address) {
   walletAddress(address);
   return { address, attribution: found };
  }
 }
 throw Object.assign(new Error(publicProfileStatus === 'unavailable' ? 'The public profile source is temporarily unavailable. Try a Solana address or search again later.' : 'No public wallet listing found. You can still search by Solana address.'), { status: publicProfileStatus === 'unavailable' ? 503 : 404 });
}
export async function GET(request:Request){try{const s=await session(request);return Response.json({address:s?.address||null,access:s?(isOperatorWallet(s.address,env)?{admin:true,tier:'Admin'}:await accessFor(s.address)):null,portfolio:s?await getStore().getState('portfolio:'+s.address):null,configured:{dedicatedRpc:Boolean(await configuredRpc()),pumpProfiles:Boolean((await import('cloudflare:workers')).env.POT_PUMP_API_KEY)},previewAccess:true}, {headers});}catch{return Response.json({error:'Account state is unavailable.'},{status:503,headers});}}
export async function POST(request:Request){try{sameOrigin(request);const b=await readJsonBody(request);
 if(b.action==='resolve')return Response.json(await resolveWallet(request,b.query,b.kind),{headers});
 const store=getStore();if(b.action==='challenge'||b.action==='verify')await enforceAuthRate(store,request,b.action,Date.now(),env);if(b.action==='challenge'){
  walletAddress(b.address);const purpose=b.purpose==='link'?'link':'signin';
  const signed=purpose==='link'?await session(request):null;
  if(purpose==='link'&&!signed)throw Object.assign(new Error('Sign in before linking another wallet.'),{status:401});
  const account=signed?await accountForWallet(signed.address):null;
  const nonce=crypto.randomUUID(),expires=Date.now()+300000,origin=new URL(request.url).origin;
  const scope=purpose==='link'?'Associate this wallet with your signed-in account. Linked wallets do not inherit administrator access.':isOperatorWallet(b.address,env)?'Administrator sign-in. This session can manage support, data connections, and operational updates.':'Member account sign-in.';
  const message=`${origin} requests Proof of Touch ${purpose==='link'?'wallet association':'sign-in'}.\nWallet: ${b.address}\nNonce: ${nonce}\nIssued: ${new Date().toISOString()}\nExpires: ${new Date(expires).toISOString()}${account?'\nAccount: '+account.id+'\nSigned-in wallet: '+signed.address:''}\n${scope}\nNo transaction or spending approval.`;
  await store.putState('challenge:'+nonce,{address:b.address,message,expires,origin,purpose,...(account?{accountId:account.id,requestingWallet:signed.address}:{})});
  return Response.json({nonce,message},{headers});
 }
 if(b.action==='verify'){
  const current=await session(request);
  const proof=await consumeWalletProof(store,{nonce:b.nonce,signature:b.signature,origin:new URL(request.url).origin,currentWallet:current?.address||null});
  if(proof.purpose==='link'){
   const account=await accountForWallet(current.address);
   if(account.id!==proof.accountId)throw new Error('The account association session changed. Start again.');
   const linked=await linkAccountWallet(account.id,proof.address);
   return Response.json({linked:true,address:proof.address,account:linked},{headers});
  }
  const account=await accountForWallet(proof.address),token=crypto.randomUUID()+crypto.randomUUID();
  await revokeSession(request);
  const verifiedAt=Date.now(),at=new Date(verifiedAt).toISOString();
  const signIn={address:proof.address,accountId:account.id,origin:new URL(request.url).origin,verifiedAt,expires:verifiedAt+86400000};
  await store.db.batch([
    store.db.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)').bind('session:'+await sha256(token),JSON.stringify(signIn),at),
    store.db.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at WHERE excluded.updated_at>system_state.updated_at').bind('wallet-signin:'+proof.address,JSON.stringify(verifiedAt),at)
  ]);
  const sameSite=env.POT_STAGING_GATE==='1'?'Lax':'Strict';
  return Response.json({address:proof.address,account},{headers:{...headers,'Set-Cookie':sessionCookie(token,86400,sameSite)}});
 }
 if(b.action==='logout'){await revokeSession(request);return Response.json({ok:true},{headers:{...headers,'Set-Cookie':sessionCookie('',0,env.POT_STAGING_GATE==='1'?'Lax':'Strict')}});}
 if(b.action==='explore'){
 walletAddress(b.address);const identity=await researchIdentity(request);const savedRow=await store.first("SELECT body_json FROM evidence_log WHERE kind='wallet-snapshot' AND subject=? ORDER BY sequence DESC LIMIT 1",b.address);const cached=await store.getState('wallet-report:'+b.address)||(savedRow?JSON.parse(savedRow.body_json):null);
 let ticket=b.ticket?await store.getState('explorer:'+b.ticket):null;const valid=ticket&&ticket.owner===identity.owner&&ticket.wallet===b.address&&ticket.expires>Date.now();const run=()=>exploreWallet(b.address);let result,creditGranted=valid?ticket.creditGranted:false;
 if(!b.ticket&&cached&&cached.coverage?.historySource==='indexed-transfer-history'&&Date.now()-Date.parse(cached.generatedAt)<60000)result={...cached,cached:true};else if(valid){if(ticket.lastRun>Date.now()-30000)throw Object.assign(new Error('Live view refreshes at most every 30 seconds.'),{status:429});result=creditGranted?await run():await withPublicResearch(request,run);creditGranted=true;}else{try{result=await withPublicResearch(request,run);creditGranted=true;}catch(error:any){if(cached&&error.status!==429)result={...cached,cached:true,stale:true,warnings:[...cached.warnings,'Fresh data is temporarily unavailable. This is a saved snapshot, not a live update.']};else throw error;}}
 const id=valid?b.ticket:crypto.randomUUID();ticket={owner:identity.owner,wallet:b.address,expires:valid?ticket.expires:Date.now()+600000,lastRun:Date.now(),creditGranted,expandedWallets:valid?ticket.expandedWallets||[]:[],allowedWallets:[...new Set([...(valid?ticket.allowedWallets||[]:[]),...(result.flows||[]).map((f:any)=>f.wallet)])].slice(0,100)};await store.putState('explorer:'+id,ticket);await store.putState('explorer-snapshot:'+id,{signatures:result.sampledSignatures||[]});return Response.json({...await labelReport(result),ticket:id,ticketExpires:new Date(ticket.expires).toISOString()},{headers});}
 if(b.action==='expand'){
 walletAddress(b.address);const identity=await researchIdentity(request);let ticket=await store.getState('explorer:'+b.parentTicket);if(!ticket||ticket.owner!==identity.owner||ticket.expires<Date.now())throw new Error('Run a new root investigation to start another map session.');if(!ticket.allowedWallets?.includes(b.address))throw new Error('Select a wallet already connected to this map.');let expanded=ticket.expandedWallets||[];if(!expanded.includes(b.address)&&expanded.length>=4)throw new Error('This investigation includes four wallet expansions. Start a new root map to continue.');const lock='atlas:'+b.parentTicket,owner=crypto.randomUUID();if(!await store.acquire(lock,owner,100))throw Object.assign(new Error('Another wallet is being expanded. Please wait.'),{status:429});
 try{ticket=await store.getState('explorer:'+b.parentTicket);if(!ticket||ticket.owner!==identity.owner||ticket.expires<Date.now()||!ticket.allowedWallets?.includes(b.address))throw new Error('This map session has expired. Start a fresh investigation.');expanded=ticket.expandedWallets||[];if(!expanded.includes(b.address)&&expanded.length>=4)throw new Error('Four wallet expansions have been used in this investigation.');let report=await store.getState('wallet-report:'+b.address);if(!report||report.coverage?.historySource!=='indexed-transfer-history'||Date.now()-Date.parse(report.generatedAt)>60000){report=ticket.creditGranted?await exploreWallet(b.address):await withPublicResearch(request,()=>exploreWallet(b.address));ticket.creditGranted=true;}ticket.expandedWallets=[...new Set([...expanded,b.address])];ticket.allowedWallets=[...new Set([...ticket.allowedWallets,...(report.flows||[]).map((f:any)=>f.wallet)])].slice(0,100);await store.putState('explorer:'+b.parentTicket,ticket);return Response.json({...await labelReport(report),parentTicket:b.parentTicket},{headers});}finally{await store.release(lock,owner);}}
 if(b.action==='bundle'){if(!/^[a-f0-9]{64}$/i.test(b.bundleId))throw new Error('Use a 64-character hexadecimal Jito bundle ID.');const identity=await researchIdentity(request);const ticket=await store.getState('explorer:'+b.ticket);if(!ticket||ticket.owner!==identity.owner||ticket.expires<Date.now())throw new Error('Run a wallet investigation before checking a bundle receipt.');const snapshot=await store.getState('explorer-snapshot:'+b.ticket);const response=await rpcRequest('getBundleStatuses',[[b.bundleId]],'https://mainnet.block-engine.jito.wtf/api/v1/getBundleStatuses');const assessment=assessBundleReceipt(b.bundleId,response?.value?.[0],snapshot?.signatures||[]);const result={...assessment,source:'Jito Block Engine getBundleStatuses',collectedAt:new Date().toISOString()};await store.append('bundle-receipt',ticket.wallet,result);return Response.json(result,{headers});}
 const s=await session(request);if(!s)throw Object.assign(new Error('Verify your wallet to continue.'),{status:401});
 if(b.action==='portfolio'){const cached=await store.getState('portfolio:'+s.address);if(!b.refresh&&cached&&Date.now()-Date.parse(cached.generatedAt)<300000)return Response.json(cached,{headers});const result=await withPublicResearch(request,()=>portfolio(s.address));const batchId=crypto.randomUUID();await store.putState('batch:'+batchId,{address:s.address,mints:result.holdings.map((h:any)=>h.mint),expires:Date.now()+1200000});const saved={...result,batchId};await store.putState('portfolio:'+s.address,saved);return Response.json(saved,{headers});}
 if(b.action==='assessment'){walletAddress(b.mint);const batch=await store.getState('batch:'+b.batchId);if(!batch||batch.address!==s.address||batch.expires<Date.now()||!batch.mints.includes(b.mint))throw new Error('Portfolio assessment session has expired. Reload the portfolio.');const key='assessment:'+b.mint;let report=await store.getState(key);if(!report||report.coverage?.historySource!=='indexed-transfer-history'||Date.now()-Date.parse(report.generatedAt)>60000){report=await assessMint(b.mint);await store.putState(key,report);}return Response.json(report,{headers});}
 throw new Error('Unknown wallet action.');
 }catch(e:any){const message=publicError(e,'Wallet request failed.');return Response.json({error:message,...(Array.isArray(e.choices)?{choices:e.choices.slice(0,12)}:{})},{status:e.status||(/Saved investigation storage/.test(message)?503:400),headers});}}
