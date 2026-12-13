import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fetchTokenSearch } from '../lib/proof/token-search.mjs';

test('token search asks CoinGecko for Solana pools and waits 6 seconds', async () => {
  const urls = [];
  const timeouts = [];
  const original = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = ms => { timeouts.push(ms); return original(ms); };
  try {
    const result = await fetchTokenSearch('BONK', {}, async url => {
      urls.push(String(url));
      return new Response('no', { status: 503 });
    });
    assert.equal(result.kind, 'unavailable');
  } finally {
    AbortSignal.timeout = original;
  }
  assert.equal(urls.length > 0, true);
  for (const url of urls) {
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('network'), 'solana');
    assert.equal(parsed.searchParams.get('query'), 'BONK');
    assert.match(parsed.pathname, /\/search\/pools$/);
  }
  assert.deepEqual(timeouts, urls.map(() => 6000));
  const route = readFileSync(new URL('../app/api/token-search/route.ts', import.meta.url), 'utf8');
  assert.match(route, /Date\.now\(\) - savedAt < 300_000/);
});
