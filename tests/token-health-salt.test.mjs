import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';

const origin = 'https://proofoftouch.com';
const mint = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 4));
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter('file:token-health-salt-' + ${JSON.stringify(crypto.randomUUID())} + '?mode=memory&cache=private');
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_PROMO_FREE_SCANS: '1', POT_DEMO: '1' };
`);
const rpcStubUrl = 'data:text/javascript,' + encodeURIComponent(`
  export function mainnetReadEndpoints() { return []; }
  export async function readRpc() {
    globalThis.tokenHealthReads = (globalThis.tokenHealthReads || 0) + 1;
    throw new Error('the check ran');
  }
`);
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: fixtureUrl, shortCircuit: true };
  if (specifier === '@/lib/proof/rpc-transport.mjs') return { url: rpcStubUrl, shortCircuit: true };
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
const { GET } = await import('../app/api/token-health/route.ts');

test('a token health check with no rate salt fails closed and counts nothing', async () => {
  globalThis.tokenHealthReads = 0;
  const response = await GET(new Request(origin + '/api/token-health?mint=' + mint, { headers: { 'cf-connecting-ip': '203.0.113.10' } }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'source unavailable');
  assert.equal(globalThis.tokenHealthReads, 0);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key = 'promo-health:v1'").get().n, 0);
});
