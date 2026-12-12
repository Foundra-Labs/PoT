import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { markExactTicker, mergeSearchPosts, searchPosts } from '../lib/proof/x-search.ts';
import { acceptEvidenceSummary, buildXEvidence, CASHTAG_COLLISION, classifyMatch, observedMintEvents, xEvidenceReceipt, X_EVIDENCE_FORMAT } from '../lib/proof/x-evidence.ts';

const mint = 'hGenTvzmwK6VxwCsNXabhmrdiByCpENiyyxFyNYpump';
const other = 'R9Gr9oUoJYPSoudnAgWDQX1HY3Cbv3LQujToNE6pump';
const signature = encode58(new Uint8Array(64).fill(9));
const otherSignature = encode58(new Uint8Array(64).fill(4));
const wallet = encode58(new Uint8Array(32).fill(3));
const createdAt = '2026-11-30T20:00:00.000Z';
const window = { from: '2026-11-23T20:00:00.000Z', to: createdAt, tickerFrom: '2026-11-23T20:00:00.000Z', tickerTo: createdAt };

function post(id, fields) {
  return { id, url: 'https://x.com/analyst/status/' + id, createdAt, handle: 'analyst', tradeClaim: null, ...fields };
}
function search(posts, extra = {}) {
  return { posts, status: 'available', capped: false, exactCoverage: 'complete', tickerCoverage: 'complete', ...window, ...extra };
}
const observed = [{ signature, wallet, side: 'buy', mint, status: 'observed' }];

test('match type distinguishes exact mint, cashtag only, and both', () => {
  assert.equal(classifyMatch({ match: 'address', cashtagMatch: false }), 'exact-mint');
  assert.equal(classifyMatch({ match: 'address', cashtagMatch: true }), 'both');
  assert.equal(classifyMatch({ match: 'cashtag', cashtagMatch: true }), 'cashtag-only');
  assert.equal(classifyMatch({ match: 'other' }), null);
  const table = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], search: search([
    post('1900000000000000001', { excerpt: 'launch ' + mint, match: 'address', cashtagMatch: false }),
    post('1900000000000000002', { excerpt: mint + ' $ABR', match: 'address', cashtagMatch: true, createdAt: '2026-11-30T19:00:00.000Z' }),
    post('1900000000000000003', { excerpt: '$ABR dividend', match: 'cashtag', cashtagMatch: true, createdAt: '2026-11-30T21:00:00.000Z' }),
  ]) });
  assert.deepEqual(table.rows.map(row => row.matchType), ['exact-mint', 'both', 'cashtag-only']);
  assert.deepEqual(table.exactRows.map(row => row.matchType), ['exact-mint', 'both']);
  assert.equal(table.cashtagRows.length, 1);
});

test('cashtag-only rows are flagged for shared tickers and when the post cannot be tied to this mint', () => {
  const cashtag = post('1900000000000000003', { excerpt: '$ABR dividend', match: 'cashtag', cashtagMatch: true });
  const exact = post('1900000000000000001', { excerpt: mint, match: 'address', cashtagMatch: false });
  const shared = buildXEvidence({ mint, cashtag: '$ABR', collisions: [other], search: search([exact, cashtag]) });
  assert.equal(shared.cashtagRows[0].collision.flag, CASHTAG_COLLISION);
  assert.equal(shared.cashtagRows[0].collision.reason, 'shared-ticker');
  assert.deepEqual(shared.cashtagRows[0].collision.otherMints, [other]);
  assert.equal(shared.exactRows[0].collision, null);
  assert.equal(shared.coverage.collisionCheck, 'shared');
  const untied = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], search: search([cashtag]) });
  assert.equal(untied.rows[0].collision.reason, 'untied');
  assert.equal(untied.rows[0].collision.flag, CASHTAG_COLLISION);
  const missed = buildXEvidence({ mint, cashtag: '$ABR', collisions: null, search: search([cashtag]) });
  assert.equal(missed.rows[0].collision.reason, 'check-unavailable');
  assert.match(missed.coverage.statement, /could not be checked/);
  const both = buildXEvidence({ mint, cashtag: '$ABR', collisions: [other], search: search([
    post('1900000000000000002', { excerpt: mint + ' $ABR', match: 'address', cashtagMatch: true }),
  ]) });
  assert.equal(both.rows[0].matchType, 'both');
  assert.equal(both.rows[0].collision, null);
});

