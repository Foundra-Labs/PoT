import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { xCredentials } from '../lib/proof/x-auth.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';

const clientId = 'runtime-x-client';
const clientSecret = 'runtime-x-secret';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = {
    DB: db,
    POT_DEMO: '1',
    POT_RATE_SALT: 'rate-salt-value-16',
    POT_X_CLIENT_ID: '${clientId}',
    POT_X_CLIENT_SECRET: '${clientSecret}',
  };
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
const { env } = await import(fixtureUrl);
const start = await import('../app/api/auth/x/route.ts');
after(() => { hook.deregister(); env.DB.database.close(); });

const origin = 'https://proofoftouch.com';

test('runtime worker secrets enable X sign-in on the public demo without process.env', async () => {
  assert.equal(process.env.POT_X_CLIENT_ID, undefined);
  assert.equal(process.env.POT_X_CLIENT_SECRET, undefined);
  assert.equal(xCredentials(process.env), null);
  assert.deepEqual(Object.keys(xCredentials(env)).sort(), ['id', 'secret']);
  assert.equal(xCredentials(env).id, clientId);

  const open = publicAlphaRequest(new Request(origin + '/api/auth/x'), env);
  assert.equal(open instanceof Response, false);
  const response = await start.GET(open);
  assert.equal(response.status, 302);
  assert.equal(new URL(response.headers.get('location')).origin, 'https://x.com');
  assert.equal(new URL(response.headers.get('location')).searchParams.get('redirect_uri'), origin + '/api/auth/x/callback');

  const callback = publicAlphaRequest(new Request(origin + '/api/auth/x/callback?code=runtime-code&state=' + 'a'.repeat(43)), env);
  assert.equal(callback instanceof Response, false);
  const denied = { POT_DEMO: '1' };
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x'), denied).status, 404);
  assert.equal(publicAlphaRequest(new Request(origin + '/api/auth/x/callback?code=runtime-code&state=abc'), denied).status, 404);
  assert.equal(xCredentials(denied), null);

  const page = readFileSync(new URL('../app/public-alpha/page.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  assert.match(page, /xSignIn=\{Boolean\(xCredentials\(env\)\)\}/);
  assert.match(home, /xSignIn && !xHandle \? <a className="pot-btn pot-btn--brand" href="\/api\/auth\/x">/);
  assert.match(home, /Sign in with X/);
});
