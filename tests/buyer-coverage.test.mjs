import test from 'node:test';
import assert from 'node:assert/strict';
import {
  uniqueBuyerCoverage, blockSampleCoverage, savedBuyerCoverage, rankedBuyerCoverage,
  marketWindowBuyerCoverage, tokenScanBuyerCoverage, deepLaunchBuyerCoverage, ensureBuyerCoverage,
} from '../lib/proof/buyer-coverage.mjs';

const start = '2026-12-01T04:00:00.000Z';
const end = '2026-12-01T04:00:08.000Z';

test('a fully read window is complete and names the sample size and UTC bounds', () => {
  const coverage = uniqueBuyerCoverage({
    examined: 40, available: 40, unit: 'transactions', signaturesExamined: 40, signaturesAvailable: 40,
    requestedStart: start, requestedEnd: end, coveredStart: start, coveredEnd: end, observedBuyers: 0,
  });
  assert.equal(coverage.partial, false);
  assert.equal(coverage.complete, true);
  assert.equal(coverage.countLabel, 'Unique buyers');
  assert.match(coverage.statement, /Unique buyers: 0\./);
  assert.match(coverage.statement, /Transactions examined: 40 of 40/);
  assert.match(coverage.statement, /Signatures examined: 40 of 40/);
  assert.match(coverage.statement, /Window covered: 2026-12-01 04:00:00 UTC to 2026-12-01 04:00:08 UTC/);
  assert.match(coverage.statement, /Requested window: 2026-12-01 04:00:00 UTC to 2026-12-01 04:00:08 UTC/);
  assert.match(coverage.statement, /Coverage is complete for this window/);
  assert.doesNotMatch(coverage.statement, /Partial coverage/);
  assert.doesNotMatch(coverage.statement, /not a complete unique-buyer total/);
});

test('sampled, truncated, rate-limited, capped, and provider-error reads raise a partial flag with the reason', () => {
  const sampled = blockSampleCoverage({
    blocks: [{ slot: 1, time: 1_764_700_800 }, { slot: 2, time: 1_764_700_808 }],
    requested: 2, unreadable: 0, transactionsExamined: 40, signaturesExamined: 38,
  }, { ranked: 35, shown: 20, observedBuyers: 14 });
  assert.equal(sampled.partial, true);
  assert.equal(sampled.complete, false);
  assert.equal(sampled.comparable, true);
  assert.equal(sampled.countLabel, 'Unique buyers in this sample');
  assert.ok(sampled.reasons.some(reason => reason.code === 'sampled'));
  assert.ok(sampled.reasons.some(reason => reason.code === 'cap'));
  assert.match(sampled.statement, /Transactions examined: 40 of 40/);
  assert.match(sampled.statement, /Signatures examined: 38/);
  assert.match(sampled.statement, /Blocks read: 2 of 2/);
  assert.match(sampled.statement, /2025-12-02 18:40:00 UTC to 2025-12-02 18:40:08 UTC/);
  assert.match(sampled.statement, /ranking shows 20 of 35/);
  assert.match(sampled.statement, /not a complete unique-buyer total/);
  assert.match(sampled.statement, /same block sample/);
  assert.doesNotMatch(sampled.statement, /Coverage is complete/);

  const unread = blockSampleCoverage({
    blocks: [{ slot: 4, time: 1_764_700_800 }], requested: 8, unreadable: 7,
    transactionsExamined: 12, signaturesExamined: 12,
  });
  assert.equal(unread.partial, true);
  assert.match(unread.statement, /Transactions examined: 12\./);
  assert.match(unread.statement, /This read does not include a total beyond it/);
  assert.match(unread.statement, /7 of 8 requested finalized blocks could not be read/);
  assert.match(unread.statement, /Blocks read: 1 of 8/);

  const truncated = uniqueBuyerCoverage({ examined: 12, available: 40, unit: 'transactions', requestedStart: start, requestedEnd: end, coveredStart: start, coveredEnd: end });
  assert.equal(truncated.partial, true);
  assert.ok(truncated.reasons.some(reason => reason.code === 'truncated'));
  assert.match(truncated.statement, /12 of 40/);

  const limited = uniqueBuyerCoverage({ examined: 0, available: null, rateLimited: true, rateLimitDetail: 'Market source cooling down. Try again in 30 seconds.', coveredEnd: end });
  assert.equal(limited.partial, true);
  assert.ok(limited.reasons.some(reason => reason.code === 'rate-limited'));
  assert.match(limited.statement, /Market source cooling down\. Try again in 30 seconds/);
  assert.match(limited.statement, /Transactions examined: 0/);

  const capped = uniqueBuyerCoverage({ examined: 2000, available: null, capHit: true, capDetail: 'The scan stopped at 2,000 indexed rows.', coveredEnd: end });
  assert.ok(capped.reasons.some(reason => reason.code === 'cap'));
  assert.match(capped.statement, /stopped at 2,000 indexed rows/);

  const failed = uniqueBuyerCoverage({ examined: 0, providerError: 'Finalized blocks unavailable', coveredStart: null, coveredEnd: null });
  assert.equal(failed.partial, true);
  assert.equal(failed.complete, false);
  assert.ok(failed.reasons.some(reason => reason.code === 'provider-error' && reason.detail === 'Finalized blocks unavailable'));
  assert.doesNotMatch(failed.statement, /not recorded/);
  assert.match(failed.statement, /Partial coverage: Finalized blocks unavailable/);
});

