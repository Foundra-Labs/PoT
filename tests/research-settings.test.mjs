import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { openSecret } from '../lib/proof/private-vault.mjs';

const origin = 'https://proofoftouch.com';
const encryption = 'a'.repeat(64);
const data = new Map();
const store = {
  async getState(key) { return data.get(key); },
  async putState(key,value) { data.set(key,value); },
  async run() { return {meta:{changes:1}}; },
};
globalThis.researchTest = {env:{DB:{},POT_SETTINGS_KEY:encryption,POT_RATE_SALT:'rate-salt-value-16'},store};
const lib = name=>new URL('../lib/proof/'+name,import.meta.url).href;
const stub = source=>'data:text/javascript,'+encodeURIComponent(source);
const mapping = {
  'cloudflare:workers':stub('export const env = globalThis.researchTest.env;'),
  '@/lib/proof/accounts':stub("export const walletAdmin = request => request.headers.get('Authorization') === 'test-dev-wallet';"),
  '@/lib/proof/access':stub("export function sameOrigin(r) { if(r.headers.get('Origin') !== new URL(r.url).origin) throw Object.assign(Error('origin'),{status:403}); }"),
  './runtime':stub('export const getStore = () => globalThis.researchTest.store;'),
  '@/lib/proof/runtime':stub('export const getStore = () => globalThis.researchTest.store;'),
  '@/lib/proof/research-credentials':lib('research-credentials.ts'),
  '@/lib/proof/private-vault.mjs':lib('private-vault.mjs'),
  '@/lib/proof/request-security.mjs':lib('request-security.mjs'),
};
const hook = registerHooks({resolve(specifier,context,next) {
  return Object.hasOwn(mapping,specifier) ? {url:mapping[specifier],shortCircuit:true} : next(specifier,context);
}});
const { GET, POST } = await import('../app/api/settings/research/route.ts');
hook.deregister();

function request({owner=false, method='GET', sender=origin, body}={}) {
  const headers = {'Origin':sender,'Content-Type':'application/json'};
  if (owner) headers.Authorization='test-dev-wallet';
  return new Request(origin+'/api/settings/research',{method,headers,body:body&&JSON.stringify(body)});
}

test('anonymous and cross-origin callers cannot configure research providers', async () => {
  const body = {provider:'x',key:'test-x-token-123456789'};
  assert.equal((await GET(request())).status,403);
  assert.equal((await POST(request({method:'POST',body}))).status,403);
  assert.equal((await POST(request({owner:true,method:'POST',sender:'https://example.org',body}))).status,403);
  assert.equal(data.size,0);
});

test('verified credentials are scoped, write-only, and survive a rejected replacement', async t => {
  const good = 'test-x-token-123456789';
  t.mock.method(globalThis,'fetch', async (url,options) => {
    assert.equal(options.redirect,'manual');
    if (new URL(url).hostname === 'api.x.com') {
      assert.equal(new URL(url).pathname,'/2/tweets/search/recent');
      return options.headers.Authorization === 'Bearer '+good
        ? Response.json({meta:{result_count:0}})
        : new Response(null,{status:401});
    }
    assert.equal(url,'https://api.x.ai/v1/models');
    return Response.json({data:[{id:'grok-test'}]});
  });
  const save = body=>POST(request({owner:true,method:'POST',body}));
  const x = await save({provider:'x',key:good});
  assert.equal(x.status,200);
  assert.equal(JSON.stringify(await x.json()).includes(good),false);
  assert.equal(await openSecret(data.get('secret:research:x'),encryption,'research-x'),good);
  assert.equal((await save({provider:'x',key:'invalid-replacement-1234'})).status,422);
  assert.equal(await openSecret(data.get('secret:research:x'),encryption,'research-x'),good);
  assert.equal((await save({provider:'grok',key:'test-xai-key-12345678',model:'grok-unknown'})).status,422);
  const grok = await save({provider:'grok',key:'test-xai-key-12345678',model:'grok-test'});
  assert.equal(grok.status,200);
  const statuses = await (await GET(request({owner:true}))).json();
  assert.equal(statuses.x.configured,true);
  assert.equal(statuses.grok.model,'grok-test');
  assert.equal(JSON.stringify(statuses).includes('12345678'),false);
});
