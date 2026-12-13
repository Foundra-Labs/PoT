import { httpsOrigin, PRODUCTION_ORIGIN, STAGING_ORIGIN } from './site-origins.mjs';

const production = PRODUCTION_ORIGIN;
let configuredStaging = STAGING_ORIGIN;

/** Tests can point browse links at another https staging origin. The default is STAGING_ORIGIN. */
export function configureBrowseOrigins({ staging = STAGING_ORIGIN } = {}) {
  const next = httpsOrigin(staging);
  configuredStaging = next && next !== production ? next : '';
}

export function stagingOrigin(value) {
  const next = httpsOrigin(value);
  return next && next !== production ? next : '';
}

function knownStaging(pageOrigin, scope = globalThis) {
  if (pageOrigin && pageOrigin === configuredStaging) return configuredStaging;
  const marked = scope?.document?.documentElement?.getAttribute?.('data-staging') === '1';
  const live = stagingOrigin(scope?.location?.origin || '');
  return marked && live && pageOrigin === live ? live : '';
}
const routeKeys = ['view', 'case', 'address', 'wallet', 'mint', 'network', 'pool', 'tab', 'review', 'tools', 'scan', 'test', 'saved', 'snapshot'];

function routeParams(search) {
  const input = new URLSearchParams(search), result = new URLSearchParams();
  for (const key of routeKeys) {
    const value = input.get(key);
    if (value && /^[a-zA-Z0-9_-]{1,100}$/.test(value)) result.set(key, value);
  }
  const allowed = {
    window:/^(?:m5|h1|h24)$/, proof:/^[a-f0-9]{64}$/,
    trail:/^(?:atlas|exit)$/, shelf:/^(?:guest|wallet|legacy)$/
  };
  for (const [key,pattern] of Object.entries(allowed)) {
    const value=input.get(key);
    if (value && pattern.test(value)) result.set(key,value);
  }
  return result;
}

// An unknown preview continues to hand off to production. A known staging
// origin must stay on staging, and only allowed workspace navigation is copied.
export function phantomBrowse(view, search = '', origin = '', plan = '') {
  const target = origin === production ? production : knownStaging(origin) || production;
  const page = new URL('/', target);
  page.search = routeParams(search).toString();
  page.searchParams.set('view', view);
  const safePlan = value => value === 'single' || value === 'monthly';
  const input = new URLSearchParams(search);
  if (view === 'credits') {
    const selection = plan || input.get('plan');
    if (safePlan(selection)) page.searchParams.set('plan', selection);
  }
  if (view === 'account') {
    if(input.get('connect')==='1')page.searchParams.set('connect','1');
    const next = input.get('next');
    if (next?.startsWith('?') && next.length <= 1200) {
      const route = routeParams(next);
      const selection = new URLSearchParams(next).get('plan');
      if (route.get('view') === 'credits' && safePlan(selection)) route.set('plan', selection);
      if (route.size) page.searchParams.set('next', '?' + route.toString());
    }
  }
  return {
    address: page.href,
    href: 'https://phantom.com/ul/browse/' + encodeURIComponent(page.href) + '?ref=' + encodeURIComponent(target),
  };
}

function safeBrowsePage(href) {
  let page;
  try { page = new URL(href); } catch { return null; }
  const origin = page.origin === production || knownStaging(page.origin) ? page.origin : production;
  const publicPages = ['/wallet', '/account', '/pricing', '/scanner'];
  const safe = new URL(page.origin === origin && publicPages.includes(page.pathname) ? page.pathname : '/', origin);
  const params = page.origin === origin ? routeParams(page.search) : new URLSearchParams();
  const plan = page.origin === origin ? page.searchParams.get('plan') : '';
  if (plan === 'single' || plan === 'monthly') params.set('plan', plan);
  safe.search = params.toString();
  return safe;
}

// Deep links that open this page in a wallet's in-app browser. Unknown origins
// and private query values are not copied into the wallet URL.
export function walletBrowserLinks(href) {
  const safe = safeBrowsePage(href);
  if (!safe) return [];
  const address = safe.href;
  const ref = encodeURIComponent(safe.origin);
  const encoded = encodeURIComponent(address);
  return [
    { name: 'Phantom', href: 'https://phantom.com/ul/browse/' + encoded + '?ref=' + ref, address },
    { name: 'Solflare', href: 'https://solflare.com/ul/v1/browse/' + encoded + '?ref=' + ref, address },
    { name: 'Backpack', href: 'https://backpack.app/ul/v1/browse/' + encoded + '?ref=' + ref, address },
  ];
}

// Fallback only when no Wallet Standard provider is injected. The page address
// is the same safe route used by every wallet browser link.
export function walletBrowseLinks(view, search = '', origin = '', plan = '') {
  return walletBrowserLinks(phantomBrowse(view, search, origin, plan).address);
}
