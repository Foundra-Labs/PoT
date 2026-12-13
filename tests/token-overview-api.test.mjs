import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const fixtureUrl='data:text/javascript,'+encodeURIComponent(`
export const target={network:'solana',mint:'exact-mint',pool:'exact-pool'};
export const id='03b08752-3e06-43a2-ba3f-2c0274c7bfd1';
export const calls={brief:0,holders:0,teaser:0,bundle:0,limit:0,xSearch:0,xPost:0};
export const state={access:{signedIn:false,tools:false,charts:false},recent:null,xConfigured:false};
export const getStore=()=>({});
export async function enforceRequestRate(){calls.limit++;}
export function normalizeBundleId(id){return /^[0-9a-f]{64}$/.test(id??'')?id:null;}
export async function tokenBundleReceipt(network,mint,bundleId){calls.bundle++;return {network,mint,bundleId,status:'verified'};}
export async function workspaceEntitlement(){return state.access;}
export async function recentPoolReport(_,account,target){return account==='owner'&&target.pool==='exact-pool'?state.recent:null;}
export async function reopenChainJob(_,account,report){return account==='owner'&&report===id?{status:'completed',results:[{chain:'solana',tokens:[target]}]}:null;}
export class TokenBriefError extends Error {constructor(code,message){super(message);this.code=code;}}
export function tokenBriefTarget(network,mint,pool){if(!network||!mint||!pool)throw new TokenBriefError('invalid_target','invalid');return {network,mint,pool};}
export async function loadTokenBrief(target){calls.brief++;return {target,market:target,fetchedAt:123,checks:[{id:'private-risk'}],sources:[]};}
export const xSearchConfigured=()=>state.xConfigured;
export async function findTokenPosts(mint){calls.xSearch++;return {posts:[{id:'1909053221086826597',mint}],status:'available',capped:false};}
export function parsePostLink(link){if(link!=='https://x.com/example/status/1909053221086826597')throw Error();return {url:link};}
export async function loadXPost(link){calls.xPost++;return {url:link,excerpt:'About '+target.mint,source:'x-oembed'};}
export async function tokenScanner(){calls.teaser++;return {tokens:[{...target,symbol:'TEST',checkedAt:1700000020,change:{m5:7,h1:12,h24:23},liquidity:9000,score:65},{...target,pool:'falling-pool',change:{m5:-4,h1:-2,h24:-1},checkedAt:1700000020}]};}
export async function tokenKolHolders(){calls.holders++;return {holders:[{wallet:'wallet1',name:'KOL',amount:'2.4'}],checked:1,attempted:1,status:'complete'};}
export const marketMovers=(feed,_now,_limit,window='h24',side='gainers')=>feed.tokens.filter(row=>side==='decliners'?row.change[window]<0:row.change[window]>0);
export const rankedBoards=()=>({m5:{rows:[{score:65}]},h1:{rows:[]},h24:{rows:[]}});
`);
const hook=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,'+encodeURIComponent('export const env={POT_RATE_SALT:"rate-salt-value-16"}'),shortCircuit:true};
  if(specifier==='@/lib/proof/workspace-gate.mjs')return {url:new URL('../lib/proof/workspace-gate.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier.startsWith('@/lib/proof/'))return {url:fixtureUrl,shortCircuit:true};
  return next(specifier,context);
}});
const {GET}=await import('../app/api/token-overview/route.ts'),{state,calls,target,id}=await import(fixtureUrl);
hook.deregister();
const request=(params={})=>new Request('https://proof.example/api/token-overview?'+new URLSearchParams({...target,...params}));
test('signed-out token cards give only the teaser; locked requests never read paid sources',async()=>{
  assert.equal((await GET(request())).status,401);
  assert.equal((await GET(request({part:'holders'}))).status,401);
  const teaser=await (await GET(request({part:'preview'}))).json();
  assert.deepEqual(teaser,{target,preview:{symbol:'TEST',change:23,window:'h24',asOf:1700000020}});
  assert.equal(calls.brief,0);assert.equal(calls.holders,0);assert.equal(calls.teaser,1);
});
test('an entitled wallet or an exact saved report can open the card and verify sampled holders',async()=>{
  state.access={signedIn:true,tools:false,charts:true,accountId:'owner'};
  assert.equal((await GET(request())).status,402);
  assert.equal((await GET(request({pool:'other-pool',scan:id}))).status,402);
  const paid=await (await GET(request({scan:id}))).json();
  assert.deepEqual(paid.ratings,{m5:65,h1:null,h24:null});assert.equal(paid.scanId,id);
  state.recent=id;
  assert.equal((await (await GET(request())).json()).scanId,id);
  assert.equal((await (await GET(request({part:'holders',scan:id}))).json()).holders[0].amount,'2.4');
  assert.equal((await GET(request({part:'holders',pool:'other-pool',scan:id}))).status,402);
  state.access={signedIn:true,tools:true,charts:true,accountId:'pass'};
  assert.equal((await GET(request())).status,200);
});

