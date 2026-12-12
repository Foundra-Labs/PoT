import { fetchLaunchpadFeed } from '@/lib/proof/launchpad-feed.mjs';
import { retainMarketTask } from '@/lib/proof/gecko-transport.mjs';

export const dynamic = 'force-dynamic';

let cached: Awaited<ReturnType<typeof fetchLaunchpadFeed>> | undefined;
let loadingFeed: ReturnType<typeof fetchLaunchpadFeed> | undefined;
let expiresAt = 0;

export async function GET() {
  let feed = cached;
  if (!feed || expiresAt <= Date.now()) {
    if (!loadingFeed) {
      // Share only the parsed feed; every request creates its own response body.
      loadingFeed = fetchLaunchpadFeed().then(value => {
        cached = value;
        expiresAt = Date.now() + (value.rows.length ? 60_000 : 10_000);
        return value;
      }).finally(() => { loadingFeed = undefined; });
      retainMarketTask(loadingFeed);
    }
    feed = await loadingFeed;
  }
  return Response.json(feed, {
    headers: { 'Cache-Control': 'public, max-age=' + Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)) },
  });
}
