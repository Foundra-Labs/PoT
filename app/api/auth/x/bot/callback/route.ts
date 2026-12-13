import { env } from 'cloudflare:workers';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { botConnectReady, botNotFound, finishBotConnect } from '@/lib/proof/x-bot-connect.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!botConnectReady(env)) return botNotFound();
  const url = new URL(request.url);
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  if (url.searchParams.get('error') || code.length < 8 || code.length > 512 || /[\s\u0000-\u001f]/.test(code)) return botNotFound();
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'x-bot-callback', 30, Date.now(), 60_000, env);
    return await finishBotConnect({ store, env, code, state });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 429) return new Response('Too many attempts. Wait a minute and try again.', {
      status: 429, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=UTF-8' },
    });
    return botNotFound();
  }
}

export function POST() {
  return botNotFound();
}
