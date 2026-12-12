import { scanRoleFunding } from './engine.mjs';
import { isMintAddress } from './mint-quick-check.mjs';

/** Same window the exact-pool price cache uses. */
export const CREATOR_FUNDING_TTL_MS = 60_000;
export const CREATOR_FUNDING_MAX_CALLS = 6;

const cache = new Map();

export function clearCreatorFundingCache() {
  cache.clear();
}

function present(result) {
  const funders = (result?.funders || []).filter(row => isMintAddress(row?.source) && typeof row.signature === 'string' && row.href && row.account).slice(0, 4);
  const priorMints = (result?.priorMints || []).filter(row => isMintAddress(row?.mint) && row.href && row.tx).slice(0, 4);
  if (!funders.length && !priorMints.length) return { status: 'none' };
  return { status: 'ok', funders, priorMints, calls: result.calls };
}

/**
 * Cached creator funder and prior mints. A failed read is not cached.
 * @param {{ store?: object, rpc: Function, tx: { launch?: { mint?: string, creator?: string }, payer?: string, time?: string }, now?: () => number }} input
 */
export async function readPublicCreatorFunding({ store, rpc, tx, now = Date.now } = {}) {
  if (!isMintAddress(tx?.launch?.mint) || !tx?.time) return null;
  const clock = typeof now === 'function' ? now : () => now;
  const key = tx.launch.mint + ':' + (tx.launch.creator || '') + ':' + tx.time;
  const at = clock();
  const hit = cache.get(key);
  if (hit && at >= hit.at && at - hit.at < CREATOR_FUNDING_TTL_MS) return hit.value;
  try {
    const result = await scanRoleFunding(store, rpc, tx, { persist: false, maxCalls: CREATOR_FUNDING_MAX_CALLS });
    const value = present(result);
    if (value.status === 'ok' || value.status === 'none') {
      cache.set(key, { at, value });
      if (cache.size > 128) cache.delete(cache.keys().next().value);
    }
    return value;
  } catch {
    return { status: 'unavailable', reason: 'source unavailable' };
  }
}
