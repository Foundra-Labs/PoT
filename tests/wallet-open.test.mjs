import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { STAGING_ORIGIN } from '../lib/proof/site-origins.mjs';
import {
  PHANTOM_DOWNLOAD, NO_WALLET_NOTE, bindWalletButtons, isMobileClient, noProviderPlan, runWalletClick, signInPageUrl,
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
function button(mode, text) {
  const node = {
    text,
    getAttribute: name => name === 'data-wallet-sign' ? mode : '',
    closest: selector => selector === '[data-wallet-sign]' ? node : null,
  };
  return node;
}
function click(target, prevented = []) {
  return { target, preventDefault() { prevented.push(true); }, potWalletSign: false };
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

test('a provider click calls connect, including the account-page button', async () => {
  let connects = 0;
  const provider = { connect: async () => { connects += 1; return {}; }, signMessage() {} };
  const pageHtml = accountPageHtml({ signedIn: false });
  const menuHtml = accountMenuHtml({ signedIn: false }, { open: true });
  assert.match(pageHtml, /data-wallet-sign="phantom"[^>]*>[\s\S]*Continue with Phantom/);
  assert.match(menuHtml, /data-wallet-sign="phantom"[^>]*>[\s\S]*Sign in with Phantom/);
  const accountButton = button('phantom', 'Continue with Phantom');
  const label = { parentElement: accountButton };
  const result = await runWalletClick(click(label), {
    location: location('?x_error=denied'),
    navigator: { userAgent: 'Mozilla/5.0 (iPhone) Mobile' },
    matchMedia: () => ({ matches: true }),
    phantomProvider: () => provider,
    standardWallets: () => [],
  });
  assert.equal(result.kind, 'provider');
  assert.equal(connects, 1);
  assert.equal(result.provider, provider);

  const bound = [];
  const wired = {
    getAttribute: () => 'phantom',
    closest: () => wired,
    addEventListener(type, fn) { bound.push(fn); },
  };
  bindWalletButtons({ querySelectorAll: () => [wired] }, async event => {
    const outcome = await runWalletClick(event, {
      location: location(),
      navigator: { userAgent: 'Mozilla/5.0 (iPhone) Mobile' },
      matchMedia: () => ({ matches: true }),
      phantomProvider: () => provider,
      standardWallets: () => [],
    });
    assert.equal(outcome.kind, 'provider');
  });
  assert.equal(bound.length, 1);
  await bound[0](click(wired));
  assert.equal(connects, 2);
});

test('a no-provider click builds the deeplink and does not call connect', async () => {
  const prevented = [];
  const result = await runWalletClick(click(button('phantom', 'Continue with Phantom'), prevented), {
    location: location('?code=oauth-code'),
    navigator: { userAgent: 'Mozilla/5.0 (iPhone) Mobile' },
    matchMedia: () => ({ matches: true }),
    phantomProvider: () => null,
    standardWallets: () => [],
  });
  assert.equal(prevented.length, 1);
  assert.equal(result.kind, 'phantom');
  assert.equal(result.href, 'https://phantom.com/ul/browse/' + encodeURIComponent(page) + '?ref=' + encodeURIComponent(origin));
  assert.equal(result.label, 'Opens in Phantom');
  assert.equal(result.href.includes('oauth-code'), false);
  const others = await runWalletClick(click(button('choose', 'Use another Solana wallet')), {
    location: location('?x_error=state'),
    navigator: { userAgent: 'Mozilla/5.0 (iPhone) Mobile' },
    matchMedia: () => ({ matches: true }),
    phantomProvider: () => null,
    standardWallets: () => [],
  });
  assert.equal(others.kind, 'links');
  assert.equal(others.wallets[0].href.startsWith('https://solflare.com/ul/v1/browse/'), true);
  assert.equal(others.wallets[1].href.startsWith('https://backpack.app/ul/v1/browse/'), true);
  assert.equal(others.note, NO_WALLET_NOTE);
  const desktop = await runWalletClick(click(button('phantom', 'Continue with Phantom')), {
    location: location(),
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/120.0', maxTouchPoints: 0 },
    matchMedia: () => ({ matches: false }),
    phantomProvider: () => null,
    standardWallets: () => [],
  });
  assert.equal(desktop.href, PHANTOM_DOWNLOAD);
  assert.equal(desktop.rel, 'noopener');
  const source = readFileSync(new URL('../components/wallet-sign-in.tsx', import.meta.url), 'utf8');
  assert.match(source, /bindWalletButtons\(document, onClick\)/);
  assert.match(source, /addEventListener\('click', onClick, true\)/);
  assert.match(source, /location\.assign\('\/account'\)/);
});

test.after(() => hook.deregister());
