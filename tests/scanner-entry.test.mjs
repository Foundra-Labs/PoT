import test from 'node:test';
import assert from 'node:assert/strict';
import {lookupLink,poolLookupInput} from '../lib/proof/lookup-input.mjs';
import {resolveSolanaPool} from '../lib/proof/pool-lookup.mjs';
import {scanProblem,validScanAttempt,rankedOutcome} from '../lib/proof/scan-attempt.mjs';
import {beginScanAttempt} from '../lib/proof/browser-activity.mjs';
import {saveScanAttempt,scanAttemptReport} from '../lib/proof/scan-attempt-store.mjs';
import {EvidenceStore} from '../lib/proof/store.mjs';
import {sqliteAdapter} from '../services/sqlite.mjs';
import {readFileSync} from 'node:fs';
const mint='So11111111111111111111111111111111111111112',pool='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
test('search routes allowlisted mainnet token, generic account, pool and profile links without forwarding queries',()=>{
  for(const [url,type,value] of [
    ['https://pump.fun/coin/'+mint+'?utm_source=private','mint',mint],['https://pump.fun/'+mint,'mint',mint],
    ['https://solscan.io/token/'+mint,'mint',mint],['https://solscan.io/account/'+mint,'account',mint],
    ['https://explorer.solana.com/address/'+mint+'?cluster=mainnet-beta','account',mint],
    ['https://www.geckoterminal.com/solana/pools/'+pool,'pool',pool],['https://dexscreener.com/solana/'+pool,'pool',pool],
    ['https://x.com/trader?s=20','profile','@trader']]){
    assert.deepEqual(lookupLink(url),{type,value});
  }
  for(const link of ['https://dexscreener.com/base/'+pool,'https://pump.fun.attacker.example/coin/'+mint,'https://solscan.io/tx/'+mint,'https://explorer.solana.com/address/'+mint+'?cluster=devnet','https://user@pump.fun/coin/'+mint,'https://pump.fun:43/coin/'+mint,'http://pump.fun/coin/'+mint,'https://dexscreener.com/solana/notanaddress']){
    assert.equal(lookupLink(link)?.type,'unsupported');
  }
  assert.equal(lookupLink('$SOL'),null);assert.equal(poolLookupInput('?view=terminal&pair='+pool),'https://dexscreener.com/solana/'+pool);
  assert.equal(poolLookupInput('?view=market&pair='+pool),null);
});
test('pair resolution requires the exact pool, chain and a consistent base mint',async()=>{
  const exact={chainId:'solana',pairAddress:pool,baseToken:{address:mint},quoteToken:{address:pool}};
  const get=async url=>{
    if(String(url).includes('geckoterminal'))return new Response(null,{status:404});
    assert.equal(url,'https://api.dexscreener.com/latest/dex/pairs/solana/'+pool);
    return Response.json({pairs:[{...exact,chainId:'base'},exact]});
  };
  assert.deepEqual(await resolveSolanaPool(pool,get),{address:mint,pool});
  for(const [payload,status] of [[{pairs:null},404],[{pairs:[{...exact,chainId:'base'}]},404],[{pairs:[{...exact,pairAddress:mint}]},404],[{pairs:[exact,{...exact,baseToken:{address:pool}}]},503],[{pairs:[{...exact,baseToken:{address:'wrong'}}]},503],[{},503]]){
    await assert.rejects(resolveSolanaPool(pool,async url=>url.includes('geckoterminal')?new Response(null,{status:404}):Response.json(payload)),e=>e.status===status);
  }
  await assert.rejects(resolveSolanaPool(pool,async()=>new Response(null,{status:429})),e=>e.status===503);
});
test('fallback resolves only a matching GeckoTerminal Solana pool and base relationship',async()=>{
  const resource={type:'pool',id:'solana_'+pool,attributes:{address:pool},relationships:{base_token:{data:{type:'token',id:'solana_'+mint}}}};
  const resolver=row=>resolveSolanaPool(pool,async url=>url.includes('dexscreener')?new Response(null,{status:429}):Response.json({data:row}));
  assert.deepEqual(await resolver(resource),{address:mint,pool});
  for(const change of [{id:'base_'+pool},{attributes:{address:mint}},{relationships:{quote_token:resource.relationships.base_token}},{relationships:{base_token:{data:{type:'token',id:'eth_'+mint}}}}]){
    await assert.rejects(resolver({...resource,...change}),e=>e.status===503);
  }
});
test('out-of-order and repeated telemetry preserves one attempt, its first outcome, and the selected window',async()=>{
  const db=sqliteAdapter(),s=new EvidenceStore(db),now=Date.now(),day=86400000;
  db.database.exec(readFileSync(new URL('../drizzle/0003_scan_attempts.sql',import.meta.url),'utf8'));
  const start={kind:'scanAttempt',tool:'token',entry:'link',id:crypto.randomUUID(),outcome:'start',elapsed:null};
  const finish={...start,outcome:'complete',elapsed:2345};
  const old={...start,id:crypto.randomUUID()};await saveScanAttempt(s,old,now-31*day);
  await saveScanAttempt(s,finish,now-100);await saveScanAttempt(s,start,now-90);await saveScanAttempt(s,start,now-80);
  await saveScanAttempt(s,{...finish,outcome:'service'},now-70);
  await saveScanAttempt(s,{...finish,tool:'wallet'},now-65);
  const failure={...start,tool:'ranked',entry:'recovery',id:crypto.randomUUID()};
  await saveScanAttempt(s,failure,now-60);await saveScanAttempt(s,{...failure,outcome:'empty',elapsed:1000},now-40);
  await saveScanAttempt(s,{...start,id:crypto.randomUUID()},now-30);
  await saveScanAttempt(s,{...finish,id:crypto.randomUUID()},now-25);
  await saveScanAttempt(s,{...start,id:crypto.randomUUID()},now-2*day);
  const report=await scanAttemptReport(s,now-day,now);
  assert.deepEqual({...report.tools.find(r=>r.tool==='token')},{tool:'token',starts:2,finished:1,completed:1,averageMs:2345});
  assert.equal(report.entries.find(r=>r.entry==='link').starts,2);
  assert.deepEqual({...report.issues[0]},{tool:'ranked',outcome:'empty',n:1});
  assert.equal(JSON.stringify(report).includes(start.id),false);
  assert.equal(await s.first('SELECT id FROM scan_attempts WHERE id=?',old.id),null);
  for(const patch of [{entry:'fallback'},{outcome:'private query'},{elapsed:123},{input:mint},{id:mint}])assert.equal(validScanAttempt({...start,...patch}),false);
  assert.equal(scanProblem({status:409,choices:[{}]}),'choice');assert.equal(scanProblem({status:409}),'busy');assert.equal(scanProblem({status:400},'resolve'),'input');assert.equal(scanProblem({status:504}),'timeout');
  assert.equal(rankedOutcome([{tokens:[{}]}]),'complete');assert.equal(rankedOutcome([{windows:{h1:{rows:[]}},partial:false,error:'No matches'}]),'empty');assert.equal(rankedOutcome([{partial:true,error:'Upstream offline'}]),'service');
  db.database.close();
});
test('scan tracking sends only anonymous attempt fields, settles once and respects privacy signals',t=>{
  const set=(key,value)=>{const descriptor=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{configurable:true,value});t.after(()=>descriptor?Object.defineProperty(globalThis,key,descriptor):delete globalThis[key]);};
  const nav={globalPrivacyControl:false,doNotTrack:'0'},sent=[];
  set('window',{});set('navigator',nav);set('fetch',async(url,options)=>{assert.equal(url,'/api/analytics');assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');sent.push(JSON.parse(options.body));});
  const finish=beginScanAttempt('wallet','lookup');finish('choice');finish('complete');
  assert.equal(sent.length,2);assert.equal(sent[0].id,sent[1].id);assert.ok(sent.every(validScanAttempt));assert.equal(sent[1].outcome,'choice');
  nav.globalPrivacyControl=true;beginScanAttempt('token','link')('complete');assert.equal(sent.length,2);
  nav.globalPrivacyControl=false;const later=beginScanAttempt('wallet','fallback');nav.doNotTrack='1';later('complete');assert.equal(sent.length,3);
});
