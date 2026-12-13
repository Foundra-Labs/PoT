import {getStore} from '@/lib/proof/runtime';
import {verifyWalletStatement} from '@/lib/proof/claims.mjs';
import {sha256} from '@/lib/proof/store.mjs';
import {sameOrigin} from '@/lib/proof/access';
import {readJsonBody} from '../../../lib/proof/request-security.mjs';
export async function POST(request:Request){try{sameOrigin(request);const b=await readJsonBody(request,4096);const verified=await verifyWalletStatement({...b,origin:new URL(request.url).origin},b.signature);const id=await sha256(verified);const store=getStore();await store.run('INSERT OR IGNORE INTO wallet_claims(id,wallet,statement,signature,created_at,status) VALUES(?,?,?,?,?,?)',id,b.wallet,verified.message,b.signature,new Date().toISOString(),verified.status);await store.append('wallet-statement',b.wallet,verified,id);return Response.json({id,...verified,note:'No human or social-account identity has been verified.'});}catch(e:any){return Response.json({error:e instanceof Error?e.message:'Invalid statement'},{status:e.status||400});}}