test('a shorter covered window is partial and both clocks are shown', () => {
  const coverage = uniqueBuyerCoverage({
    examined: 8, available: 8, requestedStart: start, requestedEnd: '2026-12-01T05:00:00.000Z',
    coveredStart: '2026-12-01T04:40:00.000Z', coveredEnd: '2026-12-01T05:00:00.000Z',
  });
  assert.equal(coverage.partial, true);
  assert.ok(coverage.reasons.some(reason => reason.code === 'short-window'));
  assert.match(coverage.statement, /Window covered: 2026-12-01 04:40:00 UTC to 2026-12-01 05:00:00 UTC/);
  assert.match(coverage.statement, /Requested window: 2026-12-01 04:00:00 UTC to 2026-12-01 05:00:00 UTC/);
  assert.match(coverage.statement, /shorter than the requested window/);
});

test('rankings with different coverage are not treated as one complete count', () => {
  const young = { createdAt: 1_800_000_000 - 60, txns: { h24: { buyers: 4, sells: 1 } } };
  const old = { createdAt: 1_700_000_000, txns: { h1: { buyers: 9, sells: 2 }, h24: { buyers: 20, sells: 3 } } };
  const missing = { createdAt: 1_700_000_000, txns: { h24: { buys: 9, sells: 2 } } };
  const mixed = rankedBuyerCoverage({
    checkedAt: 1_800_000_000, poolsScanned: 25, windowKey: 'h24', rows: [young, old, missing], qualified: 25, shown: 3,
  });
  assert.equal(mixed.partial, true);
  assert.equal(mixed.comparable, false);
  assert.equal(mixed.unit, 'pools');
  assert.match(mixed.statement, /Pools examined: 25/);
  assert.match(mixed.statement, /Do not compare their unique-buyer figures/);
  assert.match(mixed.statement, /missing count is not zero/);
  assert.match(mixed.statement, /younger than the requested window/);
  assert.doesNotMatch(mixed.statement, /Coverage is complete/);

  const shared = rankedBuyerCoverage({
    checkedAt: 1_800_000_000, partial: true, poolsScanned: 10, poolsAvailable: 80, windowKey: 'h1',
    rows: [old, { ...old, mint: 'other' }], qualified: 2, shown: 2, rateLimited: true,
  });
  assert.equal(shared.comparable, true);
  assert.ok(shared.reasons.some(reason => reason.code === 'rate-limited'));
  assert.ok(shared.reasons.some(reason => reason.code === 'truncated'));
  assert.match(shared.statement, /10 of 80/);
  assert.match(shared.statement, /same unique-buyer coverage/);
  assert.match(shared.statement, /not a complete unique-buyer total/);
});

test('newly seen in a sample is not described as a newly created account', () => {
  const seen = uniqueBuyerCoverage({
    examined: 6, available: 6, countBasis: 'newly-seen-in-sample', observedBuyers: 2,
    coveredStart: start, coveredEnd: end,
  });
  assert.equal(seen.countLabel, 'Newly seen in this sample');
  assert.match(seen.statement, /not evidence the account was newly created/);
  assert.doesNotMatch(seen.statement, /successful system create/);

  const created = uniqueBuyerCoverage({
    examined: 6, available: 6, countBasis: 'newly-created-account', observedBuyers: 2,
    coveredStart: start, coveredEnd: end,
  });
  assert.equal(created.countLabel, 'Newly created accounts');
  assert.match(created.statement, /successful system create instruction was observed/);
  assert.equal(created.partial, false);
});

