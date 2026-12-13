import test from 'node:test';
import assert from 'node:assert/strict';
import { launchSlotBars } from '../lib/proof/live-launch-receipt.mjs';
import { creatorHoldingLine, demoCapacityMessage, launchIsRecent, LAUNCH_BAR_EMPTY, launchStatusLine, launchWindowModel, marketLeads, overviewFinding, plainReading } from '../lib/proof/scanner-summary.mjs';

test('market leads keep the first three current rows and drop a stale board', () => {
  const rows = ['first', 'second', 'third', 'fourth'].map(pool => ({href: '/?pool=' + pool}));
  const current = {phase: 'ready', data: {rows}, stale: false};
  assert.deepEqual(marketLeads(current), rows.slice(0, 3));
  assert.deepEqual(marketLeads({...current, stale: true}), []);
  assert.deepEqual(marketLeads({...current, phase: 'failed'}), []);
  assert.deepEqual(marketLeads({...current, data: null}), []);
});

test('token overview leads with evidence-backed concerns and keeps remaining checks visible below', () => {
  const checks = [
    {level:'unknown', title:'Bundle coverage'},
    {level:'concern', title:'Mint authority active'},
    {level:'concern', title:'Liquidity concentrated'},
    {level:'concern', title:'Another flagged check'},
  ];
  assert.deepEqual(overviewFinding(checks), {
    tone:'concern', title:'3 concerns flagged', detail:'Mint authority active · Liquidity concentrated',
  });
});

test('a plain reading names the level, keeps three reasons, and refuses a reason without evidence', () => {
  const linked = { title: 'Mint authority is active', alert: true, href: 'https://solscan.io/account/So11111111111111111111111111111111111111112' };
  const second = { title: 'Freeze authority is active', alert: true, href: 'https://solscan.io/tx/' + '1'.repeat(64) };
  const third = { title: 'A transfer hook is configured', alert: true, href: 'https://solscan.io/account/So11111111111111111111111111111111111111112' };
  const extra = { title: 'Another flag', alert: true, href: 'https://solscan.io/account/So11111111111111111111111111111111111111112' };
  const high = plainReading([linked, second, third, extra]);
  assert.equal(high.headline, 'High concern');
  assert.equal(high.reasons.length, 3);
  assert.equal(high.advice, 'This is not investment advice.');
  assert.equal(plainReading([linked]).headline, 'Some concerns');
  assert.equal(plainReading([{ title: 'No mint or freeze authority is set', alert: false, href: linked.href }]).headline, 'No major flags found in checked evidence');
  assert.equal(plainReading([]).headline, 'Not enough evidence');
  assert.equal(plainReading([{ title: 'Bundle coverage', level: 'unknown' }]).headline, 'Not enough evidence');
  const bare = plainReading([{ title: 'No link', alert: true }]);
  assert.equal(bare.reasons[0].href, null);
  assert.equal(bare.reasons[0].unavailable, 'source unavailable');
  for (const reason of [...high.reasons, ...bare.reasons]) {
    assert.equal(Boolean(reason.href) || reason.unavailable === 'source unavailable', true, reason.title);
  }
  assert.equal(demoCapacityMessage(12), 'Demo capacity reached, try again in 12 min');
  assert.equal(launchStatusLine('', 429, 4), 'Demo capacity reached, try again in 4 min');
  assert.doesNotMatch(launchStatusLine('no-anchor', 200, 1), /limit reached/i);
  const withdrawn = plainReading([
    { title: 'No mint or freeze authority is set', alert: false, href: linked.href },
    { title: 'Liquidity withdrawn. The pool is empty.', status: 'withdrawn', href: linked.href },
  ]);
  assert.equal(withdrawn.headline, 'Some concerns');
  assert.notEqual(withdrawn.headline, 'No major flags found in checked evidence');
  const powers = ['Freeze authority', 'Mint authority', 'A permanent delegate is configured', 'A transfer hook is configured'].map(title => ({
    title, expected: true, alert: false, href: linked.href,
  }));
  const issuer = plainReading(powers);
  assert.equal(issuer.headline, 'Issuer-controlled token: expected issuer powers shown');
  assert.deepEqual(issuer.reasons.map(row => row.title), powers.map(row => row.title));
  const early = { title: '3 wallets other than the creation fee payer bought in the creation slot or the next 3 slots', alert: true, launchWindow: true, href: linked.href };
  const quiet = { title: 'No mint or freeze authority is set', alert: false, href: linked.href };
  const now = Date.parse('2026-12-03T00:00:00Z');
  for (const symbol of ['USDC', 'JUP', 'BONK', 'WIF']) {
    const reading = plainReading([quiet, early], { launchedAt: '2020-01-01T00:00:00.000Z', now });
    assert.notEqual(reading.headline, 'Some concerns', symbol);
    assert.equal(reading.reasons.some(reason => reason.title === early.title), false, symbol);
  }
  assert.equal(plainReading([quiet, early], { launchedAt: '2026-12-02T00:00:00.000Z', now }).headline, 'Some concerns');
  assert.equal(launchIsRecent('2026-12-02T00:00:00.000Z', now), true);
  assert.equal(launchIsRecent(new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString(), now), false);
  assert.equal(launchIsRecent(new Date(now - 7 * 24 * 60 * 60 * 1000 + 1).toISOString(), now), true);
  assert.equal(creatorHoldingLine('0', 'S-CLAUDIA'), 'Creator wallet holds 0 S-CLAUDIA');
  assert.equal(creatorHoldingLine('20.039815', ''), null);
});

