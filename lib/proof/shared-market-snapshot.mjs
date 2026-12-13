import { noteCacheAge } from './cache-age.mjs';
import { ProviderRateLimitError, retainMarketTask } from './gecko-transport.mjs';

export const previewMaxAge = 600;
const refreshAge = 60;
const feeds = new Map();
let resolveStore = () => undefined;
export function setMarketSnapshotStore(resolve) { resolveStore = resolve; }

export class MarketRefreshInProgress extends Error {
  constructor() { super('The next market snapshot is already being refreshed. Try again in a few seconds.'); }
}
export class MarketCoverageUnavailable extends Error {
  constructor() { super('The responding market sources did not return enough pool data to check this sample.'); }
}

/** One short-lived provider observation shared by hub, ranked scans and Daily Deep. */
export async function sharedMarketSnapshot(network, load, store = resolveStore(), clock = Date.now) {
  if (!store || network !== 'solana') return load();
  const key = 'scanner-market:v1:' + network;
  const now = () => Math.floor(clock() / 1000);
  const fresh = (entry, maxAge=refreshAge) => entry?.network === network && Array.isArray(entry.tokens) &&
    Number.isSafeInteger(entry.checkedAt) && now() >= entry.checkedAt && now() - entry.checkedAt <= maxAge;
  const state = async () => (await store.getState(key)) || {};
  async function read() {
    const local = feeds.get(network);
    if (fresh(local)) { noteCacheAge('market', local.checkedAt); return local; }
    let persisted;
    try { persisted = await state(); } catch { return load(); }
    if (fresh(persisted.feed)) { feeds.set(network, persisted.feed); noteCacheAge('market', persisted.feed.checkedAt); return persisted.feed; }
    if (persisted.retryUntil > now()) throw new ProviderRateLimitError(persisted.retryUntil - now());
    const owner = crypto.randomUUID();
    let acquired;
    try { acquired = await store.acquire(key, owner, 30); } catch { return load(); }
    if (!acquired) {
      for (let i=0;i<6;i++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        let current;
        try { current = await state(); } catch { break; }
        if (fresh(current.feed)) { noteCacheAge('market', current.feed.checkedAt); return current.feed; }
        if (current.retryUntil > now()) throw new ProviderRateLimitError(current.retryUntil - now());
      }
      throw new MarketRefreshInProgress();
    }
    try {
      // Another isolate may have published between this request's initial read and lease acquisition.
      let latest;
      try { latest = await state(); } catch { latest = persisted; }
      if (fresh(latest.feed)) { noteCacheAge('market', latest.feed.checkedAt); return latest.feed; }
      if (latest.retryUntil > now()) throw new ProviderRateLimitError(latest.retryUntil - now());
      const next = await load();
      if (!fresh(next)) throw new MarketCoverageUnavailable();
      if (next.partial && !next.tokens.length) throw new MarketCoverageUnavailable();
      feeds.set(network, next);
      noteCacheAge('market', next.checkedAt);
      try { await store.putState(key,{feed:next}); } catch { /* A storage outage must not erase current data. */ }
      return next;
    } catch (error) {
      if (error instanceof ProviderRateLimitError && !((persisted.retryUntil??0) > now())) {
        const retryUntil = now() + error.retryAfterSeconds;
        if (Number.isSafeInteger(retryUntil)) try {
          await store.putState(key,{...(fresh(persisted.feed,previewMaxAge)?{feed:persisted.feed}:{}),retryUntil});
        } catch {}
      }
      throw error;
    } finally { try { await store.release(key, owner); } catch {} }
  }
  const job = read();
  retainMarketTask(job);
  return job;
}

/** Never call this from a paid scan. The caller must apply the free-field projection. */
export async function lastKnownMarketSnapshot(network, store=resolveStore(), clock=Date.now) {
  try {
    const persisted=await store?.getState('scanner-market:v1:'+network), feed=persisted?.feed;
    const age=Math.floor(clock()/1000)-feed?.checkedAt;
    return feed?.network===network && Number.isFinite(age) && age>=0 && age<=previewMaxAge &&
      Array.isArray(feed.tokens) && feed.tokens.length ? feed : null;
  } catch { return null; }
}
