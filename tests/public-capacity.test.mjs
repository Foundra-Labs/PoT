import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { storedFactsKey } from '../lib/proof/explain-packet.mjs';
import { readPublicMint } from '../lib/proof/public-mint-read.mjs';
import { alphaDailyLimit } from '../lib/proof/request-security.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { loadStoredReceipt, readVerdictSnapshot, verdictSnapshotId } from '../lib/proof/verdict-receipt.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const otherMint = 'So11111111111111111111111111111111111111112';
const origin = 'https://alpha.example.test';
const fixture = timestamp => ({
  kind: 'checked',
  checkedAt: new Date(timestamp).toISOString(),
  facts: [{ id: 'no-mint-freeze', title: 'No mint or freeze authority is set', slot: 32, href: 'https://solscan.io/account/' + mint }],
  coverage: [],
});

test('two cold readers share a lease and a cached answer survives an exhausted mint budget', async t => {
  const db = sqliteAdapter();
  t.after(() => db.database.close());
  const one = new EvidenceStore(db);
  const two = new EvidenceStore(db);
  let time = Date.UTC(2026, 11, 5);
  const now = () => time;
  const checked = fixture(time);
  const used = () => one.getState('mint-alpha-daily:v1');
  const unexpected = () => assert.fail('must not call RPC');
  const fetching = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const first = readPublicMint(one, mint, () => {
    ready.resolve();
    return fetching.promise;
  }, now);
  await ready.promise;
  assert.equal((await used()).used, 1);
  assert.deepEqual(await readPublicMint(two, mint, unexpected, now), { kind: 'busy' });
  fetching.resolve(checked);
  assert.deepEqual(await first, checked);
  assert.equal(await one.getState(storedFactsKey(mint)).then(row => row.facts[0].slot), 32);

  await one.putState('mint-alpha-daily:v1', { ...(await used()), used: alphaDailyLimit });
  assert.deepEqual(await readPublicMint(two, mint, unexpected, now), checked);
  time += 60_000;
  await assert.rejects(readPublicMint(two, mint, unexpected, now), { status: 429 });
  assert.equal((await used()).used, alphaDailyLimit);
});

const db = sqliteAdapter();
const store = new EvidenceStore(db);
globalThis.capacityFixture = {
  env: { POT_RATE_SALT: 'local-capacity-test-salt', POT_X_BEARER_TOKEN: 'stub-token' },
  store,
};
const code = source => 'data:text/javascript,' + encodeURIComponent(source);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const modules = {
      'cloudflare:workers': 'export const env = globalThis.capacityFixture.env;',
      '@/lib/proof/runtime': 'export const getStore = () => globalThis.capacityFixture.store;',
      '@/lib/proof/access': 'export function sameOrigin(req) { if (req.headers.get("origin") !== new URL(req.url).origin) throw Error("origin"); }',
    };
    if (Object.hasOwn(modules, specifier)) return { url: code(modules[specifier]), shortCircuit: true };
    if (specifier.startsWith('@/lib/proof/')) {
      return { url: new URL('../lib/proof/' + specifier.slice('@/lib/proof/'.length), import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const card = await import('../app/api/share-card/route.ts');
const receipt = await import('../app/api/verdict-receipt/route.ts');
const x = await import('../app/api/mint-x-mentions/route.ts');
hooks.deregister();
after(() => { db.database.close(); delete globalThis.capacityFixture; });

const request = (path, method = 'GET', site = origin) => new Request(origin + path, {
  method, headers: { Origin: site, 'CF-Connecting-IP': '203.0.113.25' },
});

test('dated receipt and PNG stay pinned when the latest observation changes', async t => {
  const fetchLocal = globalThis.fetch;
  const outbound = t.mock.method(globalThis, 'fetch', (url, init) => {
    assert.equal(new URL(url).protocol, 'data:', 'only bundled renderer assets may be fetched');
    return fetchLocal(url, init);
  });
  const observed = fixture(Date.now() - 3000);
  const saveFacts = entry => store.putState(storedFactsKey(mint), { mint, ...entry });
  await saveFacts(observed);
  const model = await loadStoredReceipt(store, mint);
  const snapshot = await verdictSnapshotId(model);
  assert.match(snapshot, /^[0-9a-f]{64}$/);
  const path = '/api/verdict-receipt?mint=' + mint + '&snapshot=' + snapshot;
  assert.equal((await receipt.POST(request(path, 'POST', 'https://other.example.test'))).status, 403);
  const saved = await receipt.POST(request(path, 'POST'));
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get('Location'), '/receipt/' + mint + '?snapshot=' + snapshot);
  const image = '/api/share-card?mint=' + mint + '&v=' + snapshot;
  const first = await card.GET(request(image));
  assert.equal(first.status, 200);
  assert.match(first.headers.get('Cache-Control'), /immutable/);
  const bytes = Buffer.from(await first.arrayBuffer());
  assert.equal(bytes.readUInt32BE(16), 1200);
  assert.equal(bytes.readUInt32BE(20), 630);

  await saveFacts({ ...fixture(Date.now()), facts: [{ id: 'mint-authority', title: 'Mint authority is active', alert: true, slot: 33 }] });
  assert.deepEqual(await readVerdictSnapshot(store, mint, snapshot), model);
  assert.notEqual(await verdictSnapshotId(await loadStoredReceipt(store, mint)), snapshot);
  assert.deepEqual(Buffer.from(await (await card.GET(request(image))).arrayBuffer()), bytes);
  assert.equal((await card.GET(request('/api/share-card?mint=' + otherMint + '&v=' + snapshot))).status, 404);
  assert.equal((await card.GET(request('/api/share-card?mint=' + otherMint))).status, 200);
  assert.equal(outbound.mock.calls.filter(call => new URL(call.arguments[0]).protocol !== 'data:').length, 0);
});

test('GET and cross-origin requests spend zero X calls; an explicit search spends one', async t => {
  const outbound = t.mock.method(globalThis, 'fetch', url => {
    assert.equal(url.origin, 'https://api.x.com');
    return Promise.resolve(Response.json({ meta: { result_count: 0 } }));
  });
  const path = '/api/mint-x-mentions?mint=' + mint;
  assert.deepEqual(await (await x.GET(request(path))).json(), { kind: 'unrequested' });
  assert.equal((await x.POST(request(path, 'POST', 'https://other.example.test'))).status, 403);
  assert.equal(outbound.mock.callCount(), 0);
  assert.equal((await (await x.POST(request(path, 'POST'))).json()).kind, 'mentions');
  assert.equal((await (await x.GET(request(path))).json()).kind, 'mentions');
  assert.equal(outbound.mock.callCount(), 1);
});
