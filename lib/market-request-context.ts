import { AsyncLocalStorage } from 'node:async_hooks';
import { EvidenceStore } from './proof/store.mjs';
import { setMarketSnapshotStore } from './proof/shared-market-snapshot.mjs';
import { coinGeckoCredentials, setMarketCredentials, setMarketTaskRetainer, setUpstreamLaneResolver, upstreamLaneForUrl } from './proof/gecko-transport.mjs';

type MarketRequestContext = Pick<ExecutionContext, 'waitUntil'> & { env: Cloudflare.Env };
const requests = new AsyncLocalStorage<MarketRequestContext>();
const lanes = new AsyncLocalStorage<string>();
setUpstreamLaneResolver(() => lanes.getStore() || 'nonCore');

/** Tests and the worker use this so a read is charged to health, core, or everything else. */
export function withUpstreamLane<T>(lane: string, run: () => T): T {
  return lanes.run(lane, run);
}

// The callback is static. Its context is looked up when the originating request
// creates a job, so another visitor can never replace the owning request's ctx.
setMarketTaskRetainer(task => {
  requests.getStore()?.waitUntil(task.catch(() => undefined));
});

setMarketSnapshotStore(() => {const db=requests.getStore()?.env.DB;return db?new EvidenceStore(db):undefined;});
setMarketCredentials(() => coinGeckoCredentials(requests.getStore()?.env));
export function runWithMarketRequestContext<T>(ctx: Pick<ExecutionContext, 'waitUntil'>, run: () => T, env: Cloudflare.Env = {}, request?: Request): T {
  const lane = request ? upstreamLaneForUrl(request.url) : 'nonCore';
  return requests.run({waitUntil:ctx.waitUntil.bind(ctx),env}, () => withUpstreamLane(lane, run));
}
