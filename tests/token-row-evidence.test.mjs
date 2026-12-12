import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { setMarketTaskRetainer } from '../lib/proof/gecko-transport.mjs';
import { combineTokenEvidence, createPublicEvidenceReader, exactOpeningEvidence, KOL_ACTIVITY_LIMIT, kolTokenEvidence, launchTokenEvidence } from '../lib/proof/token-row-evidence.ts';

const now = 1_795_772_600;
const mint = encode58(new Uint8Array(32).fill(11));
const otherMint = encode58(new Uint8Array(32).fill(12));
const a = encode58(new Uint8Array(32).fill(13));
const b = encode58(new Uint8Array(32).fill(14));
const outsider = encode58(new Uint8Array(32).fill(15));
const iso = value => new Date(value * 1000).toISOString();
const launchesPath = '/launches/since.json?limit=500&check=1';
const tradesPath = (wallets = [a, b], since = now - 3600) =>
  '/trades/since.json?wallets=' + encodeURIComponent(wallets.join(',')) + '&since=' + since + '&min_sol=0';

function launchSnapshot() {
  return { path: launchesPath, checkedAt: now, data: {
    since: now - 600, to: iso(now), count: 1, more: false,
    tables_as_of: iso(now - 3600), recorder_filled_to: iso(now - 60),
    columns: ['mint', 'created', 'creator', 'buyers_first_10s', 'bundle_supply_share', 'migrated_at', 'source'],
    launches: [[mint, now - 120, a, 3, 0.12, null, 'fill']],
    check_columns: ['early_buy_share', 'launch_slot_buyout', 'graduated'], checks: [[0.19, false, false]],
  } };
}
const trade = (wallet = a, side = 'buy', venue = 'pumpswap', ts = now - 20, token = mint) =>
  ({ wallet, side, venue, ts, mint: token, sol: 1 });
function tradeSnapshot(rows = [], changes = {}) {
  return { path: tradesPath(), checkedAt: now, data: { since: now - 3600, as_of: iso(now),
    wallets: [a, b], min_sol: 0, kept_since: iso(now - 3 * 3600), more: false, count: rows.length, trades: rows, ...changes } };
}
const parseTrades = snapshot => kolTokenEvidence(snapshot, [a, b], iso(now - 1200), now);
const activityTrade = (patch = {}) => ({ ...trade(), slot: 123456, idx: 0, tokens: '250000000', ...patch });
const activity = (rows = [], changes = {}) => parseTrades(tradeSnapshot(rows, changes)).activity;
const signature = byte => encode58(new Uint8Array(64).fill(byte));
function openingSnapshot() {
  return { path: '/check/' + mint + '.json', checkedAt: now, data: { mint, checked_at: iso(now - 60), data_as_of: iso(now - 3600),
    launch: { mint, created: iso(now - 86400), bundle_at_creation: { buyers_first_10s: 2, supply_share: 0.79 } } } };
}

test('one exact-mint opening check preserves historical source time and actual zero without claiming a bundle', () => {
  const snapshot = openingSnapshot(), result = exactOpeningEvidence(mint, snapshot, now);
  assert.equal(result.openingCoverage.status, 'available');
  assert.equal(result.opening.mint, mint);
  assert.equal(result.opening.supplyShareAt10s, 0.79);
  assert.equal(result.opening.buyersFirst10s, 2);
  assert.equal(result.opening.sourceAsOf, now - 3600);
  assert.equal(result.openingCoverage.reportAt, now - 60);
  assert.equal(result.opening.checkedAt, now);
  assert.equal(Object.hasOwn(result.opening, 'bundled'), false);
  snapshot.data.launch.bundle_at_creation = { buyers_first_10s: 0, supply_share: 0 };
  assert.equal(exactOpeningEvidence(mint, snapshot, now).opening.supplyShareAt10s, 0);
});

