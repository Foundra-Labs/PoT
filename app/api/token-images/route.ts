import { getStore } from '@/lib/proof/runtime';
import { env } from 'cloudflare:workers';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { configuredRpc } from '@/lib/proof/rpc-config';
import { heliusEndpoint } from '@/lib/proof/private-vault.mjs';
import { tokenDisplays, TOKEN_IMAGE_BATCH } from '@/lib/proof/token-image-sources';
import { tokenImageAddress } from '@/lib/proof/token-metadata';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const input = new URL(request.url).searchParams.get('mints') ?? '';
  if (input.length > 45 * TOKEN_IMAGE_BATCH) return Response.json({ icons: {} }, { status: 400 });
  const mints = [...new Set(input.split(','))];
  if (mints.length > TOKEN_IMAGE_BATCH || mints.some(mint => !tokenImageAddress('solana', mint))) {
    return Response.json({ icons: {} }, { status: 400 });
  }
  try {
    const configured = await configuredRpc();
    if (!configured) return Response.json({ icons: {} }, { headers: { 'Cache-Control': 'private, max-age=60' } });
    const endpoint = heliusEndpoint(configured);
    await enforceRequestRate(getStore(), request, 'token-images', 60, env);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'token-images', method: 'getAssetBatch', params: { ids: mints, options: { showFungible: true } } }),
      redirect: 'manual', signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) throw new Error('Metadata unavailable.');
    const body = await response.json() as { result?: unknown };
    if (!Array.isArray(body?.result)) throw new Error('Metadata unavailable.');
    const tokens = tokenDisplays(new Set(mints), 'solana', null, null, body.result);
    const icons = Object.fromEntries(Object.entries(tokens).filter(([,t]) => t.images.length).map(([id,t]) => [id,t.images]));
    return Response.json({ icons, tokens }, { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error: any) {
    return Response.json({ icons: {} }, { status: error.status === 429 ? 429 : 503 });
  }
}
