import assert from 'node:assert/strict';
import test from 'node:test';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';

const origin = 'https://proofoftouch.com';
const demo = { POT_DEMO: '1', POT_X_CLIENT_ID: 'runtime-x-client', POT_X_CLIENT_SECRET: 'runtime-x-secret' };
const orderId = crypto.randomUUID();

function ask(path, method = 'GET') {
  return publicAlphaRequest(new Request(origin + path, { method }), demo);
}

function admitted(path, method = 'GET') {
  const result = ask(path, method);
  assert.equal(result instanceof Response, false, method + ' ' + path);
}

function rejected(path, method = 'GET') {
  const result = ask(path, method);
  assert.equal(result.status, 404, method + ' ' + path);
}

test('the public alpha admits the pricing page, one order id, and the checkout POST', () => {
  admitted('/pricing');
  admitted('/pricing?order=' + orderId);
  admitted('/api/pricing', 'POST');
  rejected('/api/pricing');
  rejected('/pricing', 'POST');
  rejected('/pricing/');
  rejected('/Pricing');
  rejected('/api/pricing/');
  rejected('/api/pricing/x');
  rejected('/pricing?order=not-an-order');
  rejected('/pricing?order=11111111-1111-1111-1111-111111111111');
  rejected('/pricing?order=' + orderId.toUpperCase());
  rejected('/pricing?order=' + orderId + '&x=1');
  rejected('/pricing?order=' + orderId + '&order=' + crypto.randomUUID());
  rejected('/pricing?foo=1');
  assert.equal(workspaceGate('/api/pricing', 'POST', new URLSearchParams()), null);
  assert.notEqual(workspaceGate('/api/pricing', 'GET', new URLSearchParams()), null);
  admitted('/api/auth/x');
  const account = ask('/?view=account');
  assert.equal(account.status, 308);
  assert.equal(new URL(account.headers.get('location')).pathname, '/account');
});