test('unknown, empty, and inconsistent samples do not become a complete buyer total', () => {
  const unknown = uniqueBuyerCoverage({});
  assert.equal(unknown.partial, true);
  assert.equal(unknown.complete, false);
  assert.ok(unknown.reasons.some(reason => reason.code === 'unknown-sample'));
  assert.match(unknown.statement, /Sample size was not returned/);
  assert.doesNotMatch(unknown.statement, /not recorded/);

  const empty = uniqueBuyerCoverage({ examined: 0, available: 0, coveredStart: start, coveredEnd: end, observedBuyers: 0 });
  assert.equal(empty.partial, false);
  assert.equal(empty.complete, true);
  assert.match(empty.statement, /Transactions examined: 0 of 0/);
  assert.match(empty.statement, /Unique buyers: 0/);

  const broken = uniqueBuyerCoverage({ examined: -1, available: 4, observedBuyers: 9 });
  assert.equal(broken.partial, true);
  assert.equal(broken.complete, false);
  assert.equal(broken.examined, null);
  assert.equal(broken.observedBuyers, null);
  assert.match(broken.statement, /not a usable count/);
  assert.doesNotMatch(broken.statement, /Unique buyers: 9/);

  const reversed = uniqueBuyerCoverage({ examined: 3, available: 1 });
  assert.ok(reversed.reasons.some(reason => reason.detail.includes('larger than the reported total')));
});

test('saved, token, and deep-launch buyer counts keep partial coverage when the scan is bounded', () => {
  const saved = savedBuyerCoverage({
    buyers: 14, requested: 8, slots: [1, 2, 3, 4, 5, 6, 7, 8], observedAt: end,
  });
  assert.equal(saved.observedBuyers, 14);
  assert.equal(saved.partial, true);
  assert.match(saved.statement, /Unique buyers in this sample: 14/);
  assert.match(saved.statement, /Blocks read: 8 of 8/);
  assert.match(saved.statement, /does not record how many transactions/);
  assert.match(saved.statement, /through 2026-12-01 04:00:08 UTC/);
  assert.equal(ensureBuyerCoverage({ buyers: 14, requested: 8, slots: [1] }).reasons.some(reason => reason.code === 'provider-error'), true);
  const stored = uniqueBuyerCoverage({ examined: 3, available: 3, coveredStart: start, coveredEnd: end });
  assert.equal(ensureBuyerCoverage({ buyerCoverage: stored }), stored);

  const scan = tokenScanBuyerCoverage({
    decoded: 18, window: 'Up to 120 early and 40 recent successful mint-address transactions',
    eventStart: start, eventEnd: end, observedBuyers: 5, filtersActive: true,
    warnings: ['The early transaction window was unavailable.'],
  });
  assert.equal(scan.partial, true);
  assert.ok(scan.reasons.some(reason => reason.code === 'cap'));
  assert.ok(scan.reasons.some(reason => reason.code === 'truncated'));
  assert.ok(scan.reasons.some(reason => reason.code === 'provider-error'));
  assert.match(scan.statement, /Transactions examined: 18/);
  assert.match(scan.statement, /Filters are applied/);
  assert.match(scan.statement, /early transaction window was unavailable/);
  assert.match(scan.statement, /Unique buyers in this sample: 5/);

  const depth = deepLaunchBuyerCoverage({ status: 'limit', decoded: 1800, fetched: 2000, asOf: Date.parse(end) / 1000, buyers: [{}, {}, {}] });
  assert.equal(depth.observedBuyers, 3);
  assert.ok(depth.reasons.some(reason => reason.code === 'cap'));
  assert.match(depth.statement, /Signatures examined: 2,000 of 2,000/);
  assert.match(depth.statement, /slots \+0 through \+24/);
  assert.equal(deepLaunchBuyerCoverage(null), null);
  const running = deepLaunchBuyerCoverage({ status: 'scanning', decoded: 10, fetched: 10, asOf: Date.parse(end) / 1000, buyers: [] });
  assert.match(running.statement, /still running/);
  assert.match(running.statement, /Unique buyers in this sample: 0/);
});

test('one pool reports an unreported buyer count as missing rather than zero', () => {
  const market = marketWindowBuyerCoverage({
    checkedAt: 1_800_000_000, createdAt: 1_800_000_000 - 86_400, txns: { h24: { buys: 18, sells: 12 } },
  }, 'h24', 'partial');
  assert.equal(market.partial, true);
  assert.equal(market.observedBuyers, null);
  assert.match(market.statement, /not reported/);
  assert.match(market.statement, /not zero/);
  assert.match(market.statement, /Pools examined: 1/);
  assert.match(market.statement, /one pool/);
  assert.match(market.statement, /partial data/);
  const reported = marketWindowBuyerCoverage({
    checkedAt: 1_800_000_000, createdAt: 1_800_000_000 - 30, txns: { m5: { buyers: 2, buys: 2, sells: 1 } },
  }, 'm5', 'complete');
  assert.match(reported.statement, /Unique buyers in this sample: 2/);
  assert.ok(reported.reasons.some(reason => reason.code === 'short-window'));
  assert.equal(marketWindowBuyerCoverage(null, 'h24', 'unavailable'), null);
});

