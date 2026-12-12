import {readActiveWalletSample} from '@/lib/proof/active-wallet-feed';
import {rankBoughtTokens} from '@/lib/proof/active-wallets.mjs';
import {blockSampleCoverage} from '@/lib/proof/buyer-coverage.mjs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const headers = {'Cache-Control':'no-store'};
  try {
    const requested = new URL(request.url).searchParams.get('window');
    const sample = await readActiveWalletSample({ window: requested === 'h1' || requested === 'h24' ? requested : 'm5' });
    const ranked = rankBoughtTokens(sample.trades);
    return Response.json({...sample, buyerCoverage: blockSampleCoverage(sample, {ranked: ranked.length, shown: Math.min(20, ranked.length)})}, {headers});
  }
  catch (error) { return Response.json({error:error instanceof Error ? error.message : 'Sample unavailable'}, {status:503, headers}); }
}
