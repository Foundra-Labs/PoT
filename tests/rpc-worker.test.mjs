import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { Miniflare } = createRequire(require.resolve('wrangler/package.json'))('miniflare');

test('the production transport can issue a finalized read in workerd and refuses upstream redirects', async () => {
  const transport = await readFile(new URL('../lib/proof/rpc-transport.mjs', import.meta.url), 'utf8');
  const requests = [];
  const mf = new Miniflare({
    modules: true,
    script: transport + `
      export default { async fetch(request) {
        try {
          const endpoint = 'https://rpc.example' + new URL(request.url).pathname;
          return Response.json(await readRpc('getSlot', [{commitment:'finalized'}], {endpoints:[endpoint]}));
        } catch (error) { return Response.json({code:error.code}, {status:502}); }
      } };
    `,
    outboundService: async request => {
      requests.push([new URL(request.url).pathname, await request.json()]);
      return request.url.endsWith('/redirect')
        ? new Response(null, { status: 307, headers: { location: 'https://other.example/forwarded' } })
        : Response.json({ jsonrpc: '2.0', result: 474363441 });
    },
  });
  try {
    const slot = await mf.dispatchFetch('http://localhost/read');
    assert.equal(await slot.json(), 474363441);
    const blocked = await mf.dispatchFetch('http://localhost/redirect');
    assert.equal(blocked.status, 502);
    assert.equal((await blocked.json()).code, 'HTTP_307');
    assert.deepEqual(requests.map(([path]) => path), ['/read', '/redirect']);
    assert.equal(requests[0][1].params[0].commitment, 'finalized');
  } finally { await mf.dispose(); }
});
