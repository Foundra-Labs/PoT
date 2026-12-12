import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runWithMarketRequestContext } from '../lib/market-request-context.ts';
import { retainMarketTask } from '../lib/proof/gecko-transport.mjs';

const require = createRequire(import.meta.url);
const { Miniflare } = createRequire(require.resolve('wrangler/package.json'))('miniflare');

test('overlapping market request contexts retain their own jobs and leave no context behind', async () => {
  const first = [], second = [];
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  const firstRun = runWithMarketRequestContext({ waitUntil: task => first.push(task) }, async () => {
    await a.promise;
    retainMarketTask(Promise.resolve('first request'));
  });
  const secondRun = runWithMarketRequestContext({ waitUntil: task => second.push(task) }, async () => {
    await b.promise;
    retainMarketTask(Promise.resolve('second request'));
  });
  a.resolve();
  await firstRun;
  b.resolve();
  await secondRun;
  retainMarketTask(Promise.resolve('outside a request'));
  assert.deepEqual(await Promise.all(first), ['first request']);
  assert.deepEqual(await Promise.all(second), ['second request']);
});

async function worker(status = 200) {
  const transport = await readFile(new URL('../lib/proof/gecko-transport.mjs', import.meta.url), 'utf8');
  const context = stripTypeScriptTypes(await readFile(new URL('../lib/market-request-context.ts', import.meta.url), 'utf8'))
    .replace(/^import .*(?:gecko-transport|shared-market-snapshot|store)\.mjs.*;$/gm, '');
  const mf = new Miniflare({
    modules: true,
    compatibilityDate: '2026-05-15',
    compatibilityFlags: ['nodejs_compat'],
    script: transport + "\nfunction setMarketSnapshotStore() {}\n" + context + `
      let calls = 0;
      const get = createGeckoTransport({ fetch: async () => {
        calls++;
        await new Promise(resolve => setTimeout(resolve, 60));
        return new Response(new ReadableStream({start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({data:['local fixture']})));
          controller.close();
        }}), {status:${status}, headers:{'content-type':'application/json', 'Retry-After':'90'}});
      } });
      export default { fetch(request, _env, ctx) {
       return runWithMarketRequestContext(ctx, async () => {
        if (new URL(request.url).pathname === '/stats') return Response.json({calls});
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1000)]);
        const result = get('https://api.geckoterminal.com/api/v2/networks/solana/pools', {signal});
        if (new URL(request.url).pathname === '/cancel') setTimeout(() => controller.abort(), 15);
        try {
          const response = await result;
          const raw = await response.text();
          return Response.json({status:response.status, retry:response.headers.get('Retry-After'), data:raw ? JSON.parse(raw) : null});
        } catch (error) {
          return Response.json({error:error.message}, {status:controller.signal.aborted ? 499 : 500});
        }
       });
      } };
    `,
    outboundService: () => { throw new Error('The Workers regression must never make an upstream request.'); },
  });
  await mf.ready;
  return { mf, calls: async () => (await (await mf.dispatchFetch('http://localhost/stats')).json()).calls };
}

test('coalesced market reads can be consumed from separate Cloudflare request contexts', async () => {
  const fixture = await worker();
  try {
    const responses = await Promise.all([
      fixture.mf.dispatchFetch('http://localhost/first'),
      fixture.mf.dispatchFetch('http://localhost/second'),
    ]);
    for (const response of responses) {
      const raw = await response.text();
      assert.equal(response.status, 200, raw);
      assert.deepEqual(JSON.parse(raw), { status: 200, retry: '90', data: { data: ['local fixture'] } });
    }
    assert.equal(await fixture.calls(), 1);
  } finally { await fixture.mf.dispose(); }
});

test('coalesced provider limits also return independent bodies to separate Cloudflare requests', async () => {
  const fixture = await worker(429);
  try {
    const responses = await Promise.all([
      fixture.mf.dispatchFetch('http://localhost/first'),
      fixture.mf.dispatchFetch('http://localhost/second'),
    ]);
    for (const response of responses) {
      const raw = await response.text();
      assert.equal(response.status, 200, raw);
      const body = JSON.parse(raw);
      assert.equal(body.status, 429);
      assert.equal(body.retry, '90');
      assert.ok(body.data === null || /rate limited/i.test(body.data.error));
    }
    assert.equal(await fixture.calls(), 1);
  } finally { await fixture.mf.dispose(); }
});

test('cancelling the original Cloudflare subscriber does not break another request awaiting the read', async () => {
  const fixture = await worker();
  try {
    const [cancelled, active] = await Promise.all([
      fixture.mf.dispatchFetch('http://localhost/cancel'),
      fixture.mf.dispatchFetch('http://localhost/active'),
    ]);
    assert.equal(cancelled.status, 499);
    const raw = await active.text();
    assert.equal(active.status, 200, raw);
    const body = JSON.parse(raw);
    assert.deepEqual(body.data, { data: ['local fixture'] });
    assert.equal(await fixture.calls(), 1);
  } finally { await fixture.mf.dispose(); }
});
