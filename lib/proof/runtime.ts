import {env} from 'cloudflare:workers';
import {receivingWallet} from './chain-plan.mjs';
import {EvidenceStore} from './store.mjs';
export function getStore(){if(!env.DB)throw new Error('Persistent database is not bound.');return new EvidenceStore(env.DB);}
export function settings(){return{rpcUrl:env.POT_RPC_URL||'https://api.mainnet.solana.com',dedicatedRpc:Boolean(env.POT_RPC_URL),networkDiscovery:env.POT_NETWORK_DISCOVERY==='1',receivingWallet:receivingWallet(env),monthlyBudgetLamports:env.POT_MONTHLY_BUDGET_LAMPORTS||'0',mode:env.POT_MODE||'conserve',sourceUrl:env.POT_SOURCE_URL||''};}
/** Operational mutations belong to the current signed-in admin wallet only. */
export async function authorizeUpdate(request:Request) {
  try {
    if (request.method !== 'POST') return false;
    // Delay these imports because access/accounts also use the runtime store.
    const [{ sameOrigin }, { walletAdmin }] = await Promise.all([import('./access'), import('./accounts')]);
    sameOrigin(request);
    return await walletAdmin(request);
  } catch {
    // A missing/expired session, bad origin, or storage failure grants no access.
    return false;
  }
}