test('a block sample counts unread slots separately from transactions that were examined', async () => {
  const { collectSample, selectSampleSlots, heliusCreditsForRefresh, SAMPLE_SLOT_TARGET } = await import('../lib/proof/active-wallets.mjs');
  const readable = { blockTime: 1_764_700_800, transactions: [
    { transaction: { signatures: ['sig-a'], message: { accountKeys: [], instructions: [] } }, meta: { err: null } },
    { transaction: { signatures: ['sig-b'], message: { accountKeys: [], instructions: [] } }, meta: { err: null } },
  ] };
  const methods = [];
  const rpc = async (method, params) => {
    methods.push(method);
    if (method === 'getSlot') return 4;
    if (method === 'getBlocks') throw Error('a range scan is not used');
    return params[0] === 2 ? readable : null;
  };
  const sample = await collectSample(rpc, 1);
  assert.deepEqual(sample.plan, selectSampleSlots(4, 1));
  assert.deepEqual(sample.plan.slots, [4, 2]);
  assert.equal(methods.includes('getBlocks'), false);
  assert.equal(methods.filter(method => method === 'getBlock').length, 2);
  assert.equal(sample.requested, 2);
  assert.equal(sample.unreadable, 1);
  assert.equal(sample.transactionsExamined, 2);
  assert.equal(sample.signaturesExamined, 2);
  assert.equal(sample.blocks.length, 1);
  const coverage = blockSampleCoverage(sample, { ranked: 1, shown: 1 });
  assert.equal(coverage.partial, true);
  assert.match(coverage.statement, /Transactions examined: 2/);
  assert.match(coverage.statement, /Signatures examined: 2/);
  assert.match(coverage.statement, /Blocks read: 1 of 2/);
  assert.match(coverage.statement, /1 of 2 requested finalized blocks could not be read/);
  assert.match(coverage.statement, /Wallets seen buying in 1 of 2 evenly sampled slots/);
  assert.match(coverage.statement, /lower bounds/);
  assert.match(coverage.statement, /not a complete unique-buyer total/);
  const full = selectSampleSlots(2_000_000, 300);
  assert.equal(full.slots.length, SAMPLE_SLOT_TARGET);
  assert.equal(full.slots[0], 2_000_000);
  assert.deepEqual(selectSampleSlots(2_000_000, 300), full);
  assert.equal(full.slots[63], 2_000_000 - 63 * full.stride);
  assert.ok(full.slots[0] - full.slots.at(-1) >= 300_000 / 400);
  assert.ok(heliusCreditsForRefresh(full.slots.length) <= 70);
  assert.equal(heliusCreditsForRefresh(), 65);
});

test('coverage note renders partial, complete, empty, and failed states', async () => {
  const { createRequire } = await import('node:module');
  const { readFile } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const source = await readFile(new URL('../components/buyer-coverage-note.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
  const { default: BuyerCoverageNote } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  const partial = uniqueBuyerCoverage({ examined: 4, sampled: true, providerError: 'One block could not be read.' });
  const complete = uniqueBuyerCoverage({ examined: 4, available: 4, coveredStart: start, coveredEnd: end });
  const html = (props) => renderToStaticMarkup(createElement(BuyerCoverageNote, props));
  assert.match(html({ coverage: partial, className: 'coverage-note' }), /data-partial="true"/);
  assert.match(html({ coverage: partial }), /How this is counted/);
  assert.match(html({ coverage: partial }), /Counts are from this sample, not every buyer/);
  assert.doesNotMatch(html({ coverage: partial }), /not recorded|not a census|bounded sample|One block could not be read/);
  assert.match(html({ coverage: complete }), /data-complete="true"/);
  assert.match(html({ coverage: complete }), /Each buying wallet is counted once/);
  assert.match(html({ status: 'loading' }), /Checking buyer counts/);
  assert.equal(html({ status: 'empty' }), '');
  assert.match(html({ status: 'failed' }), /role="alert"/);
  assert.match(html({ status: 'failed' }), /Buyer counts did not load/);
  assert.match(html({ status: 'failed', unavailable: 'Market source cooling down.' }), /Market source cooling down/);
});
