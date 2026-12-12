import { env } from 'cloudflare:workers';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { xCredentials } from '@/lib/proof/x-auth.mjs';
import {
  botAuthorizeUrl, botConnectReady, botNotFound, brandSessionAllowed, pkceS256, randomVerifier, saveBotOauthState,
} from '@/lib/proof/x-bot-connect.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!await brandSessionAllowed(request, env)) return botNotFound();
  if (!botConnectReady(env)) return botNotFound();
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'x-bot-connect', 10, Date.now(), 60_000, env);
    const state = randomVerifier();
    const verifier = randomVerifier();
    const challenge = await pkceS256(verifier);
    if (!challenge || !await saveBotOauthState(store, state, verifier)) return botNotFound();
    return new Response(null, {
      status: 302,
      headers: {
        Location: botAuthorizeUrl({ clientId: xCredentials(env)?.id || '', state, challenge }),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    });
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
