import { env } from 'cloudflare:workers';
import { getStore, settings } from '@/lib/proof/runtime';
import { createQuickMintReadCache, isMintAddress, quickMintCheck, readUntilMintAccount } from '@/lib/proof/mint-quick-check.mjs';
import { isPublicAlpha } from '@/lib/proof/public-alpha.mjs';
import { storedFactsKey } from '@/lib/proof/explain-packet.mjs';
import { enforceMarketAnalystDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { readPublicMint } from '@/lib/proof/public-mint-read.mjs';
import { loadHolderMap } from '@/lib/proof/holder-map.mjs';
import { loadHolderExclusions } from '@/lib/proof/holder-sample.mjs';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const readAlphaCache = createQuickMintReadCache();

export async function GET(request: Request) {
  const mint = new URL(request.url).searchParams.get('mint') ?? '';
  if (!isMintAddress(mint)) return Response.json({ kind: 'invalid' }, { status: 400, headers });
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'mint-quick-check', 6, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'mint-quick-check-day', ipDailyLimits['mint-quick-check-day'], Date.now(), 86_400_000, env);
    const alpha = isPublicAlpha(env);
    const { rpcUrl, dedicatedRpc } = settings();
    const read = () => {
      // The public Solana endpoint does not serve largest-account reads reliably.
      // Do not make the useful mint answer wait on an optional, unsupported lookup.
      const signal = alpha ? AbortSignal.timeout(5200) : AbortSignal.any([request.signal, AbortSignal.timeout(6000)]);
      const readMethod = (method: string, params: unknown[]) => {
        // Give the dedicated holder index more time, without repeating a slow
        // query on a public endpoint that heavily limits this method.
        const alphaHolders = alpha && method === 'getTokenLargestAccounts';
        const endpoints = alphaHolders ? [rpcUrl]
          : alpha && !dedicatedRpc ? ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com']
          : mainnetReadEndpoints(method, rpcUrl);
        const timeoutMs = alphaHolders ? 4100 : alpha ? 2400 : 3200;
        const readOne = (endpoint: string) => readRpc(method, params, {
          endpoints: [endpoint], signal, maxAttempts: 1, timeoutMs,
        });
        if (method === 'getAccountInfo' && endpoints.length > 1) return readUntilMintAccount(endpoints, readOne);
        return readRpc(method, params, { endpoints, signal, maxAttempts: 1, timeoutMs });
      };
      return quickMintCheck(mint, readMethod, Date.now, {
        includeHolders: !alpha || dedicatedRpc,
        signal,
        classifyHolders: (addresses: string[], holderSlot: number) => loadHolderExclusions(readMethod, mint, addresses, holderSlot),
        holderFallback: fallbackSignal => loadHolderMap(mint, {
          store,
          credentials: { pro: env.POT_COINGECKO_PRO_KEY, demo: env.POT_COINGECKO_DEMO_KEY },
          fetchImpl: fetch,
          signal: fallbackSignal,
          reservePro: (signal?: AbortSignal) => {
            if (signal?.aborted) {
              const error = new Error('timed out');
              error.name = 'AbortError';
              throw error;
            }
            return enforceMarketAnalystDailyRate(store);
          },
          read: (method: string, params: unknown[]) => readRpc(method, params, {
            endpoints: mainnetReadEndpoints(method, rpcUrl),
            signal: fallbackSignal, timeoutMs: 1000, maxAttempts: 1,
          }),
        }),
      });
    };
    const result = alpha ? await readAlphaCache(mint, () => readPublicMint(store, mint, read)) : await read();
    if (!alpha && result.kind === 'checked') {
      try { await store.putState(storedFactsKey(mint), { mint, checkedAt: result.checkedAt, facts: result.facts }); }
      catch { /* The check still returns. Explain falls back when this row is missing. */ }
    }
    if (result.kind === 'busy') return Response.json(result, { status: 503, headers: { ...headers, 'Retry-After': '2' } });
    return Response.json(result, { status: result.kind === 'unavailable' ? 503 : 200, headers });
  } catch (error) {
    const limited = (error as { status?: number })?.status === 429;
    const retryMinutes = (error as { retryMinutes?: number })?.retryMinutes;
    if (!limited) console.warn('Mint quick check failed before returning an observation.');
    return Response.json(limited ? { kind: 'limited', retryMinutes: retryMinutes || 1 } : { kind: 'unavailable' }, {
      status: limited ? 429 : 503,
      headers: limited ? { ...headers, 'Retry-After': String((retryMinutes || 1) * 60) } : headers,
    });
  }
}
