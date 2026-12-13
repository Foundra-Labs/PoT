import { decode58 } from './core.mjs';

export type TokenNetwork = 'solana' | 'bsc' | 'robinhood';

export function tokenImageAddress(network: TokenNetwork, value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  if (network === 'solana') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return;
    try { return decode58(value).length === 32 ? value : undefined; } catch { return; }
  }
  if ((network === 'bsc' || network === 'robinhood') && /^0x[0-9a-f]{40}$/i.test(value)) return value.toLowerCase();
}

export function tokenIconUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port) return;
    if (url.protocol === 'ipfs:') {
      const path = url.hostname === 'ipfs' ? url.pathname.slice(1) : url.hostname + url.pathname;
      if (/^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,100})(?:\/|$)/.test(path)) {
        const gateway = new URL('https://ipfs.io/ipfs/' + path);
        if (gateway.pathname.startsWith('/ipfs/')) return gateway.href;
      }
      return;
    }
    if (url.protocol === 'ar:' && /^[A-Za-z0-9_-]{43}$/.test(url.hostname)) {
      return 'https://arweave.net/' + url.hostname + url.pathname;
    }
    if (url.protocol !== 'https:') return;
    const knownPlaceholder = /(?:^|\.)(geckoterminal\.com|coingecko\.com)$/.test(url.hostname) &&
      /\/(?:missing|placeholder|no[_-]?image)\.(?:png|svg|webp)$/i.test(url.pathname);
    if (!knownPlaceholder) return url.href;
  } catch {
    return;
  }
}

export function tokenIconUrls(...values: unknown[]): string[] {
  return [...new Set(values.flatMap(value => {
    const url = tokenIconUrl(value);
    return url ? [url] : [];
  }))];
}