test('opening checks explicitly identify settling and index-fill gaps instead of supplying empty or premature holdings', () => {
  let snapshot = openingSnapshot(); snapshot.data.launch.created = iso(now - 120);
  let result = exactOpeningEvidence(mint, snapshot, now);
  assert.equal(result.openingCoverage.status, 'awaiting-index');
  assert.match(result.openingCoverage.detail, /hourly fill/);
  assert.equal(result.opening, null);
  snapshot.data.launch.settling = true;
  assert.equal(exactOpeningEvidence(mint, snapshot, now).openingCoverage.status, 'settling');
  snapshot = openingSnapshot(); snapshot.data.launch.created = iso(now - 5);
  assert.equal(exactOpeningEvidence(mint, snapshot, now).openingCoverage.status, 'settling');
  snapshot = openingSnapshot(); delete snapshot.data.launch.bundle_at_creation.supply_share;
  assert.equal(exactOpeningEvidence(mint, snapshot, now).openingCoverage.status, 'unavailable');
});

test('opening checks reject mismatched identity, source, timestamps and contradictory values', () => {
  const mutations = [
    value => { value.data.mint = otherMint; }, value => { value.data.launch.mint = otherMint; },
    value => { value.path = '/check/' + otherMint + '.json'; }, value => { value.path = 'https://example.test/check/' + mint + '.json'; },
    value => { value.checkedAt = now + 60; }, value => { value.data.checked_at = iso(now + 60); },
    value => { value.data.data_as_of = iso(now + 60); }, value => { value.data.data_as_of = iso(now); },
    value => { value.data.launch.created = iso(now + 1); }, value => { value.data.launch.settling = 'false'; },
    value => { value.data.launch.bundle_at_creation.buyers_first_10s = 0; },
  ];
  for (const mutate of mutations) {
    const snapshot = openingSnapshot(); mutate(snapshot);
    const result = exactOpeningEvidence(mint, snapshot, now);
    assert.equal(result.opening, null);
    assert.equal(result.openingCoverage.status, 'invalid-response');
  }
  for (const key of ['checked_at', 'data_as_of']) {
    const snapshot = openingSnapshot(); delete snapshot.data[key];
    assert.equal(exactOpeningEvidence(mint, snapshot, now).openingCoverage.status, 'unavailable');
  }
  const old = openingSnapshot(); old.checkedAt = now - 181;
  assert.equal(exactOpeningEvidence(mint, old, now).openingCoverage.status, 'stale');
});

test('launch facts preserve identity, distinct opening metrics, and the actual historical source date', () => {
  const parsed = launchTokenEvidence(launchSnapshot(), now), row = parsed.tokens[mint];
  assert.equal(row.mint, mint);
  assert.equal(row.launchpad.basis, 'launch-record');
  assert.equal(row.launchpad.sourceAsOf, now - 60);
  assert.equal(row.launch.earlySourceAsOf, now - 60);
  assert.equal(row.launch.earlyBuyers, 3);
  assert.equal(row.launch.earlySupplyShare, 0.12);
  assert.equal(row.launch.earlyBuyShare, 0.19);
  assert.equal(row.launch.sourceAsOf, null, 'bulk live check does not attest its own source freshness');
  assert.equal(row.launch.queriedThrough, now);
  assert.equal(row.launch.graduated, false);
  assert.equal(Object.hasOwn(row, 'bundled'), false);
});

test('a fresh query end cannot refresh stale or absent underlying launch watermarks', () => {
  for (const watermark of [undefined, iso(now - 3600), iso(now + 86400)]) {
    const snapshot = launchSnapshot();
    snapshot.data.tables_as_of = watermark;
    snapshot.data.recorder_filled_to = watermark;
    snapshot.data.launches[0][6] = 'live';
    const parsed = launchTokenEvidence(snapshot, now);
    assert.equal(parsed.coverage.status, 'partial');
    assert.equal(parsed.coverage.queriedThrough, now);
    assert.notEqual(parsed.coverage.sourceAsOf, now);
    assert.equal(parsed.tokens[mint].launchpad.sourceAsOf, null);
    assert.equal(parsed.tokens[mint].launch.earlySupplyShare, null);
    assert.equal(parsed.tokens[mint].launch.earlyBuyShare, 0.19);
  }
});

