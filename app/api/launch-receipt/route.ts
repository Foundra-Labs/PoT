import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { validLaunchArchiveQuery, isPublicAlpha } from '@/lib/proof/public-alpha.mjs';
import { readLaunchArchive } from '@/lib/proof/launch-receipt-archive.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  if (!isPublicAlpha(env) || !validLaunchArchiveQuery(query)) return Response.json({ kind:'not-found' }, { status:404, headers });
  try {
    const receipt = await readLaunchArchive(getStore(),query.get('report'));
    return receipt ? Response.json(receipt,{ headers }) :
      Response.json({ kind:'not-found' }, { status:404, headers });
  } catch {
    return Response.json({ kind:'unavailable' }, { status:503, headers });
  }
}
