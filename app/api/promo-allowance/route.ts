import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { session } from '@/lib/proof/access';
import { promoDay, promoEnabled, promoPayments, promoPerDay, promoRemainingText, promoView } from '@/lib/proof/promo-scans.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!promoEnabled(env)) return Response.json({ enabled: false }, { headers: { 'Cache-Control': 'private, no-store' } });
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const signed = await session(request).catch(() => null);
  let saved = null;
  try { saved = await getStore().getState('promo-health:v1'); } catch { saved = null; }
  const view = await promoView(saved, { day: promoDay(), ip, wallet: signed?.address || '', perDay: promoPerDay(env), payments: promoPayments(env), env });
  if (view.write) { try { await getStore().putState('promo-health:v1', view.state); } catch { /* The count is still shown. */ } }
  return Response.json({ enabled: true, remaining: view.remaining, text: promoRemainingText(view.remaining) }, { headers: { 'Cache-Control': 'private, no-store' } });
}
