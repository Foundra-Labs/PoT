import assert from 'node:assert/strict';
import test from 'node:test';
import { publicError } from '../lib/proof/public-error.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';

test('a missing system_state table is created and never returned as the user message', async () => {
  assert.equal(publicError(new Error('D1_ERROR: no such table: system_state: SQLITE_ERROR')), 'Saved investigation storage is not ready. The on-chain read can be tried again.');
  assert.equal(publicError('Paste a token, wallet, or @handle.'), 'Paste a token, wallet, or @handle.');
  let created = false;
  const db = { prepare(sql) { return { bind() { return this; }, async first() { if (!created && /FROM system_state/.test(sql)) throw new Error('D1_ERROR: no such table: system_state: SQLITE_ERROR'); return null; }, async run() { if (/CREATE TABLE IF NOT EXISTS system_state/.test(sql)) created = true; return { meta: { changes: 1 } }; } }; } };
  const store = new EvidenceStore(db);
  assert.equal(await store.getState('early-scanner'), null);
  assert.equal(created, true);
});
