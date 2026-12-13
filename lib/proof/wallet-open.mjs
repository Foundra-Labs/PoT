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

export function walletClickTarget(event) {
  const raw = event?.target;
  const el = raw && typeof raw.closest === 'function' ? raw : raw?.parentElement;
  if (!el || typeof el.closest !== 'function') return null;
  const button = el.closest('[data-wallet-sign]');
  return button || null;
}

export function bindWalletButtons(root, onClick) {
  root.querySelectorAll('[data-wallet-sign]').forEach(button => {
    button.addEventListener('click', onClick);
  });
}

/** One path for the header item and the account-page buttons. */
export async function runWalletClick(event, ctx) {
  if (event?.potWalletSign) return null;
  if (event) event.potWalletSign = true;
  const button = walletClickTarget(event);
  if (!button) return null;
  event.preventDefault?.();
  const mode = button.getAttribute('data-wallet-sign');
  const pageUrl = signInPageUrl(ctx.location);
  const origin = ctx.location.origin;
  const mobile = isMobileClient(ctx.navigator, ctx.matchMedia);
  if (mode === 'choose') {
    const wallets = ctx.standardWallets?.() || [];
    if (wallets.length) return { kind: 'providers', wallets };
    return { kind: 'links', ...noProviderPlan({ mobile, pageUrl, origin }) };
  }
  const provider = ctx.phantomProvider?.() || null;
  if (provider) {
    if (typeof provider.connect === 'function') await provider.connect();
    return { kind: 'provider', provider };
  }
  return { kind: 'phantom', ...noProviderPlan({ mobile, pageUrl, origin }).phantom };
}
