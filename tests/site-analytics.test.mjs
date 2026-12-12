import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqliteAdapter} from '../services/sqlite.mjs';
import {EvidenceStore} from '../lib/proof/store.mjs';
import {referral} from '../lib/proof/activity-labels.mjs';
import {acceptActivity,activityReport,validActivity} from '../lib/proof/site-analytics.mjs';
import {searchPerformance} from '../lib/proof/search-console.mjs';
import {activityHtml} from '../app/admin/activity-html.mjs';
import {workspaceGate} from '../lib/proof/workspace-gate.mjs';

import { recordScreen,recordAction } from '../lib/proof/browser-activity.mjs';
test('browser reports logical screens and successful actions without wallet cookies, double counts or lookup URLs',async t=>{
  const mockStore=()=>{const data=new Map();return {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};};
  const install=(name,value)=>{const old=Object.getOwnPropertyDescriptor(globalThis,name);Object.defineProperty(globalThis,name,{configurable:true,value});t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);};
  const sent=[],nav={doNotTrack:'0',globalPrivacyControl:false};
  install('window',{});install('navigator',nav);install('localStorage',mockStore());install('sessionStorage',mockStore());
  install('document',{referrer:'https://www.google.com/search?q=private'});install('location',{origin:'https://pot.test'});
  install('fetch',async(url,init)=>{assert.equal(url,'/api/analytics');assert.equal(init.credentials,'omit');assert.equal(init.referrerPolicy,'no-referrer');sent.push(JSON.parse(init.body));});
  recordScreen('home');recordScreen('home');recordScreen('terminal');recordAction('terminal','tokenScan');recordScreen('admin');
  assert.equal(sent.length,3);assert.equal(sent[0].source,'google');assert.equal(sent[1].previous,'home');assert.equal(sent[2].kind,'tokenScan');
  assert.equal(new Set(sent.map(e=>e.visit)).size,1);assert.ok(sent.every(validActivity));assert.ok(!JSON.stringify(sent).includes('private'));
  nav.globalPrivacyControl=true;recordScreen('chart');assert.equal(sent.length,3);nav.globalPrivacyControl=false;
  nav.doNotTrack='1';recordScreen('credits');assert.equal(sent.length,3);
});
const now=Date.UTC(2026,10,30,19),day=86400000;
function setup(){
  const db=sqliteAdapter();
  db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL)');
  db.database.exec(readFileSync(new URL('../drizzle/0002_site_activity.sql',import.meta.url),'utf8'));
  db.database.exec(readFileSync(new URL('../drizzle/0003_scan_attempts.sql',import.meta.url),'utf8'));
  return new EvidenceStore(db);
}
const page=(overrides={})=>({id:crypto.randomUUID(),browser:crypto.randomUUID(),visit:crypto.randomUUID(),page:'home',kind:'page',previous:null,source:'direct',...overrides});
test('events accept only coarse known fields, correct actions, and random identifiers',()=>{
  const e=page();
  assert.ok(validActivity(e));
  for(const change of [{page:['home']},{id:'wallet-key'},{previous:'0xabc'},{wallet:'private'},{url:'/some-query'},{page:'admin'},{kind:'walletScan'},{kind:'walletScan',source:null},{source:'example.org'}])
    assert.equal(validActivity({...e,...change}),false);
  assert.equal(workspaceGate('/api/analytics','POST',new URLSearchParams()),null);
  assert.notEqual(workspaceGate('/api/analytics','GET',new URLSearchParams()),null);
  assert.equal(referral('https://www.google.com/search?q=do-not-store','https://pot.test'),'google');
  assert.equal(referral('https://google.com.evil.example/','https://pot.test'),'other');
  assert.equal(referral('https://pot.test/?wallet=private','https://pot.test'),'internal');
});
test('views, sessions, organic landings, tool completions and retention agree on real SQLite',async()=>{
  const s=setup(),first=page({source:'google'}),revisit=page({browser:first.browser,page:'method'});
  const next={...first,id:crypto.randomUUID(),page:'terminal',previous:'home',source:null};
  await acceptActivity(s,page(),now-31*day);await acceptActivity(s,page(),now-8*day);
  await acceptActivity(s,first,now-100);await acceptActivity(s,first,now-90);
  await acceptActivity(s,next,now-80);await acceptActivity(s,{...next,id:crypto.randomUUID(),kind:'walletScan',previous:null},now-70);
  await acceptActivity(s,revisit,now-60);await acceptActivity(s,page({page:'overview'}),now-50);
  const a=await activityReport(s,new URLSearchParams('days=7'),now);
  assert.deepEqual({...a.totals},{views:4,visits:3,browsers:2});
  assert.deepEqual({...a.edges[0]},{previous:'home',page:'terminal',n:1});
  assert.deepEqual({...a.organic[0]},{source:'google',page:'home',n:1});
  assert.deepEqual({...a.features[0]},{kind:'walletScan',n:1,reach:1});
  assert.equal(a.trend[0].views,4);assert.equal(a.lastScreens.length,0);
  const later=await activityReport(s,new URLSearchParams('days=7'),now+31*60000);
  assert.ok(later.lastScreens.some(r=>r.page==='terminal'&&r.n===1));
  assert.equal(a.visitors.length,2);assert.equal(a.visitors[1].page,'method');assert.equal(a.visitors[1].visits,2);
  assert.equal(JSON.stringify(a).includes(first.browser),false);assert.equal(JSON.stringify(a).includes(first.visit),false);
  assert.equal((await activityReport(s,new URLSearchParams('days=30'),now)).totals.views,5);
  assert.equal((await s.first('SELECT count(*) n FROM site_activity')).n,6);
  s.db.database.close();
});
test('historical verified keys, live sessions, revoked sign-ins and wallet paging stay separate from visits',async()=>{
  const s=setup();for(let i=0;i<27;i++)await s.putState('account:wallet:W'+i,{id:'private-account'});
  await s.putState('session:never-expose-token',{address:'W1',verifiedAt:now-100,expires:now+1000});
  await s.putState('session:expired',{address:'W2',verifiedAt:now-500,expires:now-200});
  await s.putState('wallet-signin:W3',now-400);
  const a=await activityReport(s,new URLSearchParams('days=1'),now);
  const b=await activityReport(s,new URLSearchParams('walletPage=800'),now);
  const rows=[...a.wallets,...b.wallets];
  assert.equal(a.walletCount,27);assert.equal(a.wallets.length,25);assert.equal(b.walletPage,2);assert.equal(b.wallets.length,2);
  assert.equal(new Set(rows.map(r=>r.address)).size,27);
  assert.equal(rows.find(r=>r.address==='W1').signedIn,1);
  assert.equal(rows.find(r=>r.address==='W2').signedIn,0);
  assert.equal(rows.find(r=>r.address==='W3').lastVerified,now-400);
  assert.equal(rows.find(r=>r.address==='W0').lastVerified,null);
  const html=activityHtml(a,{status:'unconfigured'});assert.match(html,/Verified wallets/);assert.match(html,/awaiting connection/);
  assert.doesNotMatch(JSON.stringify([a,b]),/never-expose-token|private-account/);s.db.database.close();
});
test('Google metrics use the read-only grant, closed Pacific dates, independent totals and top rows',async()=>{
  assert.equal((await searchPerformance('',7)).status,'unconfigured');
  assert.equal((await searchPerformance('{}',7)).status,'unavailable');
  const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const pem=Buffer.from(await crypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64');
  const secret=JSON.stringify({client_email:'test@example.test',private_key:pem});
  const send=async(url,init)=>{
    if(url==='https://oauth2.googleapis.com/token'){
      const [head,payload,sig]=init.body.get('assertion').split('.');
      const claims=JSON.parse(Buffer.from(payload,'base64url'));
      assert.ok(claims.scope.endsWith('/webmasters.readonly'));
      assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',keys.publicKey,Buffer.from(sig,'base64url'),new TextEncoder().encode(head+'.'+payload)));
      return Response.json({access_token:'local-test'});
    }
    assert.ok(url.includes('sc-domain%3Aproofoftouch.com'));
    const q=JSON.parse(init.body);assert.equal(q.startDate,'2026-11-23');assert.equal(q.endDate,'2026-11-29');
    return Response.json({rows:[{keys:q.dimensions,clicks:q.dimensions.length?2:7,impressions:100,ctr:0.07,position:3.5}]});
  };
  const report=await searchPerformance(secret,7,now,send);
  assert.equal(report.status,'connected');assert.equal(report.total.clicks,7);assert.equal(report.queries[0].label,'query');
  assert.equal(report.landing[0].label,'page');
});
