import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { handleQueueReply } from '@/lib/proof/support-queue.mjs';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    return await handleQueueReply(request, id, { store: getStore(), env });
  } catch {
    return Response.json({ error: 'Support is temporarily unavailable.' }, {
      status: 503,
      headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  }
}
