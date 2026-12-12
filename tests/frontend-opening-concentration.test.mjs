import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const require=createRequire(import.meta.url),ts=require('typescript');
const source=(await readFile(new URL('../components/scanner-desk.tsx',import.meta.url),'utf8'))
  .replace("from '@/lib/proof/list-order.mjs'",'from '+JSON.stringify(new URL('../lib/proof/list-order.mjs',import.meta.url).href))
  .replace("import s from './scanner-desk.module.css';",'const s=new Proxy({}, {get:(_,key)=>String(key)});')
  .replace("import { walletId } from '@/lib/proof/scanner-intel';",'const walletId=value=>typeof value==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);')
  .replace("from '@/lib/proof/cited-claim.mjs'",'from '+JSON.stringify(new URL('../lib/proof/cited-claim.mjs',import.meta.url).href))
  .replace("from '@/lib/proof/lookup-links.mjs'", 'from '+JSON.stringify(new URL('../lib/proof/lookup-links.mjs',import.meta.url).href))
  .replace("import KolActivity from './kol-activity';",'const KolActivity=()=>null;')
  .replace("import { TableSizeScope } from './table-size';",'const TableSizeScope=({children})=>children;')
  .replace("from './token-results-model'",'from '+JSON.stringify(new URL('../components/token-results-model.ts',import.meta.url).href));
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/from (['"])(react(?:\/jsx-runtime)?|lucide-react)\1/g,(_,quote,name)=>`from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
const {OpeningConcentration,TokenDeployer,DeskPanel}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const NOW=1_800_000_000,mint='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',wallet='So11111111111111111111111111111111111111112';
const opening={mint,createdAt:NOW-100000,buyersFirst10s:4,supplyShareAt10s:0.32,sourceUrl:'https://pumpdata.fun/check/'+mint,checkedAt:NOW,sourceAsOf:NOW-50000};
const coverage={status:'available',detail:'Historical first-ten-second holdings.',sourceUrl:opening.sourceUrl,checkedAt:NOW,sourceAsOf:opening.sourceAsOf,reportAt:NOW-40000};
const render=patch=>renderToStaticMarkup(createElement(OpeningConcentration,{mint,opening,coverage,now:NOW,...patch}));

test('exact opening holdings display dated historical concentration and explicitly leave bundle membership unproven',()=>{
  const html=render();
  assert.match(html,/32% early/);assert.match(html,/4 early buyers/);
  assert.match(html,/Historical first 10 seconds/);
  assert.match(html,/bundle membership is unproven/);
  for(const label of ['Retrieved','Source indexed through','Source report','Token launched'])assert.ok(html.includes(label));
  assert.doesNotMatch(html,/Bundled|Confirmed bundle|Current holders/);
});
test('pending or incomplete opening coverage never substitutes zero or stale percentage figures',()=>{
  for(const status of ['settling','awaiting-index','unavailable','not-found','key-required','payment-required','rate-limited','invalid-response']){
    const html=render({opening:null,coverage:{...coverage,status,detail:'Source is awaiting complete opening evidence.'}});
    assert.match(html,/Source is awaiting complete opening evidence/);
    assert.doesNotMatch(html,/32%|0%|4 early buyers/);
    assert.match(html,/does not establish transaction bundle membership/);
  }
  assert.match(render({opening:null,coverage:undefined,loading:true}),/Checking source/);
});
test('expired or mismatched opening snapshots cannot remain visible as verified figures',()=>{
  const expired=render({now:NOW+181});
  assert.match(expired,/Refresh opening check/);assert.doesNotMatch(expired,/32%|4 early buyers/);
  for(const patch of [{mint:wallet},{checkedAt:NOW-1},{sourceAsOf:NOW-50001},{buyersFirst10s:0},{supplyShareAt10s:2}]){
    const html=render({opening:{...opening,...patch}});
    assert.match(html,/Opening record excluded/);
    assert.doesNotMatch(html,/32%|4 early buyers|Opening holdings verified/);
  }
});
test('an already-known deployer still exposes the exact opening check and ignores a different token’s known record',()=>{
  const known={mint,wallet,prior:3,graduated:1,day:1,at:new Date(NOW*1000).toISOString()};
  const html=renderToStaticMarkup(createElement(TokenDeployer,{mint,known}));
  assert.match(html,/Deployer So111/);
  assert.match(html,/Check opening concentration &amp; deployer/);
  assert.match(html,/Opening concentration/);
  assert.ok(html.includes('https://pumpdata.fun/check/'+mint));
  const wrong=renderToStaticMarkup(createElement(TokenDeployer,{mint,known:{...known,mint:wallet}}));
  assert.doesNotMatch(wrong,/Deployer So111/);
});

test('deployer and wallet desks expose distinct sourced evidence and review-first deep scans',()=>{
  const row={mint,wallet,prior:3,graduated:1,day:1,at:new Date(NOW*1000).toISOString()};
  const desk={retry:()=>{},data:{deployers:[row],kols:[{wallet,name:'Sample trader',rank:1,label:'Winner',coins:4,flow:2,hold:90,flips:.25,source:'https://kolscan.io/account/'+wallet}]}};
  const roles=Object.fromEntries(['deployers','kols'].map(view=>[view,renderToStaticMarkup(createElement(DeskPanel,{view,desk}))]));
  assert.match(roles.deployers,/prior launches/);
  assert.match(roles.deployers,/Trace deployer/);
  assert.match(roles.deployers,/Investigate launch/);
  assert.ok(roles.deployers.includes('case=token&amp;address='+mint+'&amp;review=1'));
  assert.ok(roles.deployers.includes('case=wallet&amp;address='+wallet+'&amp;review=1'));
  assert.doesNotMatch(roles.deployers,/SOL net flow|flip share/);
  assert.match(roles.kols,/SOL net flow/);
  assert.match(roles.kols,/25%<\/b> flip share/);
  assert.match(roles.kols,/Trace trades &amp; transfers/);
  assert.ok(roles.kols.includes('case=wallet&amp;address='+wallet+'&amp;review=1'));
  assert.doesNotMatch(roles.kols,/prior launches/);
});
