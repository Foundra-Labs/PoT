import test from 'node:test';
import assert from 'node:assert/strict';
import { activityPatterns, comparePost, filteredCase, parsePostLink, tradeTimeline } from '../lib/proof/case-signals.mjs';
import { positionsFor } from '../lib/proof/terminal.mjs';
const event = (signature, side, seconds, slot, wallet = 'wallet', amount = 1) => ({ id: signature, signature, wallet, mint: 'mint', side, time: new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString(), slot, amount, status: 'observed' });

test('public X links keep the embed-compatible path and reject lookalike hosts', () => {
  const post = parsePostLink('https://twitter.com/Interior/status/463440424141459456?s=20');
  assert.equal(post.url, 'https://x.com/Interior/status/463440424141459456');
  assert.equal(post.createdAt.slice(0, 4), '2014');
  assert.throws(() => parsePostLink('https://x.com.example.com/Interior/status/463440424141459456'));
  assert.throws(() => parsePostLink('https://x.com@localhost/Interior/status/463440424141459456'));
});

test('chain events in the same second as a post cannot be ordered around it', () => {
  const post = { createdAt: '2026-01-01T00:01:00.700Z' };
  const result = comparePost(post, 15, [event('a', 'buy', 59, 1), event('b', 'sell', 60, 2), event('c', 'sell', 61, 3)], [], 'wallet');
  assert.equal(result.before.entries, 1);
  assert.equal(result.before.exits, 0);
  assert.equal(result.sameSecond.exits, 1);
  assert.equal(result.after.exits, 1);
});

test('hiding activity recomputes findings and removes associated transfer receipts', () => {
  const buy = event('buy1', 'buy', 59, 1);
  const sell = event('sell1', 'sell', 61, 3);
  const flow = { transfers: [{ id: 'move1', signature: 'buy1', source: 'wallet', destination: 'pool', asset: 'SOL', amount: 1, time: buy.time }, { id: 'move2', signature: 'sell1', source: 'pool', destination: 'wallet', asset: 'SOL', amount: 1, time: sell.time }] };
  const report = { address: 'wallet', events: [buy, sell], positions: positionsFor([buy, sell]), identities: {}, launches: [], tips: [], flow };
  const filtered = filteredCase(report, { enabled: ['sell','receive','send'], ignored: [], mint: 'all' });
  assert.deepEqual(filtered.events.map(row => row.signature), ['sell1']);
  assert.deepEqual(filtered.flow.transfers.map(row => row.signature), ['sell1']);
  assert.equal(filtered.positions[0].buys, 0);
  assert.equal(report.events.length, 2);
  assert.equal(filteredCase(report, { ignored: ['sell1'] }).positions[0].sells, 0);
});

test('patterns require repeated activity across slots and report tracked post context', () => {
  const wave = [event('a', 'buy', 0, 1, 'alice'), event('b', 'buy', 5, 2, 'bob'), event('c', 'sell', 9, 3, 'claire', 0.1)];
  const posts = [{ id: 'post', createdAt: '2026-01-01T04:00:00Z' }];
  assert.equal(activityPatterns(wave, { posts })[0].postContext, 'outside');
  assert.equal(activityPatterns(wave)[0].postContext, 'untracked');
  assert.equal(activityPatterns(wave.map(row => ({ ...row, slot: 1 }))).length, 0);
  assert.equal(activityPatterns([event('a', 'buy', 0, 1, 'alice', 100), event('b', 'sell', 5, 2), event('c', 'sell', 8, 3)]).length, 0);
});

test('trade timeline separates history reads and keeps periods stable when receipts are hidden', () => {
  const entry = { ...event('early-buy', 'buy', 0, 1, 'alice'), window: 'early' };
  const exit = { ...event('early-sell', 'sell', 30, 2, 'bob'), window: 'early' };
  const recent = { ...event('recent-buy', 'buy', 86400, 3, 'alice'), window: 'recent' };
  const sample = [recent, exit, entry];
  const full = tradeTimeline(sample, sample);
  const filtered = tradeTimeline(sample, [exit, recent]);

  assert.deepEqual(full.samples.map(row => row.key), ['early', 'recent']);
  assert.deepEqual(full.samples.map(row => [row.buys, row.sells, row.wallets]), [[1, 1, 2], [1, 0, 1]]);
  assert.deepEqual(filtered.samples[0].bins.map(row => row.from), full.samples[0].bins.map(row => row.from));
  assert.deepEqual(filtered.samples[0].bins.flatMap(row => row.events), [exit]);
});

test('trade timeline keeps untimed trades in evidence and omits balance-only changes', () => {
  const timed = event('recent-sell', 'sell', 0, 2);
  const undated = { ...event('untimed-buy', 'buy', 1, 3), time: null };
  const transfer = event('receive', 'receive', 2, 4);
  const sample = [timed, undated, transfer];
  const timeline = tradeTimeline(sample, sample);

  assert.equal(timeline.undated, 1);
  assert.equal(timeline.samples[0].bins.length, 1);
  assert.deepEqual(timeline.samples[0].bins[0].events, [timed]);
  assert.equal(tradeTimeline(sample, [timed, transfer]).undated, 0);
});