test('early-holder values require a matching fill watermark and a full opening interval', () => {
  const snapshot = launchSnapshot();
  snapshot.data.recorder_filled_to = iso(now - 115);
  let row = launchTokenEvidence(snapshot, now).tokens[mint];
  assert.equal(row.launch.earlySupplyShare, null);
  assert.equal(row.launch.earlyBuyers, null);
  snapshot.data.recorder_filled_to = iso(now - 60);
  snapshot.data.launches[0][3] = 0;
  snapshot.data.launches[0][4] = 0;
  row = launchTokenEvidence(snapshot, now).tokens[mint];
  assert.equal(row.launch.earlySupplyShare, 0);
  assert.equal(row.launch.earlyBuyers, 0);
  snapshot.data.launches[0][4] = 0.3;
  assert.equal(launchTokenEvidence(snapshot, now).tokens[mint].launch.earlySupplyShare, null);
});

test('malformed columns, identities, dates and conflicting duplicate launches never fabricate evidence', () => {
  const duplicateColumns = launchSnapshot();
  duplicateColumns.data.columns.push('creator');
  assert.equal(launchTokenEvidence(duplicateColumns, now).coverage.status, 'unavailable');
  for (const field of [0, 2]) {
    const invalid = launchSnapshot(); invalid.data.launches[0][field] = 'A'.repeat(32);
    assert.deepEqual(launchTokenEvidence(invalid, now).tokens, {});
  }
  const conflicting = launchSnapshot();
  conflicting.data.launches.push([mint, now - 120, b, 3, 0.12, null, 'fill']);
  conflicting.data.checks.push(conflicting.data.checks[0]); conflicting.data.count = 2;
  assert.deepEqual(launchTokenEvidence(conflicting, now).tokens, {});
  const invalidMigration = launchSnapshot(); invalidMigration.data.launches[0][5] = now - 200;
  assert.equal(launchTokenEvidence(invalidMigration, now).tokens[mint].launch.migratedAt, null);
  const migrated = launchSnapshot(); migrated.data.launches[0][5] = now - 30;
  assert.equal(launchTokenEvidence(migrated, now).tokens[mint].launch.graduated, true);
});

test('stale and future retrieval timestamps cannot keep launch snapshots current', () => {
  for (const checkedAt of [now - 181, now + 31, NaN]) {
    const snapshot = launchSnapshot(); snapshot.checkedAt = checkedAt;
    assert.deepEqual(launchTokenEvidence(snapshot, now).tokens, {});
  }
});

test('KOL evidence counts distinct sampled traders and each side, never trade rows or holdings', () => {
  const rows = [activityTrade(), activityTrade(), activityTrade({ side: 'sell' }), activityTrade({ wallet: b, side: 'sell' })];
  const result = parseTrades(tradeSnapshot(rows)), value = result.tokens[mint].kols;
  assert.equal(result.coverage.status, 'available');
  assert.equal(value.count, 2);
  assert.equal(value.buyers, 1);
  assert.equal(value.sellers, 2);
  assert.deepEqual(value.wallets, [a, b].sort());
  assert.equal(value.sourceAsOf, now);
  assert.equal(Object.hasOwn(value, 'holders'), false);
});

test('PumpSwap trades alone never imply Pump.fun origin; exact curve trades can attest it', () => {
  assert.equal(parseTrades(tradeSnapshot([activityTrade()])).tokens[mint].launchpad, undefined);
  const withCurve = parseTrades(tradeSnapshot([activityTrade(), activityTrade({ wallet: b, venue: 'curve' })]));
  assert.equal(withCurve.tokens[mint].launchpad.label, 'Pump.fun');
  assert.equal(withCurve.tokens[mint].launchpad.basis, 'trade-record');
});

test('last-hour counts exclude older query rows, and shortened windows cannot claim a complete zero', () => {
  const longer = tradeSnapshot([trade(a, 'buy', 'curve', now - 3630), activityTrade({ wallet: b })], { since: now - 3660 });
  longer.path = tradesPath([a, b], now - 3660);
  const result = parseTrades(longer);
  assert.equal(result.tokens[mint].kols.count, 1);
  assert.equal(result.tokens[mint].launchpad, undefined, 'older curve record is outside this sampled evidence window');
  assert.equal(result.coverage.status, 'available');
  const shorter = tradeSnapshot([], { since: now - 3500 }); shorter.path = tradesPath([a, b], now - 3500);
  assert.equal(parseTrades(shorter).coverage.status, 'partial');
  assert.equal(parseTrades(shorter).coverage.truncated, true);
});

