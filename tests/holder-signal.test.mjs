import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHolderMap } from '../lib/proof/holder-map.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const holder = 'So11111111111111111111111111111111111111112';

function body() {
  return JSON.stringify({ data: { attributes: { holders: [{ address: holder, percentage: 12, amount: '10' }] } } });
}

test('the holder fallback passes its abort signal into the rate check and the D1 read', async () => {
  const signal = new AbortController().signal;
  const seen = [];
  const result = await loadHolderMap(mint, {
    signal,
    credentials: { pro: 'analyst-key-value-not-real-1234567890' },
    reservePro: async passed => { seen.push(['pro', passed]); },
    store: {
      async getState(key, fallback, passed) { seen.push(['get', passed, fallback]); return null; },
      async putState(key, value, passed) { seen.push(['put', passed, value.kind]); },
    },
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => body() }),
  });
  assert.equal(result.kind, 'holders');
  assert.deepEqual(seen.map(row => row[0]), ['get', 'pro', 'put']);
  assert.equal(seen.every(row => row[1] === signal), true);
  const text = JSON.stringify(result);
  assert.equal(text.includes('analyst-key'), false);
});

test('an aborted holder fallback does not keep reading after the signal fires', async () => {
  const signal = AbortSignal.abort();
  let fetched = 0;
  await assert.rejects(loadHolderMap(mint, {
    signal,
    credentials: { pro: 'analyst-key-value-not-real-1234567890' },
    reservePro: async () => { throw new Error('should not reserve'); },
    store: {
      async getState(_key, _fallback, passed) {
        assert.equal(passed, signal);
        const error = new Error('timed out');
        error.name = 'AbortError';
        throw error;
      },
      async putState() { throw new Error('should not write'); },
    },
    fetchImpl: async () => { fetched += 1; return { ok: true, status: 200, text: async () => body() }; },
  }));
  assert.equal(fetched, 0);
});
