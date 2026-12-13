import { newlyBonded, recoverSolanaMarkets } from '@/lib/proof/newly-bonded';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { visibleBondFeed } from '@/lib/proof/newly-bonded-visibility.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  try {
    const [feed, access] = await Promise.all([
      newlyBonded(),
      workspaceEntitlement(request).catch(() => null),
    ]);
    const visible = visibleBondFeed(feed, access);
    const recovered = await recoverSolanaMarkets(visible, request.signal);
    return Response.json(visibleBondFeed(recovered, access), { headers });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499, headers });
    console.warn('Newly Bonded feed refresh failed:', error instanceof Error ? error.message : 'Unknown error');
    return Response.json({ error: 'The bonding feed is temporarily unavailable.' }, { status: 503, headers });
  }
}