test('zero observations require fresh, exact, complete cohort coverage', () => {
  const complete = parseTrades(tradeSnapshot());
  assert.equal(complete.coverage.status, 'available');
  assert.deepEqual(complete.tokens, {});
  for (const change of [{ more: true }, { complete: false }, { count: 10 }, { kept_since: iso(now - 3000) }, { kept_since: undefined }]) {
    assert.equal(parseTrades(tradeSnapshot([], change)).coverage.status, 'partial');
  }
  for (const change of [{ wallets: [a, outsider] }, { min_sol: 1 }, { since: now - 3599 }, { trades: null }]) {
    assert.equal(parseTrades(tradeSnapshot([], change)).coverage.status, 'unavailable');
  }
});

test('old or future source and label timestamps yield unknown, not current KOL observations', () => {
  for (const as_of of [iso(now - 181), iso(now + 31), undefined, 'invalid']) {
    const result = parseTrades(tradeSnapshot([trade()], { as_of }));
    assert.ok(['stale', 'unavailable'].includes(result.coverage.status));
    assert.deepEqual(result.tokens, {});
  }
  for (const labelsAt of [null, iso(now + 31), iso(now - 21601)]) {
    assert.equal(kolTokenEvidence(tradeSnapshot(), [a, b], labelsAt, now).coverage.status, 'unavailable');
  }
});

test('invalid or out-of-cohort trade rows make valid observed counts a partial sample', () => {
  for (const bad of [trade(outsider), trade(a, 'buy', 'unknown'), trade(a, 'buy', 'curve', now + 1),
    { ...trade(), sol: -1 }, { ...trade(), mint: 'A'.repeat(32) }]) {
    const result = parseTrades(tradeSnapshot([activityTrade(), bad]));
    assert.equal(result.coverage.status, 'partial');
    assert.equal(result.tokens[mint].kols.count, 1);
  }
});

test('joining evidence preserves exact token trade counts and prefers actual launch records', () => {
  const merged = combineTokenEvidence(launchTokenEvidence(launchSnapshot(), now), parseTrades(tradeSnapshot([activityTrade(), activityTrade({ wallet: b, venue: 'curve', ts: now - 10, mint: otherMint })])));
  assert.equal(merged.tokenEvidence[mint].launchpad.basis, 'launch-record');
  assert.equal(merged.tokenEvidence[mint].kols.count, 1);
  assert.equal(merged.tokenEvidence[otherMint].launch, undefined);
});

test('recent KOL activity is newest first with exact labels, identities, source dates and supplied units', () => {
  const rows = [activityTrade(), activityTrade({ wallet: b, mint: otherMint, side: 'sell', ts: now - 4, slot: 123460, usd: 12.5 })];
  const parsed = kolTokenEvidence(tradeSnapshot(rows), [a, b], iso(now - 1200), now, [
    { address: a, name: 'Alice\u202e', sourceUrl: 'https://kolscan.io/account/' + a },
    { address: b, name: 'Bob', sourceUrl: 'https://kolscan.io/account/' + b },
  ]).activity;
  assert.equal(parsed.coverage.status, 'available');
  assert.equal(parsed.coverage.returned, 2);
  assert.equal(parsed.coverage.cohortSize, 2);
  assert.deepEqual(parsed.items.map(item => [item.mint, item.wallet, item.side, item.kolName]), [[otherMint, b, 'sell', 'Bob'], [mint, a, 'buy', 'Alice']]);
  assert.equal(parsed.items[0].usd, 12.5);
  assert.equal(parsed.items[1].usd, null);
  for (const item of parsed.items) {
    assert.equal(item.network, 'solana');
    assert.equal(item.sol, 1);
    assert.equal(item.sourceAsOf, now);
    assert.equal(item.checkedAt, now);
    assert.equal(item.transactionIndex, 0);
    assert.equal(item.signature, null);
    assert.equal(item.transactionUrl, null, 'a slot locator is never fabricated into a transaction signature');
    assert.equal(item.sourceUrl, new URL(tradesPath(), 'https://pumpdata.fun').href);
    assert.equal(item.kolSourceUrl, 'https://kolscan.io/account/' + item.wallet);
    assert.equal(Object.hasOwn(item, 'tokens'), false, 'raw token units have no documented display decimals');
    assert.equal(Object.hasOwn(item, 'holdings'), false);
    assert.equal(Object.hasOwn(item, 'profit'), false);
  }
});

