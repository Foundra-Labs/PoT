import { tokenScanner } from '@/lib/proof/token-scanner';
import { marketPreview } from '@/lib/proof/ranked-scan.mjs';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { getStore } from '@/lib/proof/runtime';
import { env } from 'cloudflare:workers';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { ProviderRateLimitError } from '@/lib/proof/gecko-transport.mjs';
import { lastKnownMarketSnapshot, MarketCoverageUnavailable, MarketRefreshInProgress } from '@/lib/proof/shared-market-snapshot.mjs';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'private, no-store' };
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const network = params.get('network') ?? 'solana';
  if (network !== 'solana') return Response.json({ error: 'The live scanner supports Solana.' }, { status: 400, headers:noStore });
  const query = params.get('q')?.trim();
  const workspace = query !== undefined || params.get('mode') === 'workspace';
  if (query !== undefined && (query.length < 2 || query.length > 100)) {
    return Response.json({ error: 'Enter between 2 and 100 characters to search indexed tokens.' }, { status: 400, headers:noStore });
  }
  try {
    if (workspace) {
      const access = await workspaceEntitlement(request);
      if (!access.signedIn) return Response.json({error:'Sign in with your Solana wallet to view the market workspace.'},{status:401,headers:noStore});
      if (!access.tools) return Response.json({error:'The live market workspace requires an active Pro pass. Ranked reports can be unlocked separately with scan credits.'},{status:402,headers:noStore});
      if (query) await enforceRequestRate(getStore(),request,'market-workspace-search',12,env);
    }
    const feed = await tokenScanner(network,request.signal,query);
    return Response.json(workspace ? feed : marketPreview(feed,Date.now()/1000), { headers:noStore });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if ((error as {status?:number})?.status === 429)
      return Response.json({error:'Too many market searches. Try again in a minute.'},{status:429,headers:{...noStore,'Retry-After':'60'}});
    const retry = error instanceof ProviderRateLimitError ? error.retryAfterSeconds : error instanceof MarketRefreshInProgress ? 5 : undefined;
    if (!workspace) {
      const prior=await lastKnownMarketSnapshot(network);
      if (prior) {
        const preview=marketPreview(prior,prior.checkedAt);
        if(preview.tokens.length) return Response.json({...preview,previewStatus:'last-known',...(retry?{retryAfterSeconds:retry}:{})},{headers:noStore});
      }
    }
    if (retry) return Response.json({ error: error instanceof Error ? error.message : 'Market refresh in progress.' },
      {status:error instanceof ProviderRateLimitError?429:503,headers:{...noStore,'Retry-After':String(retry)}});
    if (!(error instanceof MarketCoverageUnavailable)) console.warn('Token scanner refresh failed:', error instanceof Error ? error.message : 'Unknown error');
    return Response.json({ error: 'Current market data is unavailable. This does not mean that there are no tokens.' },
      { status: 503, headers:noStore });
  }
}