test('a row has no on-chain link unless the post or an already observed event supplies that signature', () => {
  const exact = post('1900000000000000001', { excerpt: 'launch ' + mint, match: 'address' });
  const table = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], observed, search: search([exact]) });
  assert.equal(table.rows[0].link.state, 'unverified');
  assert.equal(table.rows[0].link.detail, 'no on-chain link');
  assert.equal(table.rows[0].link.signature, null);
  assert.equal(table.rows[0].establishes.status, 'observed');
  const mentioned = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], search: search([
    post('1900000000000000004', { excerpt: mint + ' https://solscan.io/tx/' + signature, match: 'address' }),
  ]) });
  assert.equal(mentioned.rows[0].link.state, 'linked');
  assert.equal(mentioned.rows[0].link.signature, signature);
  assert.equal(mentioned.rows[0].link.basis, 'post-text');
  assert.equal(mentioned.rows[0].link.evidence, 'unknown');
  const [claimed] = searchPosts({ data: [{ id: '1900000000000000005', text: mint + ' bought by ' + wallet, created_at: createdAt,
    entities: { urls: [{ expanded_url: 'https://solscan.io/tx/' + signature }] } }] }, mint, '$ABR', createdAt);
  const matched = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], observed, search: search([claimed]) });
  assert.equal(matched.rows[0].link.basis, 'matched-trade');
  assert.equal(matched.rows[0].link.signature, signature);
  const foreign = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], search: search([exact]),
    observed: [{ ...observed[0], mint: other }] });
  assert.equal(foreign.rows[0].link.signature, null);
  const ambiguous = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], observed, search: search([
    post('1900000000000000006', { excerpt: wallet + ' ' + mint, match: 'address' }),
  ]) });
  assert.equal(ambiguous.rows[0].link.basis, 'observed-event');
  assert.equal(ambiguous.rows[0].link.signature, signature);
  const many = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], search: search([
    post('1900000000000000007', { excerpt: wallet + ' ' + mint, match: 'address' }),
  ]), observed: [observed[0], { ...observed[0], signature: otherSignature }] });
  assert.equal(many.rows[0].link.state, 'unverified');
});

test('coverage states the window, retrieved posts, truncation, and provider rate limits', () => {
  const limited = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], search: search([
    post('1900000000000000001', { excerpt: mint, match: 'address' }),
  ], { capped: true, exactCoverage: 'limited', status: 'partial', rateLimited: false }) });
  assert.match(limited.coverage.statement, /Exact-mint search: 2026-11-23 20:00:00 UTC to 2026-11-30 20:00:00 UTC/);
  assert.match(limited.coverage.statement, /Posts retrieved: 1/);
  assert.match(limited.coverage.statement, /truncated/);
  assert.match(limited.coverage.statement, /Results are partial/);
  assert.equal(limited.coverage.truncated, true);
  const blocked = buildXEvidence({ mint, cashtag: '$ABR', collisions: null, search: search([], {
    status: 'unavailable', exactCoverage: 'unavailable', tickerCoverage: 'unavailable', tickerStatus: 'unavailable',
    rateLimited: true, tickerRateLimited: true, providerError: 'X API rate limit or daily search allowance reached.',
  }) });
  assert.match(blocked.coverage.statement, /Provider rate limit: X API rate limit or daily search allowance reached/);
  assert.match(blocked.coverage.statement, /Posts retrieved: 0/);
  const offline = buildXEvidence({ mint, cashtag: null, collisions: undefined, search: { posts: [], status: 'unconfigured', capped: false } });
  assert.match(offline.coverage.statement, /X API is not connected/);
  assert.match(offline.coverage.statement, /Cashtag search was not run/);
  assert.equal(offline.rows.length, 0);
});

