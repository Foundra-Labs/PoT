import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PRODUCTION_ORIGIN, STAGING_ORIGIN, shareMetadata, shareOrigin, transactionOrigin } from '../lib/proof/site-origins.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

test('checkout and auth use the private origin only on the staging Worker', () => {
  const staging = { POT_STAGING_GATE: '1' };
  assert.equal(transactionOrigin(staging), STAGING_ORIGIN);
  assert.equal(transactionOrigin({ ...staging, POT_STAGING_ORIGIN: 'https://staging.example/' }), 'https://staging.example');
  for (const override of ['https://proofoftouch.com:443', 'https://proofoftouch.com./', 'https://www.proofoftouch.com', 'https://staging.example/account', 'http://staging.example']) {
    assert.equal(transactionOrigin({ ...staging, POT_STAGING_ORIGIN: override }), STAGING_ORIGIN);
  }
  assert.equal(transactionOrigin({ POT_DEMO: '1', POT_STAGING_ORIGIN: STAGING_ORIGIN }), PRODUCTION_ORIGIN);
  assert.equal(transactionOrigin({ POT_STAGING_ORIGIN: 'https://staging.example' }), PRODUCTION_ORIGIN);
});

test('share metadata comes from POT_SITE_URL and ignores Host headers', () => {
  const crafted = new Headers({
    host: 'evil.example',
    'x-forwarded-host': 'attacker.test',
    'x-forwarded-proto': 'http',
  });
  const bare = shareMetadata('', mint);
  const attacked = shareMetadata({
    configured: '',
    host: crafted.get('x-forwarded-host'),
    proto: 'http',
    headers: crafted,
  }, mint);
  assert.deepEqual(attacked, bare);
  assert.equal(attacked.metadataBase, PRODUCTION_ORIGIN);
  assert.equal(attacked.ogImage, 'https://proofoftouch.com/api/share-card?mint=' + mint);
  assert.equal(attacked.twitterImage, attacked.ogImage);
  assert.equal(attacked.ogUrl, 'https://proofoftouch.com/receipt/' + mint);
  assert.equal(JSON.stringify(attacked).includes('evil.example'), false);
  assert.equal(JSON.stringify(attacked).includes('attacker.test'), false);
  assert.equal(JSON.stringify(attacked).includes('localhost'), false);
  assert.equal(shareOrigin({ host: 'localhost:3000', proto: 'http', headers: crafted }), PRODUCTION_ORIGIN);
  assert.equal(shareOrigin({ configured: 'http://localhost:3000', headers: crafted }), PRODUCTION_ORIGIN);
  assert.equal(shareOrigin({ host: 'www.proofoftouch.com', proto: 'https', headers: crafted }), PRODUCTION_ORIGIN);
  assert.equal(shareOrigin({ host: 'proof-of-touch-staging.foundra.workers.dev', proto: 'https', headers: crafted }), PRODUCTION_ORIGIN);
  const configured = shareMetadata({ POT_SITE_URL: 'https://proofoftouch.com', headers: crafted, host: 'evil.example' }, mint);
  assert.deepEqual(configured, bare);
  assert.equal(shareOrigin(STAGING_ORIGIN), STAGING_ORIGIN);
  assert.equal(shareOrigin({ configured: STAGING_ORIGIN, headers: crafted, host: 'evil.example' }), STAGING_ORIGIN);
  const receipt = readFileSync(new URL('../app/receipt/[mint]/page.tsx', import.meta.url), 'utf8');
  const alpha = readFileSync(new URL('../app/public-alpha/page.tsx', import.meta.url), 'utf8');
  for (const source of [receipt, alpha]) {
    assert.equal(source.includes('x-forwarded-host'), false);
    assert.equal(source.includes('http://localhost:3000'), false);
    assert.match(source, /shareOrigin/);
    assert.match(source, /POT_SITE_URL/);
    assert.match(source, /metadataBase/);
  }
});
