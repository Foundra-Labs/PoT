import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { handleHealth, healthHead } from '@/lib/proof/health-check.mjs';
import { noteHealthSnapshot } from '@/lib/proof/health-snapshot.mjs';
import { isPublicAlpha } from '@/lib/proof/public-alpha.mjs';

export const dynamic = 'force-dynamic';

const buckets = new Map();
const cache = { at: 0, body: null };

function headers(status: number) {
  return {
    'Cache-Control': status === 200 && !env.POT_HEALTH_TOKEN ? 'public, max-age=60' : 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
}

export async function GET(request: Request) {
  const result = await handleHealth(request, {
    env,
    store: getStore(),
    fetchImpl: fetch,
    now: () => Date.now(),
    buckets,
    cache,
    public: isPublicAlpha(env),
  });
  if (result.status === 200) noteHealthSnapshot(result.body?.status);
  const responseHeaders = new Headers(headers(result.status));
  if (result.status === 429) responseHeaders.set('Retry-After', '60');
  return Response.json(result.body, { status: result.status, headers: responseHeaders });
}

export function HEAD() {
  const result = healthHead();
  return new Response(result.body, { status: result.status, headers: headers(result.status) });
}
