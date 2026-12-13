import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';

const mint = encode58(new Uint8Array(32).fill(41));
const pool = encode58(new Uint8Array(32).fill(42));
const NOW = 1_794_888_000;

test('shared launch discovery uses one page deadline and preserves honest partial results after cancellation', async t => {
  const { newlyBonded } = await import('../lib/proof/newly-bonded.ts?lifetime=partial');
  const budget = new AbortController(), timeouts = [], eventSignals = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(Date, 'now', () => NOW * 1000);
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    timeouts.push(milliseconds);
    return milliseconds === 9000 ? budget.signal : timeout(milliseconds);
  });
  let eventReads = 0, marketReads = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://pumpdata.fun/events/')) {
      eventSignals.push(init.signal);
      if (++eventReads === 1) return Response.json({
        events: [{ mint, kind: 'graduation', ts: NOW - 600 }, { mint, pool, kind: 'migration', ts: NOW - 590 }],
        more: true, next_since: NOW - 580, as_of: new Date(NOW * 1000).toISOString(),
      });
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        queueMicrotask(() => budget.abort(new DOMException('Shared page deadline exceeded', 'TimeoutError')));
      });
    }
    assert.ok(url.startsWith('https://api.dexscreener.com/tokens/v1/solana/'));
    marketReads++;
    assert.notEqual(init.signal, budget.signal, 'the market phase has its own bounded attempt');
    return new Response(null, { status: 503 });
  });
  const [first, second] = await Promise.all([newlyBonded(), newlyBonded()]);
  assert.equal(first, second, 'both callers share one completed discovery snapshot');
  assert.equal(eventReads, 2);
  assert.deepEqual(eventSignals, [budget.signal, budget.signal]);
  assert.deepEqual(timeouts, [9000, 6500]);
  assert.equal(marketReads, 1);
  assert.equal(first.truncated, true);
  assert.equal(first.sourceAsOf, NOW);
  assert.equal(first.tokens.length, 1);
  assert.equal(first.tokens[0].market, undefined);
  assert.equal(first.tokens[0].rank, undefined);
  assert.equal(first.marketFailures, 1);
});

test('an initial discovery timeout releases the shared job so a later request can recover', async t => {
  const { newlyBonded } = await import('../lib/proof/newly-bonded.ts?lifetime=recovery');
  const budgets = [];
  t.mock.method(Date, 'now', () => NOW * 1000);
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 9000);
    const controller = new AbortController();
    budgets.push(controller);
    return controller.signal;
  });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.ok(String(input).startsWith('https://pumpdata.fun/events/'));
    if (++reads > 1) return Response.json({ events: [], more: false, as_of: new Date(NOW * 1000).toISOString() });
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      queueMicrotask(() => budgets[0].abort(new DOMException('Shared page deadline exceeded', 'TimeoutError')));
    });
  });
  const failed = await Promise.allSettled([newlyBonded(), newlyBonded()]);
  assert.ok(failed.every(result => result.status === 'rejected' && result.reason.name === 'TimeoutError'));
  assert.equal(reads, 1);
  const recovered = await newlyBonded();
  assert.equal(reads, 2);
  assert.equal(budgets.length, 2);
  assert.equal(recovered.truncated, false);
  assert.deepEqual(recovered.tokens, []);
});
