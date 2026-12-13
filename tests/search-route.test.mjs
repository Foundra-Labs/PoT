import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { searchRoute } from '../lib/proof/search-route.mjs';

const mint = encode58(new Uint8Array(32).fill(3));
const wallet = encode58(new Uint8Array(32).fill(4));

test('search routes a mint link, a wallet link, a handle, and a raw address', () => {
  assert.equal(searchRoute('https://solscan.io/token/' + mint).href, '/?case=token&address=' + mint);
  assert.equal(searchRoute('https://solscan.io/account/' + wallet).href, '/?case=wallet&address=' + wallet);
  assert.equal(searchRoute('@Trader_1').href, '/?view=terminal&q=' + encodeURIComponent('@trader_1'));
  assert.equal(searchRoute(mint).href, '/?view=terminal&detect=' + mint);
  assert.equal(searchRoute('$SOL').href, '/?view=terminal&q=' + encodeURIComponent('$SOL'));
  assert.equal(searchRoute('').href, null);
  assert.match(searchRoute('').message, /Paste a token/);
  assert.match(searchRoute('https://example.com/nope').message, /not a Solana/);
  assert.ok(searchRoute('https://example.com/nope').href.startsWith('/?view=terminal&q='));
});
