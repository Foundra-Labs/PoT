import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { encode58 } from '../lib/proof/core.mjs';

const require=createRequire(import.meta.url),ts=require('typescript');
const file=new URL('../components/ranked-scan-results.tsx',import.meta.url);
const style=await readFile(new URL('../components/chain-scan.module.css',import.meta.url),'utf8');
const url=relative=>JSON.stringify(new URL(relative,import.meta.url).href);
const source=(await readFile(file,'utf8'))
  .replace("from '@/lib/proof/live-networks.mjs'",'from '+url('../lib/proof/live-networks.mjs'))
  .replace("from '@/lib/proof/ranked-anomaly.mjs'",'from '+url('../lib/proof/ranked-anomaly.mjs'))
  .replace("from '@/lib/proof/list-order.mjs'",'from '+JSON.stringify(new URL('../lib/proof/list-order.mjs',import.meta.url).href))
  .replace("from '@/lib/proof/token-overview.mjs'",'from '+url('../lib/proof/token-overview.mjs'))
  .replace("from '@/lib/proof/ranked-scan.mjs'",'from '+url('../lib/proof/ranked-scan.mjs'))
  .replace("from '@/lib/proof/buyer-coverage.mjs'",'from '+url('../lib/proof/buyer-coverage.mjs'))
  .replace("import BuyerCoverageNote from './buyer-coverage-note';","const BuyerCoverageNote=({coverage,unavailable,status})=>coverage?<p>{coverage.statement}</p>:unavailable||status==='failed'?<p role=\"alert\">{unavailable||'Unique-buyer coverage is unavailable because the sample did not load.'}</p>:<p>Unique-buyer coverage is unavailable for this result.</p>;")
  .replace("from '@/lib/proof/ranked-scan-risk.mjs'",'from '+url('../lib/proof/ranked-scan-risk.mjs'))
  .replace("from '@/lib/proof/lookup-links.mjs'",'from '+url('../lib/proof/lookup-links.mjs'))
  .replace("import { setupNetworks, type SetupNetwork } from '@/lib/proof/newly-bonded';","const setupNetworks={solana:'Solana',bsc:'BNB Chain'}; type SetupNetwork=keyof typeof setupNetworks;")
  .replace("import PoolChartButton from './pool-chart';","const PoolChartButton=({target,children})=><a href={'/chart/'+target.network+'/'+target.pool+'?mint='+target.mint}>{children}</a>;")
  .replace("import TokenIcon from './token-icon';","const TokenIcon=()=>null;")
  .replace("import { TokenDeployer } from './scanner-desk';","const TokenDeployer=({mint,scanId})=><div data-lookup-mint={mint} data-scan-id={scanId}>Check opening concentration &amp; deployer</div>;")
  .replace("import { TokenResultsTable, TokenFlow, TokenIdentity, TokenProjectLinks } from './token-results';", "const TokenResultsTable=({children})=><table><tbody>{children}</tbody></table>; const TokenFlow=({buys,sells})=><span>{buys??'—'} / {sells??'—'}</span>; const TokenIdentity=({label})=>label; const TokenProjectLinks=()=>null;")
  .replace("import table from './token-results.module.css';","const table=new Proxy({}, {get:(_,key)=>String(key)});")
  .replace("import s from './chain-scan.module.css';","const s=new Proxy({}, {get:(_,key)=>String(key)});");