test('activity deduplicates exact observations and quarantines contradictory economics within a transaction', () => {
  const one = activityTrade();
  const duplicateResult = parseTrades(tradeSnapshot([one, { ...one }])), duplicate = duplicateResult.activity;
  assert.equal(duplicate.items.length, 1);
  assert.equal(duplicate.coverage.duplicates, 1);
  assert.equal(duplicate.coverage.status, 'available');
  assert.equal(duplicateResult.coverage.status, 'available');
  for (const conflicting of [{ sol: 2 }, { tokens: '250000001' }, { ts: now - 19 }, { usd: 20 }]) {
    const parsed = parseTrades(tradeSnapshot([one, { ...one, ...conflicting }, activityTrade({ mint: otherMint }), activityTrade({ wallet: b })]));
    const output = parsed.activity;
    assert.deepEqual(output.items.map(item => [item.mint, item.wallet]).sort(), [[otherMint, a], [mint, b]].sort());
    assert.equal(output.coverage.status, 'partial');
    assert.equal(output.coverage.omitted, 2);
    assert.equal(parsed.coverage.status, 'partial', 'ambiguous source rows cannot support complete token coverage or unobserved-token zeros');
    assert.equal(parsed.tokens[mint].kols.count, 1, 'quarantined observations cannot inflate a lower-bound wallet count');
    assert.deepEqual(parsed.tokens[mint].kols.wallets, [b]);
  }
});

test('only supplied 64-byte signatures receive links, and matching signature/slot aliases dedupe', () => {
  const sig = signature(21), signed = activityTrade({ signature: sig });
  const withoutSlot = { ...signed, slot: undefined, idx: undefined };
  const parsed = activity([withoutSlot, signed, { ...signed, signature: undefined }]);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.coverage.duplicates, 2);
  assert.equal(parsed.items[0].signature, sig);
  assert.equal(parsed.items[0].slot, signed.slot);
  assert.equal(parsed.items[0].transactionUrl, 'https://solscan.io/tx/' + sig);
  const signedOnly = activity([withoutSlot]).items[0];
  assert.equal(signedOnly.signature, sig);
  assert.equal(signedOnly.slot, null);
  assert.equal(signedOnly.transactionIndex, null);
  for (const bad of [mint, '1'.repeat(64), 'https://bad.test', [sig]]) {
    const validLocator = activity([activityTrade({ signature: bad })]);
    assert.equal(validLocator.items[0].signature, null);
    const absentLocator = activity([{ ...trade(), signature: bad }]);
    assert.equal(absentLocator.items.length, 0);
    assert.equal(absentLocator.coverage.identityMissing, 1);
    assert.equal(absentLocator.coverage.status, 'partial');
  }
});

test('ambiguous signature and slot relationships are excluded across every matching identity', () => {
  const sig = signature(22), other = signature(23);
  for (const rows of [
    [activityTrade({ signature: sig }), activityTrade({ signature: other }), activityTrade()],
    [activityTrade({ signature: sig }), activityTrade({ signature: sig, slot: 123457 }), { ...trade(), signature: sig }],
  ]) {
    const parsed = parseTrades(tradeSnapshot(rows)), output = parsed.activity;
    assert.equal(output.items.length, 0);
    assert.equal(output.coverage.status, 'partial');
    assert.equal(output.coverage.omitted, rows.length);
    assert.equal(parsed.coverage.status, 'partial');
    assert.deepEqual(parsed.tokens, {}, 'ambiguous signature attribution cannot attest token badges or launchpad origin');
  }
});

