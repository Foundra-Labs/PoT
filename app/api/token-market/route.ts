import { fetchTokenMarket, resolvableMarketMint } from '@/lib/proof/token-market';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams, network = query.get('network');
  if (network !== 'solana' && network !== 'bsc' && network !== 'robinhood') {
    return Response.json({ error: 'Choose a supported network.' }, { status: 400, headers });
  }
  const mint = resolvableMarketMint(network, query.get('mint'));
  if (!mint) return Response.json({ error: 'Choose a valid token contract.' }, { status: 400, headers });
  try { return Response.json(await fetchTokenMarket(network, mint), { headers }); }
  catch { return Response.json({ error: 'The token market source is temporarily unavailable. Try again.' }, { status: 503, headers }); }
}
