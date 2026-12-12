import { env } from 'cloudflare:workers';
import { settings, getStore } from '@/lib/proof/runtime';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';
import { solanaBytes } from '@/lib/proof/evidence-packet.mjs';
import { coinGeckoCredentials } from '@/lib/proof/gecko-transport.mjs';
import { discoverEarlyPools } from '@/lib/proof/coingecko-onchain.mjs';
import { EARLY_CACHE_KEY, mintInfoFromAccount, prepareEarlyPools, readEarlyCache, rememberEarly, selectEarlyPicks } from '@/lib/proof/early-scanner.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, max-age=60' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

export async function GET() {
  const now = Date.now();
  let saved = null;
  try { saved = await getStore().getState(EARLY_CACHE_KEY); } catch { saved = null; }
  const cached = readEarlyCache(now, saved);
  if (cached) return json(cached);
  let pools: { mint: string; pool: string; symbol: string; name: string; ageSeconds: number; liquidity: number | null }[] = [];
  let poolsRead = true;
  let attribution: string | null = null;
  try {
    const discovered = await discoverEarlyPools(coinGeckoCredentials(env), (url: URL, init?: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }), Date.now() / 1000);
    attribution = discovered.attribution;
    pools = discovered.pools.filter(pool => solanaBytes(pool.mint, 32) && solanaBytes(pool.pool, 32));
    poolsRead = discovered.attempts.some(row => row.ok);
  } catch { poolsRead = false; }
  const candidates = prepareEarlyPools(pools);
  const accounts: Record<string, ReturnType<typeof mintInfoFromAccount>> = {};
  if (poolsRead && candidates.length) {
    const rpcUrl = settings().rpcUrl;
    await Promise.all(candidates.map(async (pool: { mint: string }) => {
      try {
        const account = await readRpc('getAccountInfo', [pool.mint, { encoding: 'jsonParsed', commitment: 'finalized' }], { endpoints: mainnetReadEndpoints('getAccountInfo', rpcUrl), timeoutMs: 8000 });
        accounts[pool.mint] = mintInfoFromAccount(account);
      } catch { accounts[pool.mint] = { ok: false, read: 'getAccountInfo' }; }
    }));
  }
  const body = { ...selectEarlyPicks(poolsRead ? pools : [], accounts, { poolsRead }), attribution };
  const entry = rememberEarly(body, now);
  try { await getStore().putState(EARLY_CACHE_KEY, entry); } catch { /* The response is still served. The next request fills the shared cache. */ }
  return json(body);
}
