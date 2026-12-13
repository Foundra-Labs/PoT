import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { STAGING_ORIGIN } from '../lib/proof/site-origins.mjs';
import {
  PHANTOM_DOWNLOAD, NO_WALLET_NOTE, isMobileClient, noProviderPlan, signInBrowserLinks, signInPageUrl,
} from '../lib/proof/wallet-open.mjs';

const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env = {}', shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const file = /\.(?:mjs|ts|tsx|js|css)$/.test(rest) ? rest : rest + '.ts';
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:mjs|ts|tsx|js|json|css)$/.test(specifier)
    && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { accountPageHtml, accountMenuHtml } = await import('../lib/proof/account-page.mjs');

const origin = 'https://proofoftouch.com';
const page = origin + '/account';

test('a mobile wallet opens the private account on staging', () => {
  const privatePage = STAGING_ORIGIN + '/account';
  const plan = noProviderPlan({ mobile: true, pageUrl: privatePage, origin: STAGING_ORIGIN });
  for (const link of [plan.phantom, ...plan.wallets]) {
    const target = new URL(link.href);
    assert.equal(target.searchParams.get('ref'), STAGING_ORIGIN);
    assert.ok(decodeURIComponent(target.pathname).endsWith(privatePage));
    assert.equal(link.href.includes(origin), false);
  }
});

function location(search = '', hash = '') {
  return { origin, pathname: '/account', search, hash };
}
test('a page URL drops the query and hash before a wallet deeplink', () => {
  const dirty = { origin, pathname: '/account', search: '?x_error=denied&code=secret', hash: '#purchases' };
  assert.equal(signInPageUrl(dirty), page);
  const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' };
  assert.equal(isMobileClient(iphone, () => ({ matches: false })), true);
  assert.equal(isMobileClient({ userAgent: 'Mozilla/5.0 Macintosh', maxTouchPoints: 0 }, () => ({ matches: false })), false);
  const plan = noProviderPlan({ mobile: true, pageUrl: signInPageUrl(dirty), origin });
  const encoded = encodeURIComponent(page);
  const ref = encodeURIComponent(origin);
  assert.equal(JSON.stringify(plan).includes('phantom.app'), false);
  const browse = new URL(plan.phantom.href);
  assert.equal(browse.host, 'phantom.com');
  assert.equal(browse.pathname, '/ul/browse/' + encoded);
  assert.equal(browse.searchParams.get('ref'), origin);
  assert.equal(plan.phantom.label, 'Opens in Phantom');
  assert.equal(plan.phantom.href, 'https://phantom.com/ul/browse/' + encoded + '?ref=' + ref);
  assert.equal(plan.phantom.href.includes('x_error'), false);
  assert.equal(plan.phantom.href.includes('code%3D'), false);
  assert.equal(plan.wallets[0].href, 'https://solflare.com/ul/v1/browse/' + encoded + '?ref=' + ref);
  assert.equal(plan.wallets[1].name, 'Backpack');
  assert.equal(plan.wallets[1].href, 'https://backpack.app/ul/v1/browse/' + encoded + '?ref=' + ref);
  assert.equal(plan.note, NO_WALLET_NOTE);
});

test('desktop with no provider opens the Phantom download page in a new tab', () => {
  const plan = noProviderPlan({ mobile: false, pageUrl: page, origin });
  assert.equal(plan.phantom.href, PHANTOM_DOWNLOAD);
  assert.equal(plan.phantom.target, '_blank');
  assert.equal(plan.phantom.rel, 'noopener');
});

test('account and header sign-in buttons use the delegated wallet dialog', () => {
  const pageHtml = accountPageHtml({ signedIn: false });
  const menuHtml = accountMenuHtml({ signedIn: false }, { open: true });
  assert.match(pageHtml, /data-wallet-sign="phantom"[^>]*>[\s\S]*Continue with Phantom/);
  assert.match(menuHtml, /data-wallet-sign="phantom"[^>]*>[\s\S]*Sign in with Phantom/);
  const source = readFileSync(new URL('../components/wallet-sign-in.tsx', import.meta.url), 'utf8');
  assert.match(source, /addEventListener\('click', onClick, true\)/);
  assert.match(source, /location\.assign\('\/account'\)/);
});

test('mobile sign-in offers wallet browsers only when no local provider is installed', () => {
  const options = { location: location('?code=oauth-code'), mobile: true, wallets: [] };
  const links = signInBrowserLinks(options);
  assert.deepEqual(links.map(row => row.name), ['Phantom', 'Solflare', 'Backpack']);
  assert.equal(links[0].href, 'https://phantom.com/ul/browse/' + encodeURIComponent(page) + '?ref=' + encodeURIComponent(origin));
  assert.equal(links[1].href.startsWith('https://solflare.com/ul/v1/browse/'), true);
  assert.equal(links[2].href.startsWith('https://backpack.app/ul/v1/browse/'), true);
  assert.equal(links.some(row => row.href.includes('oauth-code')), false);
  assert.deepEqual(signInBrowserLinks({ ...options, wallets: [{ name: 'Mobile Wallet Adapter' }] }), links);
  assert.deepEqual(signInBrowserLinks({ ...options, wallets: [{ name: 'Solflare' }] }), []);
  assert.deepEqual(signInBrowserLinks({ ...options, mobile: false }), []);
});

test('the account association handoff preserves just the link token for Phantom', () => {
  const options = { location: location('?code=oauth-code'), mobile: true, wallets: [] };
  const link = 'a'.repeat(64);
  const links = signInBrowserLinks({ ...options, link });
  assert.equal(links.length, 1);
  assert.equal(links[0].href, 'https://phantom.com/ul/browse/' + encodeURIComponent(page + '?link=' + link) + '?ref=' + encodeURIComponent(origin));
  assert.deepEqual(signInBrowserLinks({ ...options, link: 'invalid' }), []);
});

test.after(() => hook.deregister());
