import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { EvidenceStore, sha256 } from '../lib/proof/store.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const db = sqliteAdapter();
db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT)');
const store = new EvidenceStore(db);
const fixture = {store, searches: [], social: {summary:{exactCoverage:'complete'}, evidence:{rows:[]}}};
globalThis.mintEvidenceFixture = fixture;
const mocks = {
  './runtime': 'export const getStore = () => globalThis.mintEvidenceFixture.store;',
  './mint-investigation': `export async function investigatePosts(mint, symbol, ticker, observed) {
    globalThis.mintEvidenceFixture.searches.push({mint,symbol,ticker,observed}); return globalThis.mintEvidenceFixture.social;
  } export async function analyzeEvidence(){throw Error('provider unavailable')}`,
  './x-evidence-live': "export async function summarizeXEvidence(){throw Error('provider unavailable')}",
};
const hook = registerHooks({resolve(path, context, next) {
  if (path === './buyer-overlap' || path === './buyer-timeline') return next(path + '.ts', context);
  if (Object.hasOwn(mocks,path)) return {url:'data:text/javascript,'+encodeURIComponent(mocks[path]),shortCircuit:true};
  return next(path,context);
}});
const {saveMintReport,mintSampleWithHistory} = await import('../lib/proof/mint-reports.ts');
hook.deregister();

test('saved buyer samples preserve overlap, and a model failure still stores the evidence table', async () => {
  const chain = {mint:'mint',symbol:'ABC',slots:[100],trades:[{wallet:'buyer',signature:'receipt',slot:100}],
    overlap:{targetBuyers:1,matchedWallets:0,matchedMints:0,rows:[]}};
  const free = await saveMintReport(chain, 'save');
  assert.equal(free.id, await sha256({chain, social:null, grok:null, xSummary:null}));
  assert.equal(fixture.searches.length,0);
  for (const action of ['investigate','ticker']) {
    const saved = await saveMintReport(chain, action);
    const search = fixture.searches.at(-1);
    // Branch investigations always include the cashtag search. The action no longer gates it.
    assert.equal(search.ticker, true);
    assert.equal(search.observed[0].signature, 'receipt');
    const reopened = await store.getState('mint-investigation:'+saved.id);
    assert.deepEqual(reopened.social.evidence,fixture.social.evidence);
    assert.equal(reopened.grok.status,'unavailable');
    assert.equal(reopened.xSummary.status,'unavailable');
    assert.deepEqual(reopened.chain.overlap,chain.overlap);
  }
});

test('a saved wallet timeline reopens with the same witnesses after the sample ring changes', async () => {
  const trade=(slot,signature)=>({wallet:'buyer',mint:'mint',side:'buy',slot,index:0,signature});
  const sample=(slot,signature)=>({checkedAt:slot*1000,symbols:{},requested:1,blocks:[{slot,time:slot}],trades:[trade(slot,signature)]});
  await store.putState('buyer-sample:v1:0',sample(500,'sig-earlier'));
  const chain=await mintSampleWithHistory('mint',sample(550,'sig-return'));
  const saved=await saveMintReport(chain,'save');
  await store.putState('buyer-sample:v1:0',sample(600,'sig-replacement'));
  const reopened=await store.getState('mint-investigation:'+saved.id);
  assert.equal(reopened.chain.timelines.rows[0].repeat,true);
  assert.deepEqual(reopened.chain.timelines.rows[0].witnesses,['sig-earlier','sig-return']);
  assert.deepEqual(reopened.chain.timelines,chain.timelines);
});