test('bundle verification respects exact saved pool access and validates before spending provider work',async()=>{
  const bundle='a'.repeat(64);
  state.access={signedIn:false,tools:false,charts:false};
  assert.equal((await GET(request({part:'bundle',id:bundle}))).status,401);
  state.access={signedIn:true,tools:false,charts:true,accountId:'owner'};state.recent=null;
  assert.equal((await GET(request({part:'bundle',id:bundle,pool:'other-pool',scan:id}))).status,402);
  assert.equal((await GET(request({part:'bundle',id:'bad',scan:id}))).status,400);
  assert.equal(calls.bundle,0);assert.equal(calls.limit,0);
  const res=await GET(request({part:'bundle',id:bundle,scan:id}));
  assert.equal(res.status,200);
  assert.deepEqual(await res.json(),{network:'solana',mint:target.mint,bundleId:bundle,status:'verified'});
  assert.equal(calls.bundle,1);assert.equal(calls.limit,1);
});


test('X search and post inspection honor the exact saved-pool entitlement',async()=>{
  const post='https://x.com/example/status/1909053221086826597';
  state.access={signedIn:false,tools:false,charts:false};state.xConfigured=false;
  assert.equal((await GET(request({part:'x-posts'}))).status,401);
  state.access={signedIn:true,tools:false,charts:true,accountId:'owner'};state.recent=null;
  assert.equal((await GET(request({part:'x-post',pool:'other-pool',scan:id,post}))).status,402);
  assert.equal((await GET(request({part:'x-post',scan:id,post:'https://example.com/'}))).status,400);
  assert.equal(calls.xPost,0);assert.equal(calls.xSearch,0);
  assert.equal((await (await GET(request({part:'x-posts',scan:id}))).json()).status,'unconfigured');
  assert.equal(calls.xSearch,0);
  const inspected=await (await GET(request({part:'x-post',scan:id,post}))).json();
  assert.equal(inspected.hasMint,true);
  assert.equal(inspected.post.source,'x-oembed');
  state.xConfigured=true;
  const results=await (await GET(request({part:'x-posts',scan:id}))).json();
  assert.equal(results.posts[0].mint,target.mint);
  assert.equal(calls.xSearch,1);
});

test('public previews enforce the selected top-20 window and exact pool without paid access',async()=>{
  const same=await (await GET(request({part:'preview',window:'m5'}))).json();
  assert.equal((await (await GET(request({part:'preview',window:'m5',pool:'falling-pool'}))).json()).preview.change,-4);
  assert.equal(same.preview.change,7);assert.equal(same.preview.window,'m5');
  assert.equal((await (await GET(request({part:'preview',window:'h1'}))).json()).preview.change,12);
  assert.equal((await (await GET(request({part:'preview',window:'m5',pool:'unlisted'}))).json()).preview,null);
  assert.equal((await GET(request({part:'preview',window:'h7'}))).status,400);
});
