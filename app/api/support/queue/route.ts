import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { handleQueueGet, handleQueuePost } from '@/lib/proof/support-queue.mjs';

export const dynamic = 'force-dynamic';

const unavailable = () => Response.json({ error: 'Support is temporarily unavailable.' }, {
  status: 503,
  headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});

export async function GET(request: Request) {
  try { return await handleQueueGet(request, { store: getStore(), env }); }
  catch { return unavailable(); }
}

export async function POST(request: Request) {
  try { return await handleQueuePost(request, { store: getStore(), env }); }
  catch { return unavailable(); }
}
