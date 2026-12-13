import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupHref, lookupFromSearch, relatedLookup, reviewLookupHref, shouldReviewLookup } from '../lib/proof/lookup-links.mjs';
const wallet = '11111111111111111111111111111111';
const trader = '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5';
const mint = '7nboxzDKCmTcG95ikUVqBhEDBBDDZpHeSgsyrNtspump';

test('shareable wallet and token links round-trip with their lookup type', () => {
  for (const target of [{ kind: 'wallet', address: trader }, { kind: 'token', address: mint }]) {
    assert.deepEqual(lookupFromSearch(lookupHref(target).slice(1)), target);
  }
  assert.equal(lookupHref({ kind: 'token', address: 'FICTIONAL-MINT' }), null);
  assert.equal(lookupFromSearch('?case=wallet&address=//elsewhere'), null);
});

test('related lookups keep token mints and participating wallets in their own scopes', () => {
  const report = { kind: 'token', address: mint, positions: [{ wallet: trader, mint }] };
  assert.equal(relatedLookup(report, 'wallet', trader), true);
  assert.equal(relatedLookup(report, 'wallet', wallet), false);
  assert.equal(relatedLookup(report, 'token', trader), false);
  assert.equal(relatedLookup(report, 'token', mint), true);
});

test('flow, funding and launch evidence can identify valid linked targets', () => {
  assert.equal(relatedLookup({ flow: { transfers: [{ source: wallet, destination: trader, asset: mint }] } }, 'token', mint), true);
  assert.equal(relatedLookup({ funding: { groups: [{ source: wallet, wallets: [trader] }] } }, 'wallet', wallet), true);
  assert.equal(relatedLookup({ launches: [{ payer: trader }] }, 'wallet', trader), true);
});

test('exit trail recipients and mints can be opened directly from the case', () => {
  for (const report of [{ exitTransfers: [{ recipient: trader, mint }] }, { exitTrail: { routes: [{ recipient: trader, mint }] } }]) {
    assert.equal(relatedLookup(report, 'wallet', trader), true);
    assert.equal(relatedLookup(report, 'token', mint), true);
    assert.equal(relatedLookup(report, 'wallet', wallet), false);
  }
});

test('review links preserve exact target and opt out of automatic investigations', () => {
  for (const target of [{ kind: 'wallet', address: trader }, { kind: 'token', address: mint }]) {
    const href = reviewLookupHref(target);
    assert.deepEqual(lookupFromSearch(href.slice(1)), target);
    assert.equal(shouldReviewLookup(href.slice(1)), true);
    assert.equal(shouldReviewLookup(lookupHref(target).slice(1)), false);
  }
  assert.equal(reviewLookupHref({ kind: 'wallet', address: 'wrong' }), null);
  assert.equal(shouldReviewLookup('?review=0'), false);
});
