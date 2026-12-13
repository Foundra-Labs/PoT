import { receivingWallet } from './chain-plan.mjs';
import { runTick } from './engine.mjs';
import { readRpc } from './rpc-transport.mjs';
import { EvidenceStore } from './store.mjs';

/** @param {{ env: Cloudflare.Env, resolveRpc: () => Promise<string | null>, fetcher?: typeof fetch, nowSeconds?: number }} options */
export async function runScheduledIndex({ env, resolveRpc, fetcher = fetch, nowSeconds }) {
  if (env?.POT_DEMO === '1' || env?.POT_STAGING_GATE !== '1' || env.POT_NETWORK_DISCOVERY !== '1') {
    return { status: 'off' };
  }
  if (!env.DB) throw new Error('The launch index needs the private D1 binding.');

  const rpcUrl = await resolveRpc();
  if (!rpcUrl) throw new Error('The launch index needs a dedicated Solana RPC.');

  return runTick({
    store: new EvidenceStore(env.DB),
    rpc: (method, params) => readRpc(method, params, { endpoints: [rpcUrl], fetcher, maxAttempts: 1, timeoutMs: 5000 }),
    config: {
      dedicatedRpc: true,
      pumpCreateDiscovery: true,
      mode: env.POT_MODE,
      receivingWallet: receivingWallet(env),
      monthlyBudgetLamports: env.POT_MONTHLY_BUDGET_LAMPORTS || '0',
    },
    nowSeconds,
  });
}
