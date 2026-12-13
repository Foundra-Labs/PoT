import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { sessionDocumentCache } from '../lib/proof/session-document.mjs';
import { sha256 } from '../lib/proof/store.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const origin = 'https://proofoftouch.com';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_RATE_SALT: 'rate-salt-value-16' };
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
const { db } = await import(fixtureUrl);
const { getStore } = await import('../lib/proof/runtime.ts');
const { loadPublicViewerFromRequest } = await import('../lib/proof/public-session.mjs');
const logout = await import('../app/api/auth/x/logout/route.ts');
after(() => { hook.deregister(); db.database.close(); });

const compiled = ts.transpileModule(readFileSync(new URL('../components/public-session-header.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText.replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
const view = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

test('a valid session cookie renders the signed-in header and the callback page reads it', async () => {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const now = new Date().toISOString();
  const store = getStore();
  await store.putState('session:' + await sha256(token), {
    kind: 'x', xUserId: '991122', xHandle: 'proofuser', accountId, origin,
    verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
    xAvatar: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg?size=big',
  });
  await store.putState('account:x:991122', { id: accountId });
  await store.putState('account:profile:' + accountId, {
    id: accountId, displayName: '', primaryWallet: '', wallets: [], createdAt: now, updatedAt: now, xUserId: '991122', xHandle: 'proofuser',
  });
  await store.putState('scan-month:' + accountId + ':pass', Date.now() + 86_400_000);
  const request = new Request(origin + '/', { headers: { cookie: 'pot_session=' + token } });
  const viewer = await loadPublicViewerFromRequest(request);
  const html = renderToStaticMarkup(createElement(view.PublicSessionHeader, { viewer }));
  assert.equal(viewer.handle, 'proofuser');
  assert.equal(viewer.pro, true);
  assert.equal(viewer.avatar, 'https://pbs.twimg.com/profile_images/1/a_normal.jpg');
  assert.match(html, /@proofuser/);
  assert.match(html, />Pro</);
  assert.match(html, /Sign out/);
  assert.match(html, /method="post"/);
  assert.match(html, /action="\/api\/auth\/x\/logout"/);
  assert.match(html, /src="https:\/\/pbs\.twimg\.com\/profile_images\/1\/a_normal\.jpg"/);
  assert.equal(html.includes('Sign in with X'), false);
  assert.equal(html.includes(token), false);
  const page = readFileSync(new URL('../app/public-alpha/page.tsx', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../components/public-proof-shell.tsx', import.meta.url), 'utf8');
  assert.match(page, /loadPublicViewer/);
  assert.match(page, /xHandle=\{viewer\?\.handle/);
  assert.match(shell, /accountMenuHtml/);
  assert.equal(shell.includes('ToolbarWallet'), false);
  const cached = sessionDocumentCache(request, new Response('<p>home</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  assert.equal(cached.headers.get('cache-control'), 'private, no-store');
  assert.match(cached.headers.get('vary'), /Cookie/);
  const plain = sessionDocumentCache(new Request(origin + '/'), new Response('<p>home</p>', { headers: { 'content-type': 'text/html' } }));
  assert.match(plain.headers.get('vary'), /Cookie/);
  assert.equal(plain.headers.get('cache-control'), null);
});

test('sign out is a same-origin POST that clears the cookie', async () => {
  const denied = await logout.POST(new Request(origin + '/api/auth/x/logout', { method: 'POST' }));
  assert.equal(denied.status, 404);
  const response = await logout.POST(new Request(origin + '/api/auth/x/logout', {
    method: 'POST', headers: { origin },
  }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), origin + '/');
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /pot_session=;/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=0/);
  assert.equal(cookie.includes('Domain='), false);
});
