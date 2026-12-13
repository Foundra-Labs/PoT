import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { sha256 } from '@/lib/proof/store.mjs';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import { issueXSession } from '@/lib/proof/x-sign-in-finish.mjs';
import {
  clearConfirmCookie, consumeConfirm, htmlNotFound, loginRedirect, notConfigured, readConfirmId, xCredentials,
} from '@/lib/proof/x-auth.mjs';

export const dynamic = 'force-dynamic';

function originDenied() {
  return new Response('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Not found</title></head><body><p>Not found</p></body></html>', {
    status: 403,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function home(origin: string) {
  return new Response(null, {
    status: 303,
    headers: {
      Location: origin + '/',
      'Cache-Control': 'no-store',
      'Set-Cookie': clearConfirmCookie(),
    },
  });
}

export async function POST(request: Request) {
  if (!xCredentials(env)) return notConfigured();
  const origin = transactionOrigin(env);
  if (request.headers.get('origin') !== origin) return originDenied();
  const pendingId = readConfirmId(request);
  if (!pendingId) return htmlNotFound();
  let cancel = false;
  try { cancel = (await request.formData()).get('cancel') === '1'; } catch { cancel = false; }
  const store = getStore();
  if (cancel) {
    await store.run('DELETE FROM system_state WHERE key=?', 'x-pending:' + await sha256(pendingId));
    return home(origin);
  }
  const user = await consumeConfirm(store, pendingId);
  if (!user) {
    console.error('x-signin:state_invalid');
    return loginRedirect({ failed: true, origin, cookies: [clearConfirmCookie()] });
  }
  try {
    return await issueXSession(request, store, user, origin);
  } catch {
    console.error('x-signin:session_store_failed');
    return loginRedirect({ failed: true, origin, cookies: [clearConfirmCookie()] });
  }
}

export function GET() {
  return htmlNotFound();
}
