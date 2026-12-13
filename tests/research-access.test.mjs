import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { EvidenceStore,sha256 } from '../lib/proof/store.mjs';

const fixtureUrl='data:text/javascript,'+encodeURIComponent(`
  export const fixture={store:null,mint:''},env={};
  export function getStore(){return fixture.store;}
  export function settings(){return {tokenMint:fixture.mint,receivingWallet:'',monthlyBudgetLamports:'0',sourceUrl:'proof.example.test'};}
  export async function rpc(){throw Error('Unexpected fixture RPC');}
  export async function markets(){throw Error('Unexpected fixture market read');}
`);
const hooks=registerHooks({resolve(specifier,context,next){
  if(['cloudflare:workers','./runtime','./wallet-live'].includes(specifier))return {url:fixtureUrl,shortCircuit:true};
  if(specifier==='./access')return {url:new URL('../lib/proof/access.ts',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {sameOrigin,session,withAllowance}=await import('../lib/proof/access.ts');
const {withPublicResearch}=await import('../lib/proof/research.ts');
const {fixture,env}=await import(fixtureUrl);
hooks.deregister();
const origin='https://proof.example.test',wallet='So11111111111111111111111111111111111111112';
async function database(t){
  const db=sqliteAdapter();
  db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL)');
  const store=fixture.store=new EvidenceStore(db),token=crypto.randomUUID()+crypto.randomUUID(),sessionKey='session:'+await sha256(token);
  await store.putState(sessionKey,{address:wallet,origin,expires:Date.now()+60000});
  const request=new Request(origin+'/api/wallet',{headers:{cookie:'pot_session='+token,origin}});
  t.after(()=>db.database.close());
  return {db:db.database,store,request,sessionKey,token};
}

test('sessions are scoped to the issuing origin and expiry, and origin failures use403',async t=>{
  const {store,request,sessionKey,token}=await database(t);
  assert.equal((await session(request)).address,wallet);
  assert.equal(await session(new Request('https://other.test/api/wallet',{headers:{cookie:'pot_session='+token}})),null);
  assert.equal(await session(new Request(origin,{headers:{cookie:'pot_session=forged'}})),null);
  await store.putState(sessionKey,{address:wallet,origin,expires:Date.now()-1});
  assert.equal(await session(request),null);
  assert.throws(()=>sameOrigin(new Request(origin,{headers:{origin:'https://other.test'}})),error=>error.status===403);
});

test('completed wallet research consumes its allowance once and a failed lookup consumes none',async t=>{
  const {store,request}=await database(t);
  await assert.rejects(withAllowance(request,async()=>{throw Error('Provider unavailable');}),/Provider unavailable/);
  assert.equal(await store.getState('usage:'+wallet),null);
  assert.equal(await withAllowance(request,async()=>'report'),'report');
  assert.equal((await store.getState('usage:'+wallet)).used,1);
  await assert.rejects(withAllowance(request,async()=>'unexpected second report'),error=>error.status===429);
});

test('a delayed wallet lookup cannot overwrite consumption recorded by its replacement lease owner',async t=>{
  const {db,store,request}=await database(t),key='usage:'+wallet;
  const newer={lastSuccess:Date.now(),day:new Date().toISOString().slice(0,10),used:17};
  await assert.rejects(withAllowance(request,async()=>{
    db.prepare('UPDATE leases SET owner=? WHERE name=?').run('newer-request',key);
    await store.putState(key,newer);
    return 'late report';
  }),error=>error.status===409);
  assert.deepEqual(await store.getState(key),newer);
  assert.equal(db.prepare('SELECT owner FROM leases WHERE name=?').get(key).owner,'newer-request');
});

test('public research also rejects expired commits and leaves a newer recharge timer intact',async t=>{
  const {db,store,request}=await database(t),key='public-usage:'+wallet;
  const newer={lastSuccess:Date.now()+5000};
  await assert.rejects(withPublicResearch(request,async()=>{
    db.prepare('UPDATE leases SET expires=0 WHERE name=?').run('research:'+wallet);
    await store.putState(key,newer);
    return 'late report';
  }),error=>error.status===409);
  assert.deepEqual(await store.getState(key),newer);
});

test('verified dev research uses the short cooldown and does not consume a member allowance',async t=>{
  const {store,request}=await database(t);
  env.POT_DEV_WALLET=wallet;
  t.after(()=>{delete env.POT_DEV_WALLET;});
  const used={lastSuccess:Date.now(),day:new Date().toISOString().slice(0,10),used:30};
  await store.putState('usage:'+wallet,used);
  assert.equal(await withPublicResearch(request,async()=>'admin report'),'admin report');
  assert.deepEqual(await store.getState('usage:'+wallet),used);
  assert.equal(await store.getState('public-usage:'+wallet),null);
  await assert.rejects(withPublicResearch(request,async()=>'too fast'), error => {
    assert.equal(error.status, 429);
    assert.match(error.message, /Please wait 30 seconds/);
    return true;
  });
  env.POT_DEV_WALLET='11111111111111111111111111111111';
  assert.equal(await withPublicResearch(request,async()=>'member report'),'member report');
  assert.deepEqual(await store.getState('usage:'+wallet),used);
});