test('missing transaction identity is not repaired with wallet, mint and time heuristics', () => {
  for (const patch of [{ slot: undefined }, { idx: undefined }, { slot: 0 }, { slot: -1 }, { idx: -1 },
    { slot: 1.5 }, { idx: 0.5 }, { slot: Number.MAX_SAFE_INTEGER + 1 }, { slot: '123456' }]) {
    const parsed = parseTrades(tradeSnapshot([activityTrade(patch)]));
    assert.equal(parsed.tokens[mint], undefined, 'missing transaction identity cannot attest a counted KOL trade');
    assert.equal(parsed.coverage.status, 'partial', 'missing trade identity cannot support complete token coverage');
    assert.equal(parsed.activity.items.length, 0);
    assert.equal(parsed.activity.coverage.status, 'partial');
    assert.equal(parsed.activity.coverage.identityMissing, 1);
  }
});

test('activity rejects invalid rows and preserves unknown USD without coercion or conversion', () => {
  for (const patch of [{ wallet: outsider }, { mint: 'A'.repeat(32) }, { side: ['buy'] }, { venue: ['pumpswap'] },
    { venue: 'other' }, { ts: now + 1 }, { sol: '1' }, { sol: NaN }, { sol: Infinity }, { sol: -1 }, { sol: 0 }]) {
    const output = activity([activityTrade({ ...patch, slot: 123457 }), activityTrade()]);
    assert.equal(output.items.length, 1);
    assert.equal(output.coverage.status, 'partial');
    assert.equal(output.coverage.omitted, 1);
  }
  for (const usd of [undefined, '12.5', -1, Infinity, NaN]) assert.equal(activity([activityTrade({ usd })]).items[0].usd, null);
  assert.equal(activity([activityTrade({ usd: 0 })]).items[0].usd, 0);
});

test('activity uses the source trailing hour and never promotes stale or failed evidence to live rows', () => {
  const snapshot = tradeSnapshot([activityTrade({ ts: now - 3630 }), activityTrade({ slot: 123457 })], { since: now - 3660 });
  snapshot.path = tradesPath([a, b], now - 3660);
  assert.equal(parseTrades(snapshot).activity.items.length, 1);
  for (const as_of of [iso(now - 181), iso(now + 31), undefined, 'invalid']) {
    const output = activity([activityTrade()], { as_of });
    assert.ok(['stale', 'unavailable'].includes(output.coverage.status));
    assert.deepEqual(output.items, []);
  }
  const olderReceipt = tradeSnapshot([activityTrade()]); olderReceipt.checkedAt = now - 181;
  assert.deepEqual(parseTrades(olderReceipt).activity.items, []);
  const failed = kolTokenEvidence(null, [a, b], iso(now), now).activity;
  assert.equal(failed.coverage.status, 'unavailable');
  assert.equal(failed.coverage.sourceAsOf, null);
  assert.deepEqual(failed.items, []);
  const partial = activity([activityTrade()], { complete: false });
  assert.equal(partial.coverage.status, 'partial');
  assert.equal(partial.items.length, 1);
});

test('activity is bounded to the newest source observations and reports omitted/truncated coverage', () => {
  const rows = Array.from({ length: KOL_ACTIVITY_LIMIT + 7 }, (_, index) => activityTrade({ slot: 200000 + index, ts: now - 500 + index }));
  const parsed = parseTrades(tradeSnapshot(rows)), output = parsed.activity;
  assert.equal(output.items.length, KOL_ACTIVITY_LIMIT);
  assert.equal(output.items[0].at, rows.at(-1).ts);
  assert.equal(output.items.at(-1).at, rows[7].ts);
  assert.equal(output.coverage.limit, KOL_ACTIVITY_LIMIT);
  assert.equal(output.coverage.omitted, 7);
  assert.equal(output.coverage.truncated, true);
  assert.equal(output.coverage.status, 'partial');
  assert.equal(parsed.coverage.status, 'available', 'display-only truncation does not discard rows from complete token counts');
  assert.equal(parsed.coverage.truncated, false);
});

