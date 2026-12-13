import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { sha256 } from '../lib/proof/store.mjs';
import { PRICING_PLANS } from '../lib/proof/pricing.mjs';
import { promoPerDay } from '../lib/proof/promo-scans.mjs';
import { alphaWorkspaceRequest, publicAlphaRequest } from '../lib/proof/public-alpha.mjs';

const origin = 'https://proofoftouch.com';
const wallet = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_RATE_SALT: 'rate-salt-value-16', POT_DEMO: '1', POT_X_CLIENT_ID: 'runtime-x-client', POT_X_CLIENT_SECRET: 'runtime-x-secret' };
`);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: fixtureUrl, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const file = /\.(?:mjs|ts|tsx|js)$/.test(rest) ? rest : rest + '.ts';
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:mjs|ts|tsx|js|json)$/.test(specifier)
    && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { db, env } = await import(fixtureUrl);
const { getStore } = await import('../lib/proof/runtime.ts');
const { accountMe } = await import('../lib/proof/account-me.mjs');
const { accountPageHtml, accountMenuHtml } = await import('../lib/proof/account-page.mjs');
const { walletAdmin } = await import('../lib/proof/accounts.ts');
const { workspaceEntitlement } = await import('../lib/proof/scanner-entitlements.ts');
const route = await import('../app/api/account/me/route.ts');
after(() => { hook.deregister(); db.database.close(); });
beforeEach(() => db.database.exec('DELETE FROM system_state; DELETE FROM leases'));

const demo = { POT_DEMO: '1', POT_X_CLIENT_ID: 'runtime-x-client', POT_X_CLIENT_SECRET: 'runtime-x-secret' };

function ask(path, method = 'GET') {
  return publicAlphaRequest(new Request(origin + path, { method }), demo);
}

test('the public alpha allows only the account page and the membership read', () => {
  for (const path of ['/account', '/account?x=linked', ...['denied', 'state', 'token', 'profile', 'store', 'conflict', 'different'].map(code => '/account?x_error=' + code)]) {
    assert.equal(ask(path) instanceof Response, false, path);
  }
  for (const path of ['/account?x=1', '/account?mint=1', '/account/x', '/Account', '/api/account/me?x=1', '/api/account/me/extra', '/api/account', '/api/wallet']) {
    assert.equal(ask(path).status, 404, path);
  }
  assert.equal(ask('/account', 'POST').status, 404);
  assert.equal(ask('/api/account/me', 'POST').status, 404);
  assert.equal(ask('/api/account/me') instanceof Response, false);
  const home = ask('/?view=account');
  assert.equal(home.status, 308);
  assert.equal(new URL(home.headers.get('location')).pathname, '/account');
});

test('only the verified alpha admin wallet can enter the workspace and gets Pro without a pass', async t => {
  env.POT_ALPHA_ADMIN_WALLET = wallet;
  t.after(() => { delete env.POT_ALPHA_ADMIN_WALLET; });
  const id = crypto.randomUUID();
  await account(id, { credits: 0, passDays: 0 });
  const owner = 'pot_session=' + await sessionFor('wallet', id);
  const x = 'pot_session=' + await sessionFor('x', id);
  const other = crypto.randomUUID() + crypto.randomUUID();
  await getStore().putState('session:' + await sha256(other), {
    address: 'So11111111111111111111111111111111111111112', origin, expires: Date.now() + 60_000,
  });
  const request = (path, cookie) => new Request(origin + path, { headers: { cookie } });
  for (const path of ['/?view=home', '/admin', '/api/account?summary=1&credits=1&work=1', '/daily-deep-scan', '/api/chain-scans']) {
    const allows = cookie => {
      const incoming = request(path, cookie);
      return alphaWorkspaceRequest(incoming, env, publicAlphaRequest(incoming, env), walletAdmin);
    };
    assert.equal(await allows(owner), true, path);
    for (const denied of ['', 'pot_session=forged', x, 'pot_session=' + other]) {
      assert.equal(await allows(denied), false, path);
    }
  }

  const scanner = request('/scanner', owner);
  assert.equal(await alphaWorkspaceRequest(scanner, env, publicAlphaRequest(scanner, env), walletAdmin), false);
  assert.deepEqual(await workspaceEntitlement(scanner), { signedIn: true, admin: true, tools: true, charts: true, basis: 'admin' });
  const me = await accountMe(request('/account', owner), env);
  assert.equal(me.admin, true);
  assert.equal(me.plan.tier, 'Free');
  assert.match(accountPageHtml(me), /href="\/\?view=home">Open Pro workspace/);
  assert.match(accountMenuHtml(me), /href="\/admin">Admin panel/);
});

async function sessionFor(kind, accountId) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const now = new Date().toISOString();
  const session = kind === 'x'
    ? { kind: 'x', xUserId: '424242', xHandle: 'sol_scout', accountId, origin, verifiedAt: Date.now(), expires: Date.now() + 86_400_000 }
    : { address: wallet, origin, verifiedAt: Date.now(), expires: Date.now() + 86_400_000 };
  await getStore().putState('session:' + await sha256(token), session);
  return token;
}

async function account(accountId, { x = false, credits = 20, passDays = 54 } = {}) {
  const now = Date.now();
  const created = new Date(now - 10 * 86_400_000).toISOString();
  const profile = {
    id: accountId, displayName: '', primaryWallet: x ? '' : wallet, wallets: x ? [] : [wallet],
    createdAt: created, updatedAt: created,
    ...(x ? { xUserId: '424242', xHandle: 'sol_scout' } : {}),
  };
  await getStore().putState('account:profile:' + accountId, profile);
  if (x) await getStore().putState('account:x:424242', { id: accountId });
  else await getStore().putState('account:wallet:' + wallet, { id: accountId });
  if (credits) await getStore().putState('scan-credit:' + accountId + ':credit', credits);
  if (passDays) {
    const end = now + passDays * 86_400_000;
    await getStore().putState('scan-month:' + accountId + ':pass', end);
    await getStore().putState('pricing-receipt:' + accountId + ':new', {
      plan: 'credits-20', usd: 5, asset: 'SOL', amount: 200_100_000, signature: 'sig-new-' + accountId,
      at: new Date(now - 86_400_000).toISOString(), passEnds: null, href: 'https://solscan.io/tx/sig-new-' + accountId,
    });
    await getStore().run('UPDATE system_state SET updated_at=? WHERE key=?', new Date(now - 86_400_000).toISOString(), 'pricing-receipt:' + accountId + ':new');
    await getStore().putState('pricing-receipt:' + accountId + ':old', {
      plan: 'pro-30', usd: 9, asset: 'USDC', amount: '9000000', signature: 'sig-old-' + accountId,
      at: new Date(now - 20 * 86_400_000).toISOString(), passEnds: new Date(end).toISOString(), href: 'https://solscan.io/tx/sig-old-' + accountId,
    });
    await getStore().run('UPDATE system_state SET updated_at=? WHERE key=?', new Date(now).toISOString(), 'pricing-receipt:' + accountId + ':old');
  }
}

test('membership is 401 when signed out and the same numbers for X and wallet', async () => {
  const signedOut = await route.GET(new Request(origin + '/api/account/me'));
  assert.equal(signedOut.status, 401);
  assert.deepEqual(await signedOut.json(), { signedIn: false });
  const accountId = crypto.randomUUID();
  const other = crypto.randomUUID();
  await account(accountId, { credits: 47, passDays: 54 });
  await account(other, { x: true, credits: 3, passDays: 2 });
  await getStore().putState('pricing-receipt:' + other + ':secret', {
    plan: 'credits-20', usd: 5, asset: 'SOL', amount: 1, signature: 'other-account-signature',
    at: new Date().toISOString(), passEnds: null, href: 'https://solscan.io/tx/other-account-signature',
  });
  const env = { POT_RATE_SALT: 'rate-salt-value-16' };
  const walletToken = await sessionFor('wallet', accountId);
  const xToken = await sessionFor('x', accountId);
  await getStore().putState('account:x:424242', { id: accountId });
  const profile = await getStore().getState('account:profile:' + accountId);
  await getStore().putState('account:profile:' + accountId, { ...profile, xUserId: '424242', xHandle: 'sol_scout' });
  async function read(token) {
    const request = new Request(origin + '/api/account/me', { headers: { cookie: 'pot_session=' + token } });
    return accountMe(request, env);
  }
  const fromWallet = await read(walletToken);
  const fromX = await read(xToken);
  assert.equal(fromWallet.plan.tier, 'Pro');
  assert.equal(fromWallet.plan.daysLeft, 54);
  assert.equal(fromWallet.credits.balance, 47);
  assert.equal(fromWallet.plan.stackedPasses >= 1, true);
  assert.equal(fromX.credits.balance, fromWallet.credits.balance);
  assert.equal(fromX.plan.daysLeft, fromWallet.plan.daysLeft);
  assert.equal(fromWallet.receipts[0].href.startsWith('https://solscan.io/tx/'), true);
  assert.equal(JSON.stringify(fromWallet).includes('other-account-signature'), false);
  assert.equal(fromWallet.bot, undefined);
  const page = accountPageHtml(fromWallet);
  const menu = accountMenuHtml(fromWallet, { open: true });
  const out = accountPageHtml({ signedIn: false });
  const outMenu = accountMenuHtml({ signedIn: false }, { open: true });
  for (const html of [page, menu, out, outMenu]) {
    assert.equal(html.includes('Link another wallet'), false);
    assert.equal(html.includes('>Unlink<'), false);
  }
  assert.equal(page.includes('Continue with Phantom'), false);
  assert.equal(menu.includes('Sign in with Phantom'), false);
  assert.match(out, /Continue with Phantom/);
  assert.match(out, /Use another Solana wallet \(Solflare, Backpack, Jupiter, Coinbase\)/);
  assert.match(outMenu, /Sign in with Phantom/);
  const xAt = out.indexOf('Continue with X');
  const walletAt = out.indexOf('Continue with Phantom');
  const noteAt = out.indexOf('Signing a message moves no funds.');
  assert.ok(xAt >= 0 && xAt < walletAt && walletAt < noteAt);
  assert.equal(out.slice(xAt, walletAt).includes('Signing a message moves no funds'), false);
  assert.match(out, /Sign in with X or a Solana wallet to track your Pro pass, your credit balance and every receipt\./);
  assert.equal(out.includes('One account, either way in.'), false);
  assert.match(page, /Extend Pro/);
  assert.match(page, /rel="noopener"/);
  assert.equal(page.includes('N/A'), false);
  assert.equal(page.includes('>Tier<'), false);
  assert.equal(menu.includes('🔎'), false);
  assert.match(menu, /47/);
  assert.match(menu, /Pro · 54 days left/);
});

test('a broken credit ledger is null, and the free and bot pages follow the data', async () => {
  const accountId = crypto.randomUUID();
  await account(accountId, { x: true, credits: 1, passDays: 0 });
  await getStore().putState('chain-scan:' + accountId, { freeUsed: false, day: '', used: 0, spent: 9 });
  const token = await sessionFor('x', accountId);
  const me = await accountMe(new Request(origin + '/api/account/me', { headers: { cookie: 'pot_session=' + token } }), {});
  assert.equal(me.credits, null);
  assert.equal(me.plan.tier, 'Free');
  assert.equal(me.bot, undefined);
  const allowance = { POT_PROMO_FREE_SCANS_PER_DAY: '5' };
  const perDay = promoPerDay(allowance);
  const free = accountPageHtml({ ...me, credits: { balance: 20 }, freeChecks: { limit: perDay, left: 2, resetsAt: new Date().toISOString() } }, { env: allowance });
  assert.match(free, new RegExp('Get Pro · \\$' + PRICING_PLANS['pro-30'].usd));
  assert.match(free, new RegExp('<b>' + perDay + '</b><span>health checks a day</span>'));
  assert.match(free, new RegExp('after your ' + perDay + ' checks'));
  assert.match(free, new RegExp('after the first ' + perDay + ' a day'));
  assert.match(free, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  assert.match(free, /<b>2<\/b><span>of 5 left<\/span>/);
  assert.match(free, />Starter</);
  assert.equal(free.includes('>STARTER<'), false);
  const starterMenu = accountMenuHtml({ ...me, credits: { balance: 20 } }, { open: true });
  assert.match(starterMenu, />Starter</);
  assert.equal(starterMenu.includes('>STARTER<'), false);
  assert.equal(free.includes('id="bot"'), false);
  const withBot = accountPageHtml({ ...me, credits: { balance: 20 }, bot: { optedIn: true, replies: 12 } });
  assert.match(withBot, /id="bot"/);
  assert.match(withBot, /12 🔎 replies left/);
  const out = accountPageHtml({ signedIn: false });
  assert.match(out, /See your plan and credits/);
  assert.match(out, /never ask for your seed phrase or private key/);
  assert.equal(out.includes('N/A'), false);
  const { xLoginMessage } = await import('../lib/proof/x-auth.mjs');
  const seen = new Set();
  for (const code of ['denied', 'state', 'token', 'profile', 'store', 'conflict', 'different']) {
    const message = xLoginMessage(code);
    assert.equal(seen.has(message), false, message);
    seen.add(message);
    const html = accountPageHtml({ signedIn: false }, { xError: code });
    assert.match(html, new RegExp('data-error-text>' + message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(html, /<a class="btn btn--x btn--lg" href="\/api\/auth\/x">/);
    assert.equal(html.includes('prefetch'), false, code);
  }
  assert.equal(xLoginMessage('conflict'), 'This X account already has its own Proof of Touch account. Sign out, then sign in with X.');
  assert.equal(xLoginMessage('different'), 'This session is already tied to a different X account. Sign out, then sign in with that X account.');
  const signedConflict = accountPageHtml({
    signedIn: true, account: { displayName: 'Ada' }, plan: { tier: 'Free' }, credits: { balance: 0 },
    identities: { wallets: [{ address: '11111111111111111111111111111111', signedIn: true }] },
  }, { xError: 'conflict' });
  assert.match(signedConflict, /data-error-text>This X account already has its own Proof of Touch account\. Sign out, then sign in with X\./);
  const signedDifferent = accountPageHtml({
    signedIn: true, account: { displayName: 'Ada' }, plan: { tier: 'Free' }, credits: { balance: 0 },
    identities: { wallets: [{ address: '11111111111111111111111111111111', signedIn: true }] },
  }, { xError: 'different' });
  assert.match(signedDifferent, /data-error-text>This session is already tied to a different X account\. Sign out, then sign in with that X account\./);
  const menu = accountMenuHtml({ signedIn: false });
  assert.match(menu, /<a class="btn btn--x btn--lg" role="menuitem" href="\/api\/auth\/x">/);
  assert.equal(menu.includes('prefetch'), false);
});

test('an active Pro pass does not show the Starter daily-check line', () => {
  const checks = { limit: 3, left: 3, resetsAt: new Date().toISOString() };
  const shared = {
    signedIn: true, credits: { balance: 4 }, freeChecks: checks,
    account: { displayName: 'proofoftouch', createdAt: '2026-01-01T00:00:00.000Z' },
    identities: { x: { handle: 'proofoftouch' }, wallets: [] }, receipts: [],
  };
  const pro = accountPageHtml({ ...shared, plan: { tier: 'Pro', daysLeft: 12, totalDays: 30, passEndsAt: '2026-12-24T00:00:00.000Z', stackedPasses: 1 } });
  assert.match(pro, /Pro covers your health checks\./);
  assert.equal(pro.includes('Your first 3 health checks each day are on us.'), false);
  const starter = accountPageHtml({ ...shared, plan: { tier: 'Free', daysLeft: 0, totalDays: 0, passEndsAt: null, stackedPasses: 0 } });
  assert.match(starter, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  assert.equal(starter.includes('Pro covers your health checks.'), false);
});
