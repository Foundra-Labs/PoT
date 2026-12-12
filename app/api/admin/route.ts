import { searchPerformance } from '../../../lib/proof/search-console.mjs';
import { activityReport } from '../../../lib/proof/site-analytics.mjs';
import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { isOperatorWallet } from '@/lib/proof/account-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { receivingWallet, scanCheckoutConfig } from '@/lib/proof/chain-plan.mjs';
import { readLaunchIndexHealth } from '../../../lib/proof/launch-index-health.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
export async function GET(request: Request) {
  try {
    const signed = await session(request);
    if (!signed) return Response.json({ error: 'Sign in with the dev wallet to open the admin panel. The wallet signs a message, not a transaction.' }, { status: 401, headers });
    if (!isOperatorWallet(signed.address, env)) {
      return Response.json({ error: 'This wallet has member access. Select your dev wallet in your wallet app, then verify the new sign-in. Buying credits will not unlock the admin panel.' }, { status: 403, headers });
    }
    const store = getStore();
    const params=new URL(request.url).searchParams;
    if(params.get('tab')==='analytics'){
      const analytics=await activityReport(store,params);
      const search=await searchPerformance(env.POT_SEARCH_CONSOLE_SERVICE_ACCOUNT,analytics.days);
      return Response.json({admin:true,address:signed.address,analytics,search},{headers});
    }
    const samplingConfigured = env.POT_STAGING_GATE === '1' && env.POT_NETWORK_DISCOVERY === '1' && env.POT_DEMO !== '1';
    const [counts, indexer, rpc] = await Promise.all([
      store.first(`SELECT
        (SELECT COUNT(*) FROM system_state WHERE key >= 'account:profile:' AND key < 'account:profile;') accounts,
        (SELECT COUNT(*) FROM system_state WHERE key >= 'support-ticket:' AND key < 'support-ticket;' AND json_extract(value_json,'$.status')='open') supportOpen,
        (SELECT COUNT(*) FROM system_state WHERE key >= 'support-ticket:' AND key < 'support-ticket;' AND json_extract(value_json,'$.status')='investigating') supportInvestigating,
        (SELECT COUNT(*) FROM system_state WHERE key >= 'support-ticket:' AND key < 'support-ticket;' AND json_extract(value_json,'$.status')='resolved') supportResolved,
        (SELECT COUNT(*) FROM index_jobs WHERE status='pending') pending,
        (SELECT COUNT(*) FROM index_jobs WHERE status='failed') failed,
        (SELECT COUNT(*) FROM system_state WHERE key >= 'scan-invoice:' AND key < 'scan-invoice;') openInvoices`),
      readLaunchIndexHealth(store, { samplingConfigured }),
      store.getState('secret:helius-rpc'),
    ]);
    const checkout = scanCheckoutConfig({ treasury: receivingWallet(env), priceLamports: env.POT_SCAN_PRICE_LAMPORTS });
    return Response.json({ admin: true, address: signed.address, counts, latestRun: indexer.latestRun, indexer, checkout,
      connection: { dedicatedRpc: Boolean(env.POT_RPC_URL || rpc) }, generatedAt: new Date().toISOString() }, { headers });
  } catch { return Response.json({ error: 'Administration is temporarily unavailable. Try refreshing.' }, { status: 503, headers }); }
}