test('activity accepts up to fifty exact cohort wallets and counts trades outside the display cap', () => {
  const wallets = Array.from({ length: 50 }, (_, index) => encode58(new Uint8Array(32).fill(30 + index)));
  const rows = Array.from({ length: KOL_ACTIVITY_LIMIT + 20 }, (_, index) => activityTrade({
    wallet: wallets[index % wallets.length], mint: index === 0 ? otherMint : mint, slot: 300000 + index, ts: now - 500 + index,
  }));
  const snapshot = tradeSnapshot(rows, { wallets }); snapshot.path = tradesPath(wallets) + '&limit=2000';
  const parsed = kolTokenEvidence(snapshot, wallets, iso(now - 100), now);
  assert.equal(parsed.coverage.cohortSize, 50);
  assert.equal(parsed.coverage.status, 'available');
  assert.equal(parsed.tokens[mint].kols.count, 50);
  assert.equal(parsed.tokens[otherMint].kols.count, 1, 'older accepted token evidence survives the activity display cap');
  assert.equal(parsed.activity.items.length, KOL_ACTIVITY_LIMIT);
  assert.equal(parsed.activity.items.some(item => item.mint === otherMint), false);
});

test('public reader coalesces bounded I/O, retains its owner task, and caches plain data without changing source times', async () => {
  let clock = now * 1000, calls = 0, release, retained = 0;
  const gate = new Promise(resolve => { release = resolve; });
  setMarketTaskRetainer(() => retained++);
  try {
    const read = createPublicEvidenceReader({ clock: () => clock, fetch: async (url, init) => {
      calls++; assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'manual');
      assert.equal(new URL(url).hostname, 'pumpdata.fun'); assert.ok(init.signal);
      await gate; return Response.json(tradeSnapshot().data);
    } });
    const first = read('cohort', tradesPath()), second = read('cohort', tradesPath());
    await assert.rejects(read('cohort', tradesPath([a])), /identity mismatch/);
    release();
    const [one, two] = await Promise.all([first, second]);
    assert.equal(calls, 1); assert.equal(retained, 1);
    assert.deepEqual(one, two); assert.equal(one instanceof Response, false);
    clock += 119_000;
    const cached = await read('cohort', tradesPath([a, b], now - 3481));
    assert.equal(cached.checkedAt, now); assert.equal(cached.data.as_of, iso(now)); assert.equal(calls, 1);
    clock += 1001;
    await read('cohort', tradesPath([a, b], now - 3480));
    assert.equal(calls, 2);
  } finally { setMarketTaskRetainer(() => {}); }
});

test('persistent cache preserves source age and rejects wrong cohort, future or expired snapshots', async () => {
  for (const saved of [tradeSnapshot(), { ...tradeSnapshot(), checkedAt: now + 1 },
    { ...tradeSnapshot(), checkedAt: now - 120 }, { ...tradeSnapshot(), path: tradesPath([a]) }]) {
    let calls = 0;
    const read = createPublicEvidenceReader({ clock: () => now * 1000, readState: async () => saved,
      fetch: async () => { calls++; return Response.json(tradeSnapshot().data); } });
    const output = await read('cohort', tradesPath());
    assert.equal(calls, saved.checkedAt === now && saved.path === tradesPath() ? 0 : 1);
    assert.equal(output.data.as_of, iso(now));
  }
});

test('failures and rate limits cool down; redirects and oversized bodies never become cached successes', async () => {
  for (const response of [() => new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
    () => new Response(null, { status: 302, headers: { location: 'https://other.test/' } }),
    () => new Response('{}', { headers: { 'Content-Length': '2000001' } }),
    () => new Response(' '.repeat(2_000_001))]) {
    let calls = 0, writes = 0;
    const read = createPublicEvidenceReader({ clock: () => now * 1000,
      fetch: async () => { calls++; return response(); }, writeState: async () => writes++ });
    await assert.rejects(read('launch', launchesPath));
    await assert.rejects(read('launch', launchesPath), /temporarily unavailable/);
    assert.equal(calls, 1); assert.equal(writes, 0);
  }
});

test('public evidence reader rejects other hosts and paid per-token routes without fetching', async () => {
  let calls = 0;
  const read = createPublicEvidenceReader({ fetch: async () => { calls++; return Response.json({}); } });
  for (const path of ['https://other.test/trades/since.json', '/check/' + mint + '.json', '/now', '//user:password@pumpdata.fun/launches/since.json']) {
    await assert.rejects(read('invalid', path), /Unsupported public evidence route/);
  }
  assert.equal(calls, 0);
});
