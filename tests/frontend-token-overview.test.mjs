import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const require=createRequire(import.meta.url),ts=require('typescript');
const file=new URL('../components/token-overview.tsx',import.meta.url);
const url=relative=>JSON.stringify(new URL(relative,import.meta.url).href);
const mintPostResults=(await readFile(new URL('../components/mint-post-results.tsx',import.meta.url),'utf8')).replace('export default function','function');
const source=(await readFile(file,'utf8'))
  .replace("import MintPostResults from './mint-post-results';",()=>mintPostResults)
  .replace("from '../lib/proof/browser-activity.mjs'",'from '+url('../lib/proof/browser-activity.mjs'))
  .replace("from '@/lib/proof/live-networks.mjs'",'from '+url('../lib/proof/live-networks.mjs'))
  .replace("from '@/lib/proof/token-overview.mjs'",'from '+url('../lib/proof/token-overview.mjs'))
  .replace("from '@/lib/proof/buyer-coverage.mjs'",'from '+url('../lib/proof/buyer-coverage.mjs'))
  .replace("import BuyerCoverageNote from './buyer-coverage-note';","const BuyerCoverageNote=({coverage,status})=>coverage?<p>{coverage.statement}</p>:<p>{status==='failed'?'Unique-buyer coverage is unavailable because the sample did not load.':'Unique-buyer coverage is unavailable for this result.'}</p>;")
  .replace("from '@/lib/proof/lookup-links.mjs'",'from '+url('../lib/proof/lookup-links.mjs'))
  .replace("import { setupNetworks, type SetupNetwork } from '@/lib/proof/newly-bonded';","const setupNetworks={solana:'Solana',bsc:'BNB Chain'}; type SetupNetwork=keyof typeof setupNetworks;")
  .replace("import PoolChartButton from './pool-chart';","const PoolChartButton=({target,children})=><a href={'/chart/'+target.network+'/'+target.pool+'?mint='+target.mint}>{children}</a>;")
  .replace("import TokenIcon from './token-icon';","const TokenIcon=()=>null;")
  .replace("import TokenBundleCheck from './token-bundle-check';","const TokenBundleCheck=()=> <p>Verify a Jito bundle receipt</p>;")
  .replace("from '@/lib/proof/risk-markers.mjs'",'from '+url('../lib/proof/risk-markers.mjs'))
  .replace("from '@/lib/proof/scanner-summary.mjs'",'from '+url('../lib/proof/scanner-summary.mjs'))
  .replace("from '@/lib/proof/refresh-age.mjs'",'from '+url('../lib/proof/refresh-age.mjs'))
  .replace("import { TokenDeployer } from './scanner-desk';","const TokenDeployer=({mint,scanId})=><div data-lookup-mint={mint} data-report-id={scanId}>Check launch</div>;")
  .replace("import s from './token-overview.module.css';","const s=new Proxy({}, {get:(_,key)=>String(key)});");
