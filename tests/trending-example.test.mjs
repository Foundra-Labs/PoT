import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { selectTrendingExamples, readTrendingExample, loadTrendingExample, trendTtl, trendingCacheable, profaneTrendName } from '../lib/proof/trending-example.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const at=Date.UTC(2026,11,3);
const recent='8BBVWBABoApUAxLfiJGd39isnL2NN3fW8TM5ZWHMpump';
const old='JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const stable='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const pool='SysvarRent111111111111111111111111111111111';
const row=(mint, attrs={})=>({relationships:{base_token:{data:{id:'solana_'+mint}}},
  attributes:{address:pool,reserve_in_usd:'10000',pool_created_at:new Date(at-3600000).toISOString(),
    volume_usd:{h1:'30000'},price_change_percentage:{h1:'-1'}, ...attrs}});
const body=(...data)=>({data,included:[recent,old,stable].map(mint=>({type:'token',id:'solana_'+mint,attributes:{address:mint,name:'Token '+mint.slice(0,4),symbol:'FIX'}}))});
const fixture=body(row(old,{pool_created_at:'2025-01-01'}),row(recent),row(stable));

test('uses a current provider-ranked exact base mint and prefers a recent pool',()=>{
  const [pick, second]=selectTrendingExamples(fixture,at);
  assert.equal(second.mint,old);
  assert.equal(pick.mint,recent);
  assert.equal(pick.pool,pool);
  assert.equal(pick.change1h,-1);
  assert.equal(pick.recentlyCreated,true);
  assert.deepEqual(selectTrendingExamples(body(row(stable),row(recent,{reserve_in_usd:null})),at),[]);
  assert.equal(selectTrendingExamples(body(row(old,{pool_created_at:'2025-01-01'})),at)[0].mint,old);
  const mismatched = body(row(recent));
  mismatched.included[0].attributes.address=old;
  assert.deepEqual(selectTrendingExamples(mismatched,at),[]);
  assert.equal(selectTrendingExamples(body(row(recent),row(recent),row(old)),at).length,2);
});

test('tries configured CoinGecko first and does not leak the key to the fallback',async()=>{
  const calls=[];
  const r=await readTrendingExample({proKey:'fixture-not-real',now:()=>at,get:async(url,init)=>{
    calls.push(url.origin);
    assert.equal(url.searchParams.get('duration'),'1h');
    assert.equal(init.redirect,'manual');
    if(calls.length===1){
      assert.equal(url.pathname,'/api/v3/onchain/networks/solana/trending_pools');
      assert.equal(init.headers.get('x-cg-pro-api-key'),'fixture-not-real');
      return new Response(null,{status:429});
    }
    assert.equal(init.headers.has('x-cg-pro-api-key'),false);
    return Response.json(fixture);
  }});
  assert.deepEqual(calls,['https://pro-api.coingecko.com','https://api.geckoterminal.com']);
  assert.equal(r.kind,'featured');
  assert.equal(r.source,'GeckoTerminal');
  assert.equal(r.expiresAt,at+trendTtl);
});

test('expired and failed provider data cannot resurrect an old example',async t=>{
  const db=sqliteAdapter(); t.after(()=>db.database.close());
  const store=new EvidenceStore(db);
  let clock=at, spent=0, calls=0;
  const reserve=async()=>{spent++;};
  const ready=()=>{calls++;return {kind:'featured',picks:[{mint:recent}],observedAt:clock,expiresAt:clock+trendTtl};};
  const now=()=>clock;
  const observation=await loadTrendingExample(store,reserve,ready,now);
  clock+=trendTtl-1;
  assert.deepEqual(await loadTrendingExample(store,reserve,ready,now),observation);
  assert.equal(calls,1);
  assert.equal(spent,1);
  clock++;
  assert.equal((await loadTrendingExample(store,reserve,()=>({kind:'unavailable'}),now)).kind,'unavailable');
  assert.equal(spent,2);
  assert.equal((await loadTrendingExample(store,reserve,ready,now)).kind,'unavailable');
  assert.equal(spent,2);
  clock += 45_000;
  assert.equal((await loadTrendingExample(store,reserve,ready,now)).observedAt,clock);
  assert.equal(spent,3);
  assert.equal(calls,2);
});

test('an empty or failed trending read is not stored as fresh', async t => {
  const db = sqliteAdapter(); t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  let calls = 0;
  let clock = at;
  const now = () => clock;
  const empty = () => { calls += 1; return { kind: 'no-pick' }; };
  assert.equal(trendingCacheable({ kind: 'no-pick' }, at), false);
  assert.equal(trendingCacheable({ kind: 'unavailable' }, at), false);
  assert.equal(trendingCacheable({ kind: 'featured', picks: [], expiresAt: at + trendTtl }, at), false);
  assert.equal((await loadTrendingExample(store, async () => {}, empty, now)).kind, 'no-pick');
  assert.equal((await loadTrendingExample(store, async () => {}, empty, now)).kind, 'no-pick');
  assert.equal(calls, 1);
  clock += 45_000;
  assert.equal((await loadTrendingExample(store, async () => {}, empty, now)).kind, 'no-pick');
  assert.equal(calls, 2);
});

