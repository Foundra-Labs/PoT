import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveLaunchReceipt, readLaunchArchive, verifyLaunchArchive } from '../lib/proof/launch-receipt-archive.mjs';

const mint='As3rxG4S3zAfWiKfxdJmZNP2YERkif94yio9MZ7Jpump';
const base=()=>({ kind:'receipt',mint,checkedAt:'2026-12-03T00:57:00.000Z',launch:{slot:123,signature:'2'.repeat(87)},transactionsRead:24,buyers:[] });
const memory=()=>{
 const data=new Map();
 return {data, putState:async(key,value)=>data.set(key,structuredClone(value)), getState:async key=>structuredClone(data.get(key))};
};

test('one capture reopens by content hash without a provider call',async()=>{
 const store=memory();
 const receipt=base();
 const id=await archiveLaunchReceipt(store,receipt);
 const reversed=Object.fromEntries(Object.entries(receipt).reverse());
 assert.equal(await archiveLaunchReceipt(store,reversed),id);
 const saved=await readLaunchArchive(store,id);
 assert.deepEqual(saved.payload.receipt,receipt);
 assert.equal(saved.payload.network,'solana-mainnet');
 assert.match(id,/^[0-9a-f]{64}$/);
 assert.equal(store.data.size,1);
 const next=await archiveLaunchReceipt(store,{...receipt,checkedAt:'2026-12-03T00:58:00.000Z'});
 assert.notEqual(next,id);
 assert.deepEqual((await readLaunchArchive(store,id)).payload.receipt,receipt);
});

test('tampered, nonexistent, invalid, and oversized records cannot be shown',async()=>{
 const store=memory();
 const id=await archiveLaunchReceipt(store,base());
 const saved=await readLaunchArchive(store,id);
 assert.equal(await readLaunchArchive(store,'missing'),null);
 assert.equal(await readLaunchArchive(store,'f'.repeat(64)),null);
 assert.equal(await archiveLaunchReceipt(store,{...base(),transactionsRead:0}),null);
 assert.equal(await archiveLaunchReceipt(store,{...base(),extra:'a'.repeat(25000)}),null);
 const payload={...saved.payload,receipt:{...saved.payload.receipt,transactionsRead:23}};
 assert.equal(await verifyLaunchArchive(id,payload),false);
 const [key]=store.data.keys();
 store.data.set(key,payload);
 assert.equal(await readLaunchArchive(store,id),null);
});

test('offline CLI accepts exported JSON and rejects a changed payload',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'pot-verifier-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=memory(),id=await archiveLaunchReceipt(store,base());
 const path=join(dir,'receipt.json');
 await writeFile(path,JSON.stringify(await readLaunchArchive(store,id)));
 const ok=execFileSync(process.execPath,['scripts/verify-launch-receipt.mjs',path],{encoding:'utf-8'});
 assert.match(ok,new RegExp(id));
 const changed=JSON.parse(await readFile(path,'utf-8'));
 changed.payload.source='other';
 await writeFile(path,JSON.stringify(changed));
 assert.equal(spawnSync(process.execPath,['scripts/verify-launch-receipt.mjs',path]).status,1);
});
