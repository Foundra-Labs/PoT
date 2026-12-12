import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';

const db = sqliteAdapter();
const store = new EvidenceStore(db);
db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)');
const key = 'active-wallets:v2:m5';
const stamp = Date.now();
const snapshot = (checkedAt, time, slot) => ({checkedAt,blocks:[{slot,time}],requested:1,symbols:{},trades:[]});
const now = Math.floor(stamp/1000);
globalThis.buyerRefreshFixture = {store,calls:0};
const source = text => 'data:text/javascript,'+encodeURIComponent(text);
const stubs = {
  'rpc-config':source('export const configuredRpc = async () => null;'),
  'rpc-transport.mjs':source('export const readRpc = async () => ({});'),
  'active-wallets.mjs':source('export const BUYER_WINDOW_SECONDS={m5:300,h1:3600,h24:86400}; export async function collectSample(){ const f=globalThis.buyerRefreshFixture; f.calls++; return {blocks:[{slot:200,time:Math.floor(Date.now()/1000)}],requested:1,trades:[],plan:{tip:200,stride:1,window:300,slots:[200]}}; }'),
  'runtime':source('export const getStore = () => globalThis.buyerRefreshFixture.store;'),
};
const hook = registerHooks({resolve(specifier,context,next) {
  const path = specifier.replace('@/lib/proof/','');
  return Object.hasOwn(stubs,path) ? {url:stubs[path],shortCircuit:true} : next(specifier,context);
}});
const {readActiveWalletSample,savedBuyerSample} = await import('../lib/proof/active-wallet-feed.ts');
hook.deregister();

describe('buyer sample refresh', { concurrency: 1 }, () => {
  test('the cold leaderboard waits for a running refresh instead of failing on an occupied lease', async () => {
    assert.equal(await store.acquire(key,'other-worker',20),true);
    const competing = readActiveWalletSample();
    await new Promise(resolve=>setTimeout(resolve,25));
    const committed = snapshot(stamp,now,100);
    await store.putState(key,committed);
    await store.release(key,'other-worker');
    const sample = await competing;
    assert.deepEqual(sample,committed);
    assert.equal(globalThis.buyerRefreshFixture.calls,0);
  });

  test('public rankings can retain the dated sample while chat waits for fresh data', async () => {
    const stale = snapshot(stamp-6*60*1000,now-400,100);
    await store.putState(key,stale);
    assert.equal(await store.acquire(key,'other-worker',20),true);
    assert.deepEqual(await readActiveWalletSample(),stale);
    const waiting = readActiveWalletSample({waitForFresh:true});
    await new Promise(resolve=>setTimeout(resolve,25));
    const updated = snapshot(stamp+1,now,101);
    await store.putState(key,updated);
    await store.release(key,'other-worker');
    assert.deepEqual(await waiting,updated);
  });

  test('a fresh fetch is committed and can be reopened by sample ID', async () => {
    await store.putState(key,snapshot(stamp-6*60*1000,now-400,101));
    const fresh = await readActiveWalletSample();
    assert.equal(fresh.blocks[0].slot,200);
    assert.deepEqual(await savedBuyerSample(fresh.checkedAt),fresh);
    db.database.close();
  });
});
