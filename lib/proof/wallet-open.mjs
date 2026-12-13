// Where a sign-in button goes when this page has no Solana provider.
export const PHANTOM_DOWNLOAD = 'https://phantom.com/download';
export const OPENS_IN_PHANTOM = 'Opens in Phantom';
export const NO_WALLET_NOTE = "Open this page in your wallet app's browser.";

export function signInPageUrl(location) {
  const origin = typeof location?.origin === 'string' ? location.origin : '';
  const path = typeof location?.pathname === 'string' && location.pathname ? location.pathname : '/';
  return origin + path;
}

/** Phone or tablet. A desktop trackpad is not enough. */
export function isMobileClient(navigator, matchMedia) {
  const ua = typeof navigator?.userAgent === 'string' ? navigator.userAgent : '';
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  if (!(Number(navigator?.maxTouchPoints) > 0) || typeof matchMedia !== 'function') return false;
  return matchMedia('(pointer: coarse)')?.matches === true;
}

function browse(base, pageUrl, origin) {
  return base + encodeURIComponent(pageUrl) + '?ref=' + encodeURIComponent(origin);
}

/** Phantom browse link for a page that already includes its query, such as /account?link=. */
export function phantomBrowseUrl(pageUrl, origin) {
  return browse('https://phantom.com/ul/browse/', pageUrl, origin);
}

export function noProviderPlan({ mobile, pageUrl, origin }) {
  const phantom = mobile
    ? { href: browse('https://phantom.com/ul/browse/', pageUrl, origin), target: '_self', rel: '', label: OPENS_IN_PHANTOM }
    : { href: PHANTOM_DOWNLOAD, target: '_blank', rel: 'noopener', label: OPENS_IN_PHANTOM };
  return {
    phantom,
    wallets: [
      { name: 'Solflare', href: browse('https://solflare.com/ul/v1/browse/', pageUrl, origin) },
      { name: 'Backpack', href: browse('https://backpack.app/ul/v1/browse/', pageUrl, origin) },
    ],
    note: NO_WALLET_NOTE,
  };
}

// Keep handoffs behind a user-selected link. Linking to X has a short-lived,
// purpose-specific token, and its existing mobile handoff is Phantom only.
export function signInBrowserLinks({ location, mobile, wallets, link = '' }) {
  if (!mobile || wallets.some(row => !['Mobile Wallet Adapter', 'Remote Mobile Wallet Adapter'].includes(row.name))) return [];
  if (link && !/^[0-9a-f]{64}$/.test(link)) return [];
  const origin = location.origin;
  const pageUrl = link ? origin + '/account?link=' + link : signInPageUrl(location);
  const plan = noProviderPlan({ mobile, origin, pageUrl });
  return [{ name: 'Phantom', href: plan.phantom.href }, ...(link ? [] : plan.wallets)];
}