test('the launch window builds 12 slots and hides a failed or incomplete read', () => {
  const signature = '1'.repeat(87);
  const counts = launchSlotBars([
    { slot: 400, wallet: 'a' },
    { slot: 400, wallet: 'a' },
    { slot: 401, wallet: 'b' },
    { slot: 412, wallet: 'c' },
  ], 400);
  assert.equal(counts.length, 12);
  assert.equal(counts[0], 1);
  assert.equal(counts[1], 1);
  assert.equal(counts[11], 0);
  const now = Date.parse('2026-12-04T12:00:00.000Z');
  const young = launchWindowModel({
    createdAt: '2026-12-04T11:00:00.000Z', signature, slot: 400, slotBuys: counts, now,
  });
  assert.equal(young.kind, 'bars');
  assert.equal(young.counts.length, 12);
  assert.equal(young.counts[0], 1);
  assert.equal(young.links[0].href, 'https://solscan.io/tx/' + signature);
  assert.equal(young.links[1].href, 'https://solscan.io/block/400');
  assert.equal(young.links[2].href, 'https://solscan.io/block/411');
  const quiet = launchWindowModel({ createdAt: '2026-12-04T11:00:00.000Z', signature, slot: 400, slotBuys: Array(12).fill(0), now });
  assert.equal(quiet.kind, 'bars');
  assert.equal(quiet.sentence, LAUNCH_BAR_EMPTY);
  assert.equal(launchWindowModel({ createdAt: '2026-12-04T11:00:00.000Z', slotBuys: null, now }), null);
  assert.equal(launchWindowModel({ createdAt: '2026-12-04T11:00:00.000Z', slotBuys: [1, 2, 3], now }), null);
  assert.equal(launchWindowModel({ createdAt: 'not-a-date', slotBuys: counts, now }), null);
  const recent = { createdAt: '2026-12-04T11:00:00.000Z', signature, slot: 400, slotBuys: counts, now };
  assert.equal(launchWindowModel({ ...recent, slot: undefined }), null);
  assert.equal(launchWindowModel({ ...recent, slot: -1 }), null);
  assert.equal(launchWindowModel({ ...recent, slot: 1.5 }), null);
  assert.equal(launchWindowModel({ ...recent, slot: 0 }).kind, 'bars');
  assert.equal(launchWindowModel({ ...recent, signature: undefined }), null);
  assert.equal(launchWindowModel({ ...recent, signature: '1'.repeat(63) }), null);
  assert.equal(launchWindowModel({ ...recent, signature: '0'.repeat(64) }), null);
  assert.equal(launchWindowModel({ ...recent, slotBuys: counts.slice(0, 11) }), null);
  assert.equal(launchWindowModel({ ...recent, slotBuys: counts.map((count, index) => index === 2 ? -1 : count) }), null);
  assert.equal(launchWindowModel({ ...recent, slotBuys: counts.map((count, index) => index === 2 ? 1.2 : count) }), null);
  const older = launchWindowModel({ createdAt: '2026-11-01T11:00:00.000Z', signature, slot: 400, slotBuys: counts, now });
  assert.equal(older.kind, 'date');
  assert.equal(older.text, 'Launched 2026-11-01.');
  assert.equal(older.href, 'https://solscan.io/tx/' + signature);
});

test('missing evidence is not a clean verdict', () => {
  assert.equal(overviewFinding([]).tone, 'review');
  assert.equal(overviewFinding([{level:'unknown',title:'Bundle coverage'}]).tone, 'review');
  assert.equal(overviewFinding([{level:'observed',title:'Returned check'}]).detail,
    'This result does not establish that the token is safe.');
});
