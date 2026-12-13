import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { getStore, settings } from '@/lib/proof/runtime';
import { tokenScanner } from '@/lib/proof/token-scanner';
import { coinGeckoCredentials } from '@/lib/proof/gecko-transport.mjs';
import { discoverEarlyPools } from '@/lib/proof/coingecko-onchain.mjs';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';
import { solanaBytes } from '@/lib/proof/evidence-packet.mjs';
import { mintInfoFromAccount, prepareEarlyPools } from '@/lib/proof/early-scanner.mjs';
import { SCANNER_ATTRIBUTION, SCANNER_CACHE_MS, annotateMoverVerdicts, healthyEarlyRows, scannerAttribution, scannerStatus, topMoverRows } from '@/lib/proof/pro-scanner.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, max-age=60' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

const memory = new Map<string, { body: unknown; expires: number }>();

async function cached(key: string, load: () => Promise<unknown>) {
  const now = Date.now();
  const hit = memory.get(key);
  if (hit && hit.expires > now) return hit.body;
  try {
    const saved = await getStore().getState(key);
    if (saved && saved.expires > now && saved.body) {
      memory.set(key, saved);
      return saved.body;
    }
  } catch { /* The next read fills the shared cache. */ }
  const body = await load();
  const entry = { body, expires: now + SCANNER_CACHE_MS };
  memory.set(key, entry);
  try { await getStore().putState(key, entry); } catch { /* Served from this isolate until the next fill. */ }
  return body;
}

async function moverAccounts(mints: string[]) {
  const accounts: Record<string, ReturnType<typeof mintInfoFromAccount>> = {};
  if (!mints.length) return accounts;
  const rpcUrl = settings().rpcUrl;
  for (let index = 0; index < mints.length; index += 100) {
    const slice = mints.slice(index, index + 100);
    try {
      const result = await readRpc('getMultipleAccounts', [slice, { encoding: 'jsonParsed', commitment: 'finalized' }], {
        endpoints: mainnetReadEndpoints('getMultipleAccounts', rpcUrl), timeoutMs: 8000,
      });
      slice.forEach((mint, mintIndex) => {
        const value = result?.value?.[mintIndex] ?? null;
        accounts[mint] = mintInfoFromAccount({ context: result?.context, value });
      });
    } catch {
      for (const mint of slice) accounts[mint] = { ok: false, read: 'getMultipleAccounts' };
    }
  }
  return accounts;
}

async function movers() {
  const feed = await tokenScanner('solana', AbortSignal.timeout(8000));
  const rows = topMoverRows(feed);
  const accounts = await moverAccounts(rows.map(row => row.mint).filter(mint => typeof mint === 'string'));
  return { tab: 'movers', rows: annotateMoverVerdicts(rows, accounts), attribution: scannerAttribution(feed), asOf: feed.checkedAt };
}

async function early() {
  const discoveredAt = Date.now() / 1000;
  const discovered = await discoverEarlyPools(
    coinGeckoCredentials(env),
    (url: URL, init?: RequestInit) => fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(8000) }),
    discoveredAt,
  );
  if (!discovered.attempts?.some(r => r.ok)) throw new Error('early-discovery');
  const pools = (discovered.pools || []).filter(pool => solanaBytes(pool.mint, 32) && solanaBytes(pool.pool, 32));
  const candidates = prepareEarlyPools(pools);
  const accounts: Record<string, ReturnType<typeof mintInfoFromAccount>> = {};
  if (candidates.length) {
    const rpcUrl = settings().rpcUrl;
    await Promise.all(candidates.map(async (pool: { mint: string }) => {
      try {
        const account = await readRpc('getAccountInfo', [pool.mint, { encoding: 'jsonParsed', commitment: 'finalized' }], { endpoints: mainnetReadEndpoints('getAccountInfo', rpcUrl), timeoutMs: 8000 });
        accounts[pool.mint] = mintInfoFromAccount(account);
      } catch { accounts[pool.mint] = { ok: false, read: 'getAccountInfo' }; }
    }));
    if (!Object.values(accounts).some(account => account?.ok === true)) throw new Error('early-discovery');
  }
  return { tab: 'early', rows: healthyEarlyRows(pools, accounts), attribution: SCANNER_ATTRIBUTION, asOf: discoveredAt };
}

export async function GET(request: Request) {
  const signed = await session(request).catch(() => null);
  const access = signed ? await workspaceEntitlement(request, signed) : { signedIn: false, basis: 'preview' as const };
  const status = scannerStatus(access);
  if (status === 401) return json({ error: 'Sign in required.' }, 401);
  if (status === 403) return json({ error: 'Scanner is a Pro feature.', href: '/pricing' }, 403);
  const tab = new URL(request.url).searchParams.get('tab') === 'early' ? 'early' : 'movers';
  try {
    const body = await cached('scanner-pro:' + tab, tab === 'early' ? early : movers);
    return json(body);
  } catch {
    return json({ error: tab === 'early' ? 'Early tokens could not be read.' : 'Movers could not be read.' }, 503);
  }
}

export function resetScannerCache() {
  memory.clear();
}
