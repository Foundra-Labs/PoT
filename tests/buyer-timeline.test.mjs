import assert from 'node:assert/strict';
import test from 'node:test';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { readWalletTimelines, walletTimelines } from '../lib/proof/buyer-timeline.ts';

const stamp = Date.parse('2026-11-30T18:00:00Z');
const mint = 'mint-A', wallet = 'wallet-A';
const buy = (slot,signature,extra={}) => ({mint,wallet,side:'buy',index:2,slot,signature,...extra});
const sample = (age,slots,trades) => ({checkedAt:stamp-age*1000,blocks:slots.map(slot=>({slot,time:stamp/1000-120+slot-100})),trades});
const first = sample(60,[100,101,102],[buy(101,'first'),buy(102,'shared')]);
const current = sample(0,[102,103,104],[buy(102,'shared'),buy(103,'return'),buy(104,'sold',{side:'sell'}),
  buy(104,'wrong mint',{mint:'mint-B'}),buy(104,'other wallet',{wallet:'wallet-B'})]);

test('overlapping samples preserve distinct slots, wallet, mint and direction and prove an actual return buy', () => {
  const out=walletTimelines(mint,[wallet],current,[first,first]);
  assert.equal(out.samples,2);
  assert.equal(out.distinctSlots,5);
  assert.equal(out.comparable,true);
  assert.equal(out.from,new Date(first.blocks[0].time*1000).toISOString());
  assert.equal(out.to,new Date(current.blocks.at(-1).time*1000).toISOString());
  const [row]=out.rows;
  assert.equal(row.buys,3);
  assert.equal(row.sells,1);
  assert.equal(row.repeat,true);
  assert.deepEqual(row.events.map(e=>e.signature),['first','shared','return','sold']);
  assert.deepEqual(row.witnesses,['first','return']);
  assert.equal(row.events.at(-2).sample,stamp);
  assert.equal(row.events[0].sample,first.checkedAt);
  assert.equal(row.to,row.events.at(-1).utc);
  assert.equal(row.from,row.events[0].utc);
});

test('re-reading a buy, buying twice within one sample, and selling in a later one do not establish a repeat', () => {
  const latter=sample(0,[102,103],[buy(102,'shared'),buy(103,'first',{side:'sell'})]);
  const r=walletTimelines(mint,[wallet],latter,[first]).rows[0];
  assert.equal(r.repeat,false);
  assert.deepEqual([r.buys,r.sells],[2,1]);
  const duplicated=walletTimelines(mint,[wallet],{...first,checkedAt:stamp},[first]);
  assert.equal(duplicated.comparable,false);
  assert.equal(duplicated.rows[0].repeat,false);
});

test('missing archive, covered slots with no activity, and out-of-window observations stay distinct', () => {
  const future=sample(-1,[105],[buy(105,'future')]), expired=sample(601,[90],[buy(90,'expired')]);
  const other=sample(100,[99],[buy(99,'irrelevant',{mint:'mint-B'})]);
  const emptyAnchor=sample(0,[104],[]);
  const h=walletTimelines(mint,[wallet],emptyAnchor,[other,expired,future]);
  assert.equal(h.samples,2);
  assert.equal(h.comparable,true);
  assert.deepEqual(h.rows[0].events,[]);
  const absent=walletTimelines(mint,[wallet],emptyAnchor,[],false);
  assert.equal(absent.archiveAvailable,false);
  assert.equal(absent.comparable,false);
  assert.equal(absent.distinctSlots,1);
});

test('bounds retained samples and receipts while keeping both repeat-buy witnesses', () => {
  const prior=Array.from({length:15},(_,i)=>sample(15-i,[101+i],[buy(101+i,'p'+i)]));
  const anchor=sample(0,[120],Array.from({length:38},(_,i)=>buy(120,'z'+i,{index:i})));
  const out=walletTimelines(mint,[wallet],anchor,prior);
  assert.equal(out.samples,8);
  const [row]=out.rows;
  assert.equal(row.buys,45);
  assert.equal(row.events.length,20);
  assert.ok(row.witnesses.every(sig=>row.events.some(e=>e.signature===sig)));
  assert.equal(row.events.at(-1).signature,'z37');
});

test('the existing sample ring supplies only preceding mint and wallet receipts, with anchor-only fallback on failure', async () => {
  const db=sqliteAdapter(),store=new EvidenceStore(db);
  db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT)');
  await store.putState('buyer-sample:v1:1',first);
  await store.putState('buyer-sample:v1:2',current);
  await store.putState('buyer-sample:v1:3',sample(-30,[105],[buy(105,'future')]));
  await store.putState('unrelated',sample(150,[98],[buy(98,'private')]));
  const history=await readWalletTimelines(store,mint,[wallet],current);
  assert.deepEqual(history,walletTimelines(mint,[wallet],current,[first]));
  const failed=await readWalletTimelines({all:async()=>{throw Error('indisposed')}},mint,[wallet],current);
  assert.equal(failed.archiveAvailable,false);
  assert.equal(failed.rows[0].buys,2);
  assert.equal(failed.comparable,false);
});
