import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { trailingSlashRedirect } from '../lib/proof/trailing-slash.mjs';

const origin = 'https://proofoftouch.com';
function ask(path, method = 'GET') {
  return trailingSlashRedirect(new Request(origin + path, { method }));
}

test('top-level pages drop one trailing slash and keep the query', () => {
  for (const path of ['/wallet/', '/methodology/', '/support/', '/setup/', '/mint-investigation/', '/launch-receipt/', '/public-alpha/', '/setup/chat/', '/setup/research/']) {
    const response = ask(path + '?source=link&ref=1');
    assert.equal(response.status, 308, path);
    assert.equal(response.headers.get('location'), path.slice(0, -1) + '?source=link&ref=1');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
  }
  const wallet = ask('/wallet/?address=So11111111111111111111111111111111111111112');
  assert.equal(wallet.headers.get('location'), '/wallet?address=So11111111111111111111111111111111111111112');
  assert.equal(ask('/wallet//').headers.get('location'), '/wallet');
  assert.equal(ask('/receipt/Mint1111111111111111111111111111111111111/').headers.get('location'), '/receipt/Mint1111111111111111111111111111111111111');
});

test('slashless pages, the root, APIs, and unsafe methods stay put', () => {
  for (const path of ['/wallet', '/wallet?address=abc', '/', '/api/health/', '/api/wallet/', '/assets/app.css/', '/_next/static/chunk.js/']) {
    assert.equal(ask(path), null, path);
  }
  assert.equal(ask('/wallet/', 'POST'), null);
  assert.equal(ask('/wal//let/'), null);
  assert.equal(ask('/%2e%2e/'), null);
  const worker = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const gate = worker.indexOf('stagingGate(request, env)');
  const slash = worker.indexOf('trailingSlashRedirect(request)');
  const alpha = worker.indexOf('publicAlphaRequest(request, env)');
  assert.ok(gate > 0 && gate < slash && slash < alpha);
});

test('the public demo redirects /wallet/ before the allowlist can 404 it', () => {
  const response = publicAlphaRequest(new Request(origin + '/wallet/?address=So11111111111111111111111111111111111111112'), { POT_DEMO: '1' });
  assert.equal(response.status, 308);
  assert.equal(response.headers.get('location'), '/wallet?address=So11111111111111111111111111111111111111112');
  assert.equal(publicAlphaRequest(new Request(origin + '/wallet/'), { POT_DEMO: '1' }).headers.get('location'), '/wallet');
});
