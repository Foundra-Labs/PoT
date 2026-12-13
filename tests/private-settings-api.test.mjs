import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { heliusEndpoint, openSecret } from '../lib/proof/private-vault.mjs';

const fixtureUrl='data:text/javascript,'+encodeURIComponent(`
  export const env={POT_SETTINGS_KEY:'a'.repeat(64)};
  export const fixture={owner:true,authFailure:false,stored:null,reads:0};
  export async function walletAdmin(){if(fixture.authFailure)throw Error('internal-session-database-detail');return fixture.owner;}
  export function sameOrigin(request){if(request.headers.get('origin')!==new URL(request.url).origin)throw Object.assign(Error('Request origin does not match this app.'),{status:403});}
  export async function rpcConnectionStatus(){fixture.reads++;return {configured:Boolean(fixture.stored),checkedAt:fixture.stored?.checkedAt??null,slot:fixture.stored?.slot??null};}
  export function getStore(){return {async putState(key,value){fixture.stored={...value};}};}
`);
const hooks=registerHooks({resolve(specifier,context,next){
  if(['cloudflare:workers','@/lib/proof/accounts','@/lib/proof/access','@/lib/proof/rpc-config','@/lib/proof/runtime'].includes(specifier))return {url:fixtureUrl,shortCircuit:true};
  if(specifier.startsWith('@/lib/proof/'))return {url:new URL('../'+specifier.slice(2),import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const route=await import('../app/api/settings/rpc/route.ts');
const {fixture,env}=await import(fixtureUrl);
hooks.deregister();
const origin='https://proof.example.test',apiKey='test-only-key-1234567890';
const get=()=>new Request(origin+'/api/settings/rpc');
const post=(api=apiKey,site=origin)=>new Request(origin+'/api/settings/rpc',{method:'POST',headers:{origin:site,'content-type':'application/json'},body:JSON.stringify({apiKey:api})});

test('private connection auth fails closed with controlled JSON for anonymous users and session outages',async()=>{
  fixture.owner=false;fixture.authFailure=false;fixture.stored=null;fixture.reads=0;
  assert.equal((await route.GET(get())).status,403);
  assert.equal((await route.POST(post())).status,403);
  assert.equal(fixture.reads,0);
  fixture.owner=true;fixture.authFailure=true;
  for(const response of [await route.GET(get()),await route.POST(post())]){
    assert.equal(response.status,503);
    assert.equal((await response.text()).includes('internal-session-database-detail'),false);
  }
  fixture.authFailure=false;
});

test('origin, invalid storage key and arbitrary endpoints are rejected before any provider call',async t=>{
  fixture.owner=true;fixture.authFailure=false;fixture.stored=null;
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('unexpected network call');});
  assert.equal((await route.POST(post(apiKey,'https://foreign.test'))).status,403);
  assert.equal((await route.POST(post('https://foreign.test/?api-key='+apiKey))).status,400);
  env.POT_SETTINGS_KEY='malformed-key';
  assert.equal((await (await route.GET(get())).json()).ready,false);
  assert.equal((await route.POST(post())).status,503);
  assert.equal(calls,0);assert.equal(fixture.stored,null);
  env.POT_SETTINGS_KEY='a'.repeat(64);
});

test('verified mainnet settings store authenticated ciphertext and never return the supplied API key',async t=>{
  fixture.owner=true;fixture.authFailure=false;fixture.stored=null;env.POT_SETTINGS_KEY='a'.repeat(64);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const {method,params}=JSON.parse(options.body);calls.push({url,method,params,redirect:options.redirect});
    return Response.json({result:method==='getGenesisHash'?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':123456789});
  });
  const saved=await route.POST(post());
  assert.equal(saved.status,200);
  const payload=await saved.text();
  assert.equal(payload.includes(apiKey),false);assert.equal(payload.includes('ciphertext'),false);
  assert.equal(JSON.stringify(fixture.stored).includes(apiKey),false);
  assert.equal(await openSecret(fixture.stored,env.POT_SETTINGS_KEY),heliusEndpoint(apiKey));
  assert.equal(calls.length,2);assert.ok(calls.every(call=>call.url===heliusEndpoint(apiKey)&&call.redirect==='manual'));
  assert.deepEqual(calls.find(call=>call.method==='getSlot').params,[{commitment:'finalized'}]);
  assert.equal((await (await route.GET(get())).json()).configured,true);
});

test('provider failure does not reveal credentials or overwrite an existing verified setting',async t=>{
  const original=structuredClone(fixture.stored);
  t.mock.method(globalThis,'fetch',async()=>{throw Error('provider failed at '+heliusEndpoint(apiKey));});
  const response=await route.POST(post());
  assert.equal(response.status,400);assert.equal((await response.text()).includes(apiKey),false);
  assert.deepEqual(fixture.stored,original);
});