test('profane tickers and names are dropped and never masked', () => {
  const named = body(row(recent), row(old, { pool_created_at: '2025-01-01' }));
  const rude = named.included.find(item => item.id === 'solana_' + recent);
  rude.attributes.name = 'Oh Shit';
  rude.attributes.symbol = 'SHIT';
  const picks = selectTrendingExamples(named, at);
  assert.equal(profaneTrendName('Oh Shit', 'SHIT'), true);
  assert.equal(profaneTrendName('Jupiter', 'JUP'), false);
  for (const symbol of ['p=nis', 'p3nis', 'p.e.n.i.s']) {
    assert.equal(profaneTrendName('Token', symbol), true, symbol);
    assert.equal(profaneTrendName(symbol, 'JUP'), true, symbol);
    const hidden = body(row(recent));
    const rowToken = hidden.included.find(item => item.id === 'solana_' + recent);
    rowToken.attributes.name = 'Token';
    rowToken.attributes.symbol = symbol;
    assert.equal(selectTrendingExamples(hidden, at).some(pick => pick.mint === recent), false, symbol);
  }
  const kept = body(row(old, { pool_created_at: '2025-01-01' }));
  const jup = kept.included.find(item => item.id === 'solana_' + old);
  jup.attributes.name = 'Jupiter';
  jup.attributes.symbol = 'JUP';
  assert.equal(selectTrendingExamples(kept, at).some(pick => pick.symbol === 'JUP'), true);
  assert.equal(picks.some(pick => pick.mint === recent), false);
  assert.equal(picks.some(pick => pick.mint === old), true);
  const rendered = JSON.stringify(picks);
  assert.equal(rendered.includes('*'), false);
  assert.equal(rendered.toLowerCase().includes('shit'), false);
});

test('the liquidity and volume filter keeps a normal pool', () => {
  const picks = selectTrendingExamples(body(row(old, { pool_created_at: '2025-01-01', reserve_in_usd: '8200', volume_usd: { h1: '1500' } })), at);
  assert.equal(picks.length, 1);
  assert.equal(picks[0].mint, old);
  assert.equal(picks[0].liquidityUsd, 8200);
  assert.deepEqual(selectTrendingExamples(body(row(old, { reserve_in_usd: '4999' })), at), []);
  assert.deepEqual(selectTrendingExamples(body(row(old, { volume_usd: { h1: '0' } })), at), []);
});

test('a failed trending feed hides the section', async () => {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const compiled = ts.transpileModule(readFileSync(new URL('../components/trending-example.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])[^'"]+\.module\.css\1/g, 'from "data:text/javascript,export default new Proxy({},{get:(_,k)=>String(k)})"')
    .replace(/from (['"])@\/lib\/proof\/readout\.mjs\1/g, 'from "data:text/javascript,export function formatTokenPrice(value){return value==null?null:String(value)}"')
    .replace(/from (['"])@\/lib\/proof\/trending-example\.mjs\1/g, (_, quote) => `from ${quote}${new URL('../lib/proof/trending-example.mjs', import.meta.url).href}${quote}`);
  const view = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  const hidden = renderToStaticMarkup(createElement(view.TrendingSection, { snapshot: null, failed: true, disabled: false, onCheck() {} }));
  const pending = renderToStaticMarkup(createElement(view.default, { disabled: false, onCheck() {} }));
  assert.equal(hidden, '');
  assert.match(pending, /Trending on Solana/);
  assert.equal(hidden.includes('No current pools') || pending.includes('No current pools'), false);
  const now = Date.now();
  const shown = renderToStaticMarkup(createElement(view.TrendingSection, {
    snapshot: {
      kind: 'featured', source: 'GeckoTerminal', observedAt: now, expiresAt: now + 60_000,
      picks: [{ mint: recent, pool, name: 'Post-Quantum Cat', symbol: 'PQC', liquidityUsd: 38000, volume1hUsd: 320000, change1h: 12 }],
    },
    failed: false,
    disabled: false,
    onCheck() {},
  }));
  assert.match(shown, /Trending on Solana/);
  assert.match(shown, /Post-Quantum Cat/);
  assert.match(shown, /Pool reserve /);
  assert.doesNotMatch(shown, /Liquidity /);
  assert.equal(shown.includes('No current pools'), false);
  const observed = new Date(now).toISOString();
  assert.match(shown, new RegExp('dateTime="' + observed + '"'));
  assert.match(shown, /as of /);
  assert.match(shown, /Data by GeckoTerminal/);
  assert.match(shown, /href="https:\/\/www\.geckoterminal\.com"/);
  assert.doesNotMatch(shown, /Data by CoinGecko API/);
  const coingecko = renderToStaticMarkup(createElement(view.TrendingSection, {
    snapshot: {
      kind: 'featured', source: 'CoinGecko', observedAt: now, expiresAt: now + 60_000,
      picks: [{ mint: recent, pool, name: 'Post-Quantum Cat', symbol: 'PQC', liquidityUsd: 38000, volume1hUsd: 320000, change1h: 12 }],
    },
    failed: false, disabled: false, onCheck() {},
  }));
  assert.match(coingecko, /Data by CoinGecko API/);
  assert.match(coingecko, /href="https:\/\/www\.coingecko\.com\/en\/api"/);
  assert.doesNotMatch(coingecko, /Data by GeckoTerminal/);
  const flat = renderToStaticMarkup(createElement(view.TrendingSection, {
    snapshot: {
      kind: 'featured', source: 'GeckoTerminal', observedAt: now, expiresAt: now + 60_000,
      picks: [{ mint: recent, pool, name: 'Post-Quantum Cat', symbol: 'PQC', liquidityUsd: 38000, volume1hUsd: 320000, change1h: 0 }],
    },
    failed: false, disabled: false, onCheck() {},
  }));
  assert.match(flat, />0%</);
  assert.equal(flat.includes('pot-up'), false);
  assert.equal(flat.includes('pot-down'), false);
});