async function load(showSelected=false){
  const input=showSelected?source.replace('useState<Row|null>(null)','useState<Row|null>(results[0].windows?.h24.rows[0]||null)'):source;
  const compiled=ts.transpileModule(input,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?|lucide-react)\1/g,(_,quote,name)=>`from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
  return (await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'))).default;
}
const mint='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',pool='So11111111111111111111111111111111111111112';
const row={network:'solana',mint,pool,symbol:'EXACT',name:'Exact token',dex:'PumpSwap',createdAt:1_799_900_000,checkedAt:1_800_000_000,score:84,
  factors:{price:38,volume:28,liquidity:12,activity:6},priceUsd:0.001,marketCap:150_000,fdv:200_000,liquidity:42_000,
  change:{m5:18,h1:28,h24:38},volume:{m5:24_000,h1:27_000,h24:38_000},txns:{m5:{buys:18,sells:12},h24:{buys:38,sells:32}},sourceUrl:'https://www.geckoterminal.com/solana/pools/'+pool};
const props={reportId:'3c80690c-6c00-4dc2-941b-71e5e3c46818',copyAddress:async()=>{},results:[{chain:'solana',checkedAt:1_800_000_000,reused:true,windows:{m5:{count:1,rows:[row]},h1:{count:1,rows:[]},h24:{count:1,rows:[row]}}}]};
test('phone cards expose the saved metrics and exact chart/evidence actions before any tap; desktop remains a table',async()=>{
  const Report=await load(),html=renderToStaticMarkup(createElement(Report,props));
  const card=html.match(/<li class="phoneResult">.*?<\/li>/)?.[0]?.replace(/\.00(?=K)/g,'');
  assert.ok(card);
  for(const label of ['EXACT','Score / 100','24h change','+38%','24h volume','$38K','Liquidity','$42K','Market cap','$150K','FDV','$200K','Buys / sells','38 / 32','Evidence for EXACT','Hide EXACT','Risk unverified'])assert.ok(card.includes(label),label);
  assert.ok(card.includes('/chart/solana/'+pool+'?mint='+mint));
  const overview='/?view=overview&amp;network=solana&amp;mint='+mint+'&amp;pool='+pool+'&amp;scan='+props.reportId+'&amp;window=h24';
  assert.ok(card.includes('href="'+overview+'"'));
  assert.match(card,/Full breakdown/);
  assert.equal(html.split('href="'+overview+'"').length-1,2,'phone and desktop each open the same exact token and saved report');
  assert.match(html,/<div class="desktopRank"><table>/);
  assert.match(html,/Same snapshot, no new charge/);
  assert.match(html,/type="checkbox" checked=""\/>Hide Avoid setups/);
  assert.match(style,/@media\(max-width:760px\)\{\s*\.desktopRank\{display:none\}\s*\.phoneRankList\{display:grid/);
  assert.doesNotMatch(html,/data-lookup-mint/,'no evidence component until a row is selected');
});
test('the selected exact Solana mint keeps a no-credit evidence lookup separate from the saved quote',async()=>{
  const Report=await load(true),html=renderToStaticMarkup(createElement(Report,props));
  assert.match(html,/Saved market snapshot/);
  assert.match(html,/Live Solana launch evidence/);
  assert.match(html,/does not spend another scan credit or change your saved ranking/);
  assert.ok(html.includes('data-scan-id="'+props.reportId+'"'));
  assert.ok(html.includes('data-lookup-mint="'+mint+'"'));
  assert.ok(html.includes('case=token&amp;address='+mint+'&amp;review=1'));
  assert.ok(html.includes('Copy contract'));
  assert.match(html,/Check setup risk/);
  assert.match(html,/Source checks do not spend a scan credit/);
});


test('Ranked defaults to 24h, highest score, Hide Avoid, and ten displayed rows',async()=>{
  const reportRows=Array.from({length:12},(_,i)=>({...row,
    mint:encode58(new Uint8Array(32).fill(i+1)),pool:encode58(new Uint8Array(32).fill(i+50)),
    symbol:'SETUP-'+String(i+1).padStart(2,'0'),score:95-i}));
  const first={...props.results[0],windows:{...props.results[0].windows,h24:{count:12,rows:reportRows}}};
  const Report=await load(),html=renderToStaticMarkup(createElement(Report,{...props,results:[first]}));
  assert.match(html,/aria-expanded="false" aria-controls="ranked-filters"/);
  assert.match(html,/<div class="scan-options" id="ranked-filters" hidden="">/);
  assert.match(html,/<h2>Top 10 setups · 24h<\/h2>/);
  assert.match(html,/<button[^>]*aria-pressed="true"[^>]*>24h<\/button>/);
  assert.match(html,/<option value="score" selected="">Highest score<\/option>/);
  assert.match(html,/<option value="10" selected="">Top 10<\/option><option value="20">Top 20<\/option>/);
  assert.match(html,/checked=""\/>Hide Avoid setups/);
  assert.ok(html.indexOf('SETUP-01')<html.indexOf('SETUP-10'));
  assert.doesNotMatch(html,/SETUP-11|SETUP-12/);
});

test('the fullest window opens first and a charged report names every window count',async()=>{
  const five=Array.from({length:6},(_,i)=>({...row,
    mint:encode58(new Uint8Array(32).fill(i+1)),pool:encode58(new Uint8Array(32).fill(i+40)),symbol:'FIVE-'+i}));
  const hour={...row,mint:encode58(new Uint8Array(32).fill(30)),pool:encode58(new Uint8Array(32).fill(70)),symbol:'HOUR'};
  const result={chain:'solana',checkedAt:1_800_000_000,poolsScanned:12,windows:{m5:{count:6,rows:five},h1:{count:1,rows:[hour]},h24:{count:0,rows:[]}}};
  const Report=await load(),html=renderToStaticMarkup(createElement(Report,{...props,results:[result]}));
  assert.match(html,/<h2>Top 10 setups · 5m<\/h2>/);
  assert.match(html,/<button[^>]*aria-pressed="true"[^>]*>5m<\/button>/);
  assert.match(html,/1 credit used: 5m 6, 1h 1, 24h 0/);
  assert.doesNotMatch(html,/<button[^>]*aria-pressed="true"[^>]*>24h<\/button>/);
});
