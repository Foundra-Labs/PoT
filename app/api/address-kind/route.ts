import { settings } from '@/lib/proof/runtime';
import { readRpc } from '@/lib/proof/rpc-transport.mjs';
import { solanaBytes } from '@/lib/proof/evidence-packet.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

export async function GET(request: Request) {
  const address = new URL(request.url).searchParams.get('address') || '';
  if (!solanaBytes(address, 32)) return json({ error: 'Not a Solana address.' }, 400);
  try {
    const account = await readRpc('getAccountInfo', [address, { encoding: 'jsonParsed', commitment: 'finalized' }], { endpoints: [settings().rpcUrl], timeoutMs: 8000 });
    const slot = Number.isSafeInteger(account?.context?.slot) ? account.context.slot : null;
    const parsed = account?.value?.data?.parsed;
    if (parsed?.type === 'mint') return json({ kind: 'token', address, slot, account: address });
    if (parsed?.type === 'account' && solanaBytes(parsed?.info?.mint, 32)) {
      return json({ kind: 'token', address: parsed.info.mint, slot, account: address, via: 'token-account' });
    }
    return json({ kind: 'wallet', address, slot, account: address });
  } catch {
    return json({ kind: 'unknown', address, message: 'This address could not be read on Solana.' }, 503);
  }
}
