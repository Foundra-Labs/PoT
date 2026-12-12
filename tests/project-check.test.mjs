import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
const resolver = registerHooks({ resolve(specifier, context, next) {
  return next(['./newly-bonded', './setup-risk'].includes(specifier) ? specifier + '.ts' : specifier, context);
} });
const { evidenceUrl, projectReview } = await import('../lib/proof/project-check.ts');
const { retainRiskFindings } = await import('../lib/proof/setup-risk.ts');
resolver.deregister();

const token = { mint: 'So11111111111111111111111111111111111111112', pool: '11111111111111111111111111111111',
  market: { marketCap: 125000, fdv: 2000000, liquidity: 30000, volume: 50000, priceChange: 30, buys: 40, sells: 20 } };

test('market activity leaves project claims and independent buyers unverified', () => {
  const review = projectReview(token, 'solana', true, { checkedAt: 1000, checks: [
    { title: 'Authority', detail: 'Reported revoked', level: 'observed' },
  ] }, 1010);
  assert.equal(review.unknown, 3);
  assert.equal(review.concerns.length, 0);
  assert.match(review.questions.join(' '), /does not verify/);
  assert.match(review.marketEvidence.find(row => row.title === 'Buy and sell transactions').detail, /not unique people/);
  assert.equal('score' in review, false);
});

test('FDV cannot fill a missing market cap and absent counts are not zero sells', () => {
  const review = projectReview({ ...token, market: { ...token.market, marketCap: null, sells: null } }, 'solana', true, undefined, 1010);
  assert.equal(review.marketEvidence.find(row => row.title === 'Reported market cap').level, 'unknown');
  assert.equal(review.marketEvidence.find(row => row.title === 'Buy and sell transactions').level, 'unknown');
  assert.equal(review.concerns.length, 0);
});

test('a stale check retains adverse evidence and cannot carry forward old reassurance', () => {
  const review = projectReview(token, 'solana', false, { checkedAt: 100, checks: [
    { title: 'Pool lock', detail: 'Previously locked', level: 'observed' },
    { title: 'Supply concentration', detail: 'Large sampled holder', level: 'avoid', url: 'javascript:alert(1)' },
  ] }, 1010);
  assert.equal(review.riskFresh, false);
  assert.equal(review.observed.length, 0);
  assert.equal(review.critical, true);
  assert.equal(review.riskEvidence[0].url, undefined);
  assert.match(review.riskEvidence[0].detail, /Previously flagged/);
  assert.ok(review.riskEvidence.some(row => row.level === 'unknown'));
});

test('future or saved risk data cannot imply a current completed check', () => {
  for (const risk of [{ checkedAt: 1011, checks: [] }, { checkedAt: 1000, saved: true, checks: [] }]) {
    const review = projectReview(token, 'solana', true, risk, 1010);
    assert.equal(review.riskFresh, false);
    assert.ok(review.riskEvidence.some(row => row.level === 'unknown'));
  }
});

test('evidence links reject active or credential-bearing URLs', () => {
  assert.equal(evidenceUrl('javascript:alert(1)'), undefined);
  assert.equal(evidenceUrl('https://user:secret@example.com'), undefined);
  assert.equal(evidenceUrl('https://example.com/report'), 'https://example.com/report');
});

test('known launch buyout remains visible before risk sources return or when market data expires', () => {
  for (const fresh of [true, false]) {
    const review = projectReview({ ...token, sameSecond: true }, 'solana', fresh, undefined, 1010);
    assert.equal(review.critical, true);
    assert.ok(review.concerns.some(row => row.title === 'Curve bought out at launch'));
    assert.ok(review.riskEvidence.some(row => row.level === 'unknown'));
  }
});

test('market evidence links point to the correct provider and pool route', () => {
  const dex = projectReview(token, 'solana', true, undefined, 1010);
  const gecko = projectReview({ ...token, marketSource: 'GeckoTerminal' }, 'solana', true, undefined, 1010);
  assert.equal(new URL(dex.marketEvidence[0].url).pathname, '/solana/' + token.pool);
  assert.equal(new URL(gecko.marketEvidence[0].url).pathname, '/solana/pools/' + token.pool);
});

test('an unknown recheck cannot hide a retained same-title adverse finding', () => {
  const risk = retainRiskFindings({ checkedAt: 900, checks: [
    { title: 'Early-buyer concentration', detail: '60% at launch.', level: 'avoid', source: 'PumpData' },
  ] }, { checkedAt: 1000, checks: [
    { title: 'Early-buyer concentration', detail: 'Unavailable.', level: 'unknown', source: 'PumpData' },
  ] });
  const review = projectReview(token, 'solana', true, risk, 1010);
  assert.equal(review.critical, true);
  assert.ok(review.concerns.some(row => row.title === 'Early-buyer concentration'));
});