test('a model summary may cite only posts and linked signatures from the table', () => {
  const table = buildXEvidence({ mint, cashtag: '$ABR', collisions: [other], search: search([
    post('1900000000000000004', { excerpt: mint + ' https://solscan.io/tx/' + signature, match: 'address' }),
    post('1900000000000000003', { excerpt: '$ABR', match: 'cashtag', cashtagMatch: true }),
  ]) });
  const [linked, cashtag] = [table.exactRows[0], table.cashtagRows[0]];
  const accepted = acceptEvidenceSummary('Observed post ' + linked.url + ' in a bounded sample. Signature ' + signature + '.', [linked.url], table.rows);
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.citations, [linked.url]);
  assert.equal(acceptEvidenceSummary('See https://x.com/other/status/1900000000000000099', [], table.rows).ok, false);
  assert.equal(acceptEvidenceSummary(cashtag.url + ' signature ' + otherSignature, [cashtag.url], table.rows).ok, false);
  assert.equal(acceptEvidenceSummary('No citation in a bounded sample.', [], table.rows).ok, false);
  const receipt = xEvidenceReceipt(table, { status: 'unavailable', error: 'Grok summary unavailable.' });
  assert.equal(receipt.format, X_EVIDENCE_FORMAT);
  assert.match(receipt.note, /unverified/);
  assert.equal(receipt.summary.status, 'unavailable');
});

test('same-post searches keep an exact match and a cashtag mention as both', () => {
  const id = '1900000000000000008';
  const base = post(id, { excerpt: mint, match: 'cashtag', cashtagMatch: true, createdAt, source: 'x-api', author: null, metrics: {}, fetchedAt: createdAt });
  const [merged] = mergeSearchPosts([[base], [{ ...base, match: 'address', cashtagMatch: false }]]);
  assert.equal(merged.match, 'address');
  assert.equal(merged.cashtagMatch, true);
  assert.equal(classifyMatch(merged), 'both');
});

test('expanded links keep a signature that the visible excerpt dropped, and a truncated cashtag still counts as both', () => {
  const rows = searchPosts({ data: [{ id: '1900000000000000011', text: mint + ' ' + 'long post '.repeat(50),
    created_at: createdAt, entities: { urls: [{ expanded_url: 'https://solscan.io/tx/' + signature }] } }] }, mint, '$ABR', createdAt);
  const table = buildXEvidence({ mint, search: search(rows), cashtag: null });
  assert.equal(table.rows[0].link.signature, signature);
  assert.equal(table.rows[0].link.basis, 'post-text');
  const ambiguous = { ...rows[0], references: { signatures: [signature, otherSignature], wallets: [] } };
  const oneConfirmed = buildXEvidence({ mint, search: search([ambiguous]), cashtag: null, observed });
  assert.equal(oneConfirmed.rows[0].link.signature, signature);
  assert.equal(oneConfirmed.rows[0].link.state, 'linked');
  const neither = buildXEvidence({ mint, search: search([ambiguous]), cashtag: null });
  assert.equal(neither.rows[0].link.state, 'unverified');
  const text = mint + ' ' + 'long post '.repeat(50) + ' $ABR';
  const posts = searchPosts({data:[{id:'1900000000000000014',text,created_at:createdAt}]}, mint, null, createdAt);
  assert.equal(posts[0].excerpt.includes('$ABR'), false);
  assert.equal(posts[0].cashtagMatch, false);
  assert.equal(markExactTicker(posts, '$ABR')[0].cashtagMatch, true);
  assert.equal(classifyMatch(markExactTicker(posts, '$ABR')[0]), 'both');
  assert.equal(markExactTicker(posts, '$OTHER')[0].cashtagMatch, false);
});

test('observed events from another mint are not eligible links', () => {
  const events = observedMintEvents({ address: mint, events: [
    observed[0], { ...observed[0], mint: other }, { signature: 'short', mint, status: 'observed' }, { ...observed[0], status: 'inferred' },
  ] });
  assert.deepEqual(events, [observed[0]]);
});