async function load(status,hold=false){
  let input=source;
  if(status)input=input.replace('useState<Load|null>(null)','useState<Load|null>(()=>({key,status:'+JSON.stringify(status)+',data:'+JSON.stringify(status==='ok'?report:null)+'}))');
  if(hold)input=input.replace('useState<{key:string;data:Holders}|null>(null)','useState<{key:string;data:Holders}|null>(()=>({key,data:'+JSON.stringify(exactHolders)+'}))');
  const compiled=ts.transpileModule(input,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?|lucide-react)\1/g,(_,quote,name)=>`from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
  return (await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'))).default;
}
const mint='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',pool='VzNMmKZrezVpLowHZE36GwCFDvRqC6E8X3WvktzWUAd';
const target={network:'solana',mint,pool},scanId='3c80690c-6c00-4dc2-941b-71e5e3c46818',asOf=1799948472;
const report={target,scanId,fetchedAt:asOf,status:'partial',ratings:{h24:89,h1:54,m5:31},
  market:{...target,name:'Exact token',symbol:'EXACT',priceUsd:.4,liquidity:42_000,marketCap:150_000,fdv:200_000,dex:'Example DEX',createdAt:asOf-86_401,checkedAt:asOf,
    change:{h24:18},volume:{h24:24_000},txns:{h24:{buys:18,sells:12}},sourceUrl:'https://www.geckoterminal.com/solana/pools/'+pool},
  checks:[{id:'risk',title:'Reported condition',detail:'Conditions only, not a verdict.',level:'unknown',source:'Evidence',url:'javascript:alert(1)'}],
  sources:[{id:'quote',label:'Exact pool',status:'ok',checkedAt:asOf,url:'https://example.com/exact',detail:'Observed pool evidence.'}],limitations:['Limited coverage']};
const wallet='9GVvoN2FnYNRvEqTmnfY4dXKc8nuJHFhEyrakGgXYQLf';
const exactHolders={holders:[{wallet,name:'Labelled Trader',amount:'0.0012'}],attempted:4,checked:2,checkedAt:asOf,status:'partial'};
const props={target,preview:{symbol:'TEASE',change:10},copyAddress:async()=>{}};

test('anonymous and unauthorized viewers see only the supplied teaser and a useful next step',async()=>{
  const Preview=await load();
  const preview=renderToStaticMarkup(createElement(Preview,{...props,signedIn:false}));
  assert.ok(preview.includes('TEASE'));
  assert.ok(preview.includes('10%'));
  assert.ok(preview.includes('Sign in to view overview'));
  assert.ok(preview.includes('view%3Doverview'));
  assert.doesNotMatch(preview,/<dt>Pool liquidity|<h2>KOL holders/);
  const Locked=await load('access');
  const locked=renderToStaticMarkup(createElement(Locked,{...props,signedIn:true}));
  assert.match(locked,/Open scanner and saved scans/);
  assert.match(locked,/Scanner access/);
  assert.doesNotMatch(locked,/<dt>Pool liquidity|<h2>KOL holders/);
});
test('full exact overview displays markets and risk, with separate on-demand sampled holdings and exact handoffs',async()=>{
  const Overview=await load('ok',true);
  const html=renderToStaticMarkup(createElement(Overview,{...props,signedIn:true}));
  const shown=html.replace(/\.00(?=K)/g,'');
  for(const metric of ['24h rating','89','Pool liquidity','$42K','24h price change','+18%','24h volume','$24K','Market cap','$150K','FDV','$200K','Pool age at sample','24h buys / sells','18 / 12','Risk, launch and sources','Reported condition','2 of 4 sampled wallets checked','Labelled Trader','0.0012 tokens','partial coverage'])assert.ok(shown.includes(metric),metric);
  assert.match(html,/Evidence still needs review/);
  assert.ok(html.indexOf('Risk snapshot') < html.indexOf('24h rating'));
  assert.match(html,/2 total checks/);
  assert.match(html,/X posts and narrative/);
  assert.match(html,/Search contract on X/);
  assert.match(html,/Search \$EXACT on X/);
  assert.match(html,/Inspect post/);
  assert.match(html,/0 concerns/);
  assert.match(html,/2 review/);
  assert.match(html,/Verify a Jito bundle receipt/);
  assert.ok(html.includes('/chart/solana/'+pool+'?mint='+mint));
  assert.ok(html.includes('case=token&amp;address='+mint+'&amp;review=1'));
  assert.ok(html.includes('case=wallet&amp;address='+wallet+'&amp;review=1'));
  assert.ok(html.includes('data-report-id="'+scanId+'"'));
  assert.doesNotMatch(html,/href="javascript:/);
});

test('a short-window overview labels the same board move and preserves that range across wallet sign-in',async()=>{
  const Preview=await load();
  const html=renderToStaticMarkup(createElement(Preview,{...props,initialWindow:'m5',signedIn:false}));
  assert.match(html,/5m price change/);assert.match(html,/window%3Dm5/);
  assert.doesNotMatch(html,/24h price change|change%3D10/);
});
