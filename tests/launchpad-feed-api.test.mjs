import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
export const state = { calls: 0, retained: [], load: async () => ({ rows: [], sources: [], checkedAt: '2026-11-27T00:00:00.000Z' }) };
export async function fetchLaunchpadFeed() { state.calls++; return state.load(); }
export function retainMarketTask(task) { state.retained.push(task); }
`);
const { state } = await import(fixtureUrl);
let revision = 0;
async function route() {
  state.calls = 0;
  state.retained = [];
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (['@/lib/proof/launchpad-feed.mjs', '@/lib/proof/gecko-transport.mjs'].includes(specifier)) {
      return { url: fixtureUrl, shortCircuit: true };
    }
    return next(specifier, context);
  } });
  try { return (await import('../app/api/launchpad-feed/route.ts?test=' + revision++)).GET; }
  finally { hooks.deregister(); }
}

const snapshot = (checkedAt = '2026-11-27T00:00:00.000Z', rows = [{ mint: '3d4yjNPjN6X12NtYLP95Pk6YdvEDQ3hztnh51Nbipump' }]) => ({
  checkedAt, sources: [{ name: 'Jupiter launches', network: 'solana', status: 'ok' }], rows,
});

test('concurrent launch-feed requests share one retained refresh and receive independent response bodies', async () => {
  const GET = await route();
  const pending = Promise.withResolvers();
  state.load = () => pending.promise;
  const requests = [GET(), GET(), GET()];
  assert.equal(state.calls, 1);
  assert.equal(state.retained.length, 1);
  const feed = snapshot();
  pending.resolve(feed);
  const responses = await Promise.all(requests);
  assert.notEqual(responses[0], responses[1]);
  assert.deepEqual(await Promise.all(responses.map(response => response.json())), [feed, feed, feed]);
  assert.deepEqual(await state.retained[0], feed);
  assert.deepEqual(await (await GET()).json(), feed);
  assert.equal(state.calls, 1);
});

test('successful and empty feeds keep their existing cache windows and coalesce the next refresh', async t => {
  for (const { rows, ttl } of [{ rows: snapshot().rows, ttl: 60_000 }, { rows: [], ttl: 10_000 }]) {
    const GET = await route();
    let now = Date.parse('2026-11-27T00:00:00.000Z');
    t.mock.method(Date, 'now', () => now);
    const first = snapshot(new Date(now).toISOString(), rows);
    state.load = async () => first;
    assert.deepEqual(await (await GET()).json(), first);
    now += ttl - 1000;
    const cached = await GET();
    assert.equal(cached.headers.get('cache-control'), 'public, max-age=1');
    assert.deepEqual(await cached.json(), first, 'cache hits retain the original observation time');
    assert.equal(state.calls, 1);
    now += 1000;
    const pending = Promise.withResolvers();
    state.load = () => pending.promise;
    const refreshes = [GET(), GET()];
    assert.equal(state.calls, 2);
    assert.equal(state.retained.length, 2);
    const next = snapshot(new Date(now).toISOString(), rows);
    pending.resolve(next);
    for (const response of await Promise.all(refreshes)) assert.deepEqual(await response.json(), next);
    t.mock.restoreAll();
  }
});

test('a failed shared refresh clears its pending state so the next request can recover', async () => {
  const GET = await route();
  const pending = Promise.withResolvers();
  state.load = () => pending.promise;
  const requests = Promise.allSettled([GET(), GET()]);
  assert.equal(state.calls, 1);
  const failure = new Error('Fixture refresh failure');
  pending.reject(failure);
  for (const result of await requests) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, failure);
  }
  const recovered = snapshot();
  state.load = async () => recovered;
  assert.deepEqual(await (await GET()).json(), recovered);
  assert.equal(state.calls, 2);
  assert.equal(state.retained.length, 2);
  assert.deepEqual(await (await GET()).json(), recovered);
  assert.equal(state.calls, 2);
});
