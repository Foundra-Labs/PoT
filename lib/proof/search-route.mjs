import { identityQuery } from './identity.mjs';
import { lookupLink } from './lookup-input.mjs';

const clip = value => encodeURIComponent(value.slice(0, 200));

/** Every non-empty search lands on a page. An empty box stays put with a message. */
export function searchRoute(input) {
  const value = String(input ?? '').trim();
  if (!value) return { kind: 'empty', href: null, message: 'Paste a token, wallet, or @handle.' };
  const link = lookupLink(value);
  if (link?.type === 'mint') return { kind: 'token', href: '/?case=token&address=' + link.value };
  if (link?.type === 'account') return { kind: 'wallet', href: '/?case=wallet&address=' + link.value };
  if (link?.type === 'pool') return { kind: 'pool', href: '/?view=terminal&pair=' + link.value };
  if (link?.type === 'profile') return { kind: 'handle', href: '/?view=terminal&q=' + clip(link.value) };
  if (link?.type === 'unsupported') {
    return { kind: 'unsupported', href: '/?view=terminal&q=' + clip(value), message: 'That link is not a Solana token, wallet, or pool.' };
  }
  const id = identityQuery(value);
  if (id?.type === 'address') return { kind: 'address', href: '/?view=terminal&detect=' + id.value };
  if (id?.type === 'handle') return { kind: 'handle', href: '/?view=terminal&q=' + clip('@' + id.value) };
  if (value.startsWith('$')) return { kind: 'ticker', href: '/?view=terminal&q=' + clip(value) };
  if (id?.type === 'name') return { kind: 'name', href: '/?view=terminal&q=' + clip(value) };
  return { kind: 'unknown', href: '/?view=terminal&q=' + clip(value), message: 'No token or wallet matched that text.' };
}
