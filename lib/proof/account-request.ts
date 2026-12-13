import { cookies, headers } from 'next/headers';
import { env } from 'cloudflare:workers';
import { accountMe } from './account-me.mjs';
import { transactionOrigin } from './site-origins.mjs';

/** Membership for a server page. No profile is created when the cookie is missing or stale. */
export async function loadAccountMe() {
  const jar = await cookies();
  const token = jar.get('pot_session')?.value || '';
  if (!token) return { signedIn: false as const };
  const incoming = await headers();
  const ip = incoming.get('cf-connecting-ip') || '';
  const request = new Request(transactionOrigin(env) + '/account', {
    headers: {
      cookie: 'pot_session=' + token,
      ...(ip ? { 'cf-connecting-ip': ip } : {}),
    },
  });
  return accountMe(request, env);
}
