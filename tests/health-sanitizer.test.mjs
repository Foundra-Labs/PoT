import assert from 'node:assert/strict';
import test from 'node:test';
import { publicError, publicHealthBody } from '../lib/proof/health-check.mjs';

const LEAK = /rpc-provider|203\.0\.113|hunter2|abc123|9f8e7d6c|aBcDeFg|api[-_]key|ENOTFOUND|eyJ|D1_ERROR|https?:\/\/|wss?:\/\/|[?&@]/i;
const ALLOWED = /^(?:failed|timed out|rpc unavailable|database unavailable|status \d{3}|rpc -?\d+)$/;

function check(raw, expected) {
  const once = raw instanceof Error || raw === null || raw === undefined || typeof raw !== 'string'
    ? publicError(raw)
    : publicError(new Error(raw));
  assert.equal(once, expected, String(raw));
  assert.match(once, ALLOWED);
  assert.equal(LEAK.test(once), false, once);
  const again = publicError(new Error(once));
  assert.equal(again, once);
  const passed = publicHealthBody({
    status: 'degraded',
    degradedBy: ['rpc', 'coingecko'],
    upstreams: {
      rpc: { ok: false, lastError: typeof raw === 'string' ? raw : once, primaryError: typeof raw === 'string' ? raw : once },
      coingecko: { ok: false, lastError: once },
    },
  });
  assert.equal(passed.checks.rpc.lastError, expected);
  assert.equal(passed.checks.rpc.primaryError, expected);
  assert.equal(passed.checks.coingecko.lastError, once);
  assert.equal(LEAK.test(JSON.stringify(passed)), false);
}

test('health errors are an allowlist and the public body passes them again', () => {
  const pubkey = 'So11111111111111111111111111111111111111112';
  const hex64 = '9f8e7d6c' + 'ab'.repeat(28);
  const base64 = 'aBcDeFghiJ+/klmnopqrstuvwxyz0123456789==';
  const key23 = 'aBcDeFg1234567890123456';
  const key24 = 'aBcDeFg12345678901234567';
  const dotted = 'aBcDeFg.9f8e7d6c.aBcDeFg.9f8e.abcd.efghX';
  assert.equal(hex64.length, 64);
  assert.equal(key23.length, 23);
  assert.equal(key24.length, 24);
  assert.equal(dotted.length, 40);
  const cases = [
    ['https://mainnet.rpc-provider.example/v1?api-key=abc123def456&x=1', 'failed'],
    ['fetch ("https://mainnet.rpc-provider.example/v1?api_key=abc123") failed', 'failed'],
    ['HTTPS://RPC.EXAMPLE/V1?API_KEY=abcdefghijklmnop', 'failed'],
    ['holder ' + pubkey, 'failed'],
    ['digest ' + hex64, 'failed'],
    ['token ' + base64, 'failed'],
    ['x_cg_pro_api_key=abc123def456', 'failed'],
    ['x-cg-pro-api-key: abc123def456', 'failed'],
    ['upstream failed\nhttps://mainnet.rpc-provider.example/v1?api-key=abc123\n', 'failed'],
    ['getaddrinfo ENOTFOUND mainnet.rpc-provider.example', 'failed'],
    ['connect ECONNREFUSED mainnet.rpc-provider.example:8899', 'failed'],
    ['connect ECONNREFUSED 203.0.113.7:8899', 'failed'],
    ['//mainnet.rpc-provider.example/v2/short?api-key=abc123', 'failed'],
    ['wss://mainnet.rpc-provider.example/ws?api-key=abc123', 'failed'],
    ['auth user:hunter2@mainnet.rpc-provider.example refused', 'failed'],
    ['rejected api_key=abc123def456', 'failed'],
    ['rejected apikey: abc123def456', 'failed'],
    ['Authorization: Bearer abc123def456', 'failed'],
    ['https://mainnet.rpc-provider.example/v1%3Fapi-key%3Dabc123', 'failed'],
    ['GET /v2/abc123def456 404', 'status 404'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.sig-short', 'failed'],
    [key23, 'failed'],
    [key24, 'failed'],
    [dotted, 'failed'],
    ['D1_ERROR: no such table: foo', 'database unavailable'],
    ['status 503 https://mainnet.rpc-provider.example/?api-key=abc123', 'status 503'],
    ['rpc -32601 at https://mainnet.rpc-provider.example', 'rpc -32601'],
    ['timed out https://mainnet.rpc-provider.example', 'timed out'],
    ['rpc unavailable', 'rpc unavailable'],
    ['database unavailable', 'database unavailable'],
  ];
  for (const [raw, expected] of cases) check(raw, expected);
  assert.equal(publicError(null), 'failed');
  assert.equal(publicError(undefined), 'failed');
  assert.equal(publicError('D1_ERROR: no such table: foo'), 'failed');
  assert.equal(publicError({ message: 'https://mainnet.rpc-provider.example?api-key=abc123' }), 'failed');
  assert.equal(publicError(Object.assign(new Error('still going'), { name: 'TimeoutError' })), 'timed out');
  assert.equal(publicError(Object.assign(new Error('aborted'), { name: 'AbortError' })), 'timed out');
});
