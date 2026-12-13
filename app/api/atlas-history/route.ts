import { env } from 'cloudflare:workers';
import {enforceRequestRate} from '@/lib/proof/request-security.mjs';
import {getStore} from '@/lib/proof/runtime';
import {rpcRequest} from '@/lib/proof/live';
import {walletAddress} from '@/lib/proof/wallet.mjs';
import {movementPage} from '@/lib/proof/atlas-history.mjs';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const address = params.get('address'), mode = params.get('mode'), cursor = params.get('cursor');
  const headers = {'Cache-Control': 'private, no-store'};
  try {
    if (!address || address.length > 44) throw Error();
    walletAddress(address);
    if (mode !== null && mode !== 'indexed' && mode !== 'address') throw Error();
    if ((mode === null) !== (cursor === null) || cursor === '' || (cursor?.length || 0) > 512) throw Error();
    if (mode === 'address' && !/^[1-9A-HJ-NP-Za-km-z]{60,90}$/.test(cursor || '')) throw Error();
  } catch {
    return Response.json({error: 'Invalid wallet or history cursor.'}, {status: 400, headers});
  }
  try {
    await enforceRequestRate(getStore(),request,'atlas-pages',15,env);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(27000)]);
    const read = (method: string, args: unknown[]) => rpcRequest(method, args, undefined, {signal, timeoutMs: 4300});
    return Response.json(await movementPage(read, address, mode, cursor), {headers});
  } catch (error) {
    if ((error as {status?:number})?.status===429) return Response.json({error:'Too many history requests. Try again in a minute.'},{status:429,headers});
    return Response.json({error: 'This history page could not be read. Retry to continue from the same place.'}, {status: 503, headers});
  }
}
