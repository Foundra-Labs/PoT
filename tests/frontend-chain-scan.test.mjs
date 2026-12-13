import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Transaction} from '@solana/web3.js';
import {encode58} from '../lib/proof/core.mjs';
import {SCAN_PAYMENT_TRACE_KEY,scanPaymentAttemptKey} from '../lib/proof/scan-wallet-payment.mjs';
import {WALLET_SESSION_REVISION_KEY} from '../lib/proof/wallet-session-client.mjs';

const require=createRequire(import.meta.url),ts=require('typescript');
const source=(await readFile(new URL('../components/chain-scan.tsx',import.meta.url),'utf8'))
  .replace("import { beginScanAttempt } from '@/lib/proof/browser-activity.mjs';","const beginScanAttempt=(tool,entry)=>{globalThis.__scanEvents?.push({tool,entry,outcome:'start'});return outcome=>globalThis.__scanEvents?.push({tool,entry,outcome});};")
  .replace("import { reviewSolanaPay, reviewWalletTransaction } from '@/components/wallet-review';", "const reviewWalletTransaction=options=>window.review(options); const reviewSolanaPay=(...args)=>window.reviewPay(...args);")
  .replace("import { WalletPicker } from './wallet-picker';", "const WalletPicker=()=>null;")
  .replace("import { walletBrowserLinks } from '@/lib/proof/phantom-browse.mjs';", "const walletBrowserLinks=()=>[];")
  .replace("import { STAGING_ORIGIN } from '@/lib/proof/site-origins.mjs';", "const STAGING_ORIGIN='https://staging.example';")
  .replace("import { isMobileBrowser, prepareWalletChoices } from '@/lib/proof/wallet-connect.mjs';", "const isMobileBrowser=()=>false; const prepareWalletChoices=async()=>({action:'empty',wallets:[]});")
  .replace("import styles from './newly-bonded.module.css';",'const styles=new Proxy({}, {get:(_,key)=>String(key)});')
  .replace("import s from './chain-scan.module.css';",'const s=new Proxy({}, {get:(_,key)=>String(key)});')
  .replace("import {setupNetworks,type SetupNetwork} from '@/lib/proof/newly-bonded';", "const setupNetworks={solana:'Solana',robinhood:'Robinhood Chain',bsc:'BNB Smart Chain'}; type SetupNetwork=keyof typeof setupNetworks;")
  .replace("import RankedScanResults, {type RankedResult} from './ranked-scan-results';", "const RankedScanResults=()=>null;")
  .replace("import PoolChartButton from './pool-chart';", "const PoolChartButton=({children})=>children;");
const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g,(_,quote,name)=>`from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
  .replace("'@/lib/proof/scan-attempt.mjs'",JSON.stringify(new URL('../lib/proof/scan-attempt.mjs',import.meta.url).href))
  .replace("'@/lib/proof/live-networks.mjs'",JSON.stringify(new URL('../lib/proof/live-networks.mjs',import.meta.url).href))
  .replace("'@/lib/proof/scan-payment.mjs'",JSON.stringify(new URL('../lib/proof/scan-payment.mjs',import.meta.url).href))
  .replace("'@/lib/proof/scan-wallet-payment.mjs'",JSON.stringify(new URL('../lib/proof/scan-wallet-payment.mjs',import.meta.url).href))
  .replace("'@/lib/proof/wallet-session-client.mjs'",JSON.stringify(new URL('../lib/proof/wallet-session-client.mjs',import.meta.url).href))
  .replace("'@/lib/proof/ranked-scan.mjs'",JSON.stringify(new URL('../lib/proof/ranked-scan.mjs',import.meta.url).href))
  .replace("'@/lib/proof/lookup-links.mjs'",JSON.stringify(new URL('../lib/proof/lookup-links.mjs',import.meta.url).href))
  .replace("'@/lib/proof/core.mjs'",JSON.stringify(new URL('../lib/proof/core.mjs',import.meta.url).href))
  .replace("'@/lib/proof/chain-plan.mjs'",JSON.stringify(new URL('../lib/proof/chain-plan.mjs',import.meta.url).href))
  .replace("'@/lib/proof/wallet-connect.mjs'",JSON.stringify(new URL('../lib/proof/wallet-connect.mjs',import.meta.url).href));
const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(compile(source)).toString('base64');
const {ScanCheckout,readPendingScan,lamportsText,scanPaymentLink,paymentStatusMessage}=await import(moduleUrl(source));
const wallet=encode58(new Uint8Array(32).fill(3)),treasury=encode58(new Uint8Array(32).fill(4)),reference=encode58(new Uint8Array(32).fill(5));
const order={wallet,treasury,reference,plan:'single',lamports:15_000_000};
const access={wallet,tier:{name:'Community',width:1},free:true,remaining:0,paid:0,expires:0,orders:[],payment:null};
const props={access:null,guest:false,loading:false,busy:'',plan:'single',onCheckout(){},onCheck(){},onCopy(){},signature:'',onSignature(){},paymentMessage:''};
const phantomChoice={id:'phantom',name:'Phantom',provider:{}};
const render=patch=>renderToStaticMarkup(createElement(ScanCheckout,{...props,...patch}));
const pending={version:1,wallet,id:'9d744e9e-4dde-4e90-b422-c7cf90892814',chains:['solana'],maxCredits:1};

// The billing screen must never offer a made-up price when production checkout is unavailable.
test('unconfigured and signed-out checkout shows availability without a preview price or payment action',()=>{
  const unavailable=render({access});
  assert.match(unavailable,/New credit purchases are unavailable/);
  assert.doesNotMatch(unavailable,/[1-9][0-9.]* SOL|solana:|preview price|Open wallet to approve/);
  assert.match(unavailable,/<button type="button" class="outline-button" disabled="">Buy 3 credits/);
  assert.match(render({guest:true}),/Sign in to check payment availability/);
  assert.match(render({loading:true}),/Checking payment availability/);
});
test('configured checkout displays the server pack quote and disables duplicate starts while busy',()=>{
  const configured={...access,payment:{price:5_000_000,creditPackPrice:16_000_000,monthlyPrice:150_000_000}};
  assert.match(render({access:configured}),/0\.016 SOL/);
  assert.match(render({access:configured,plan:'monthly'}),/0\.15 SOL/);
  assert.match(render({access:configured,busy:'checkout'}),/<button type="button" class="outline-button" disabled="">Saving checkout/);
});
test('a saved invoice remains recoverable when new checkout is disabled',()=>{
  const html=render({access:{...access,orders:[order]},choices:[phantomChoice],selected:'phantom'});
  assert.match(html,/0\.015 SOL/);
  assert.match(html,/Checkout with Phantom/);
  assert.doesNotMatch(html,/<select id="scan-payment-wallet"/);
  assert.match(html,/<details class="recovery"><summary>Payment recovery/);
  assert.ok(html.indexOf('Review your payment') < html.indexOf('Checkout with Phantom'));
  assert.ok(html.indexOf(treasury) < html.indexOf('Checkout with Phantom'));
  assert.doesNotMatch(html,/href="solana:/);
  assert.match(html,/Check payment status/);
  assert.match(html,/Recover with transaction signature/);
  assert.match(html,/aria-describedby="chain-payment-signature-help"/);
  assert.ok(html.includes(wallet)&&html.includes(treasury)&&html.includes(reference));
  assert.doesNotMatch(html,/New credit purchases are unavailable/);
});
test('payment links preserve exact lamports, account, reference and memo and reject malformed invoices',()=>{
  const link=scanPaymentLink(order,wallet),parsed=new URL(link);
  assert.equal(parsed.protocol,'solana:');assert.equal(parsed.pathname,treasury);
  assert.equal(parsed.searchParams.get('amount'),'0.015');
  assert.equal(parsed.searchParams.get('reference'),reference);
  assert.equal(parsed.searchParams.get('memo'),'POT-ORDER:'+reference);
  for(const patch of [{wallet:treasury},{treasury:'https://example.test'},{reference:'1'.repeat(64)},{plan:'unknown'},{lamports:-1},{lamports:NaN},{lamports:0.5}])
    assert.equal(scanPaymentLink({...order,...patch},wallet),null,JSON.stringify(patch));
  assert.equal(lamportsText(1),'0.000000001');
  assert.equal(lamportsText(Number.MAX_SAFE_INTEGER),'9007199.254740991');
  assert.equal(lamportsText(1_000_000_000),'1');
});
test('only an explicit settled receipt is announced as payment confirmation',()=>{
  assert.match(paymentStatusMessage({settled:true,orders:[]}),/^Payment confirmed/);
  assert.match(paymentStatusMessage({settled:true,orders:[order]}),/another checkout is still pending/);
  assert.doesNotMatch(paymentStatusMessage({settled:false,orders:[]}),/Payment confirmed/);
  assert.match(paymentStatusMessage({pending:true,orders:[order]}),/not finalized/);
  assert.equal(paymentStatusMessage({paymentCheck:{status:'unavailable',message:'Receipt verification unavailable.'}}),'Receipt verification unavailable.');
});
test('reload recovery retains the original scan identifier, chains and maximum spend for the exact wallet',()=>{
  const values=new Map([['pot-chain-scan-pending-v1:'+wallet,JSON.stringify(pending)]]),storage={getItem:key=>values.get(key)||null};
  assert.deepEqual(readPendingScan(storage,wallet),pending);
  assert.equal(readPendingScan(storage,treasury),null);
  for(const patch of [{wallet:treasury},{version:2},{id:'bad'},{chains:[]},{chains:['solana','solana']},{chains:['solana','bsc']},{chains:['solana','unlisted']},{maxCredits:'1'},{maxCredits:4},{maxCredits:-1}]){
    values.set('pot-chain-scan-pending-v1:'+wallet,JSON.stringify({...pending,...patch}));
    assert.equal(readPendingScan(storage,wallet),null,JSON.stringify(patch));
  }
  assert.equal(readPendingScan({getItem(){throw Error('blocked');}},wallet),null);
});

// Exercise the real component request handlers with React's hook state simulated.
// These fixtures stay in tests; production never receives synthetic scan or payment rows.
const hooksUrl='data:text/javascript;base64,'+Buffer.from(`
export const useState = (...args) => globalThis.__scanHooks.useState(...args);
export const useRef = (...args) => globalThis.__scanHooks.useRef(...args);
export const useEffect = (...args) => globalThis.__scanHooks.useEffect(...args);
`).toString('base64');
const testSource=source.replace("import {useEffect,useRef,useState} from 'react';",`import {useEffect,useRef,useState} from '${hooksUrl}';`);
const {default:ChainScan}=await import(moduleUrl(testSource));
function harness(props){
  let cursor=0;const slots=[],effects=[];
  const hooks={
    useState(value){const index=cursor++;if(!(index in slots))slots[index]=typeof value==='function'?value():value;return[slots[index],next=>slots[index]=typeof next==='function'?next(slots[index]):next];},
    useRef(value){const index=cursor++;if(!(index in slots))slots[index]={current:value};return slots[index];},
    useEffect(callback,deps){const index=cursor++;if(!(index in slots)){slots[index]=deps;effects.push(callback);}},
  };
  globalThis.__scanHooks=hooks;
  const render=()=>{cursor=0;return ChainScan(props);};
  const first=render();
  return {render,first,mount:()=>effects[0](),effects};
}
function all(node,predicate){
  const found=[];function visit(value){if(!value||typeof value!=='object')return;if(predicate(value))found.push(value);const children=value.props?.children;if(Array.isArray(children))children.flat(Infinity).forEach(visit);else visit(children);}visit(node);return found;
}
const label=node=>Array.isArray(node.props?.children)?node.props.children.join(''):node.props?.children;
const next=()=>new Promise(resolve=>setImmediate(resolve));
function injectStandardWallet(scope,address,send){
  const features=['solana:signMessage','solana:signAndSendTransaction'];
  const account={address,chains:['solana:mainnet'],features};
  const sending={supportedTransactionVersions:['legacy'],signAndSendTransaction:send};
  scope.addEventListener('wallet-standard:app-ready',event=>event.detail.register({
    name:'Phantom',chains:['solana:mainnet'],accounts:[account],features:{
      'standard:connect':{connect:async()=>({accounts:[account]})},
      'standard:events':{on:()=>()=>{}},
      'solana:signMessage':{signMessage:async()=>[{signature:new Uint8Array(64)}]},
      'solana:signAndSendTransaction':sending,
    },
  }));
  return sending;
}
function approveReview(options){
  const simulated=options.transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  return options.onApprove(simulated,async()=>assert.fail('send-only wallet has no separate relay'));
}
function installBrowser(t){
  const names=['window','document','sessionStorage','fetch','__scanHooks'],original=new Map(names.map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
  const memory=new Map();
  Object.defineProperty(globalThis,'window',{value:new EventTarget(),configurable:true,writable:true});
  window.review=approveReview;
  Object.defineProperty(globalThis,'document',{value:Object.assign(new EventTarget(),{hidden:false}),configurable:true,writable:true});
  Object.defineProperty(globalThis,'sessionStorage',{value:{getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)},configurable:true,writable:true});
  t.after(()=>{for(const name of names){const descriptor=original.get(name);if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];}});
  return memory;
}
test('a failed scan response keeps its retry identity and recovery sends the original spending ceiling',async t=>{
  const memory=installBrowser(t),calls=[];let fail=true;
  const events=globalThis.__scanEvents=[];t.after(()=>delete globalThis.__scanEvents);
  globalThis.fetch=async(url,options)=>{
    if(String(url).includes('history=1'))return Response.json({history:[]});
    calls.push(options);
    if(!options.method)return Response.json(access);
    if(fail)throw Error('Network connection lost.');
    return Response.json({...access,free:false,results:[{chain:'solana',checkedAt:1,error:'Feed unavailable',tokens:[]}],cost:0,replayed:true});
  };
  const ui=harness(),cleanup=ui.mount();await next();
  const scan=all(ui.render(),node=>node.type==='button'&&String(label(node)).startsWith('Scan Solana'))[0];
  scan.props.onClick();await next();
  const first=JSON.parse(calls.at(-1).body),stored=JSON.parse([...memory.values()][0]);
  assert.equal(first.id,stored.id);assert.equal(first.maxCredits,0);
  const recovery=all(ui.render(),node=>node.type==='button'&&label(node)==='Recover previous scan')[0];
  assert.ok(recovery);
  fail=false;recovery.props.onClick();await next();
  assert.deepEqual(JSON.parse(calls.at(-1).body),first);
  assert.equal(memory.size,0);
  assert.deepEqual(events.map(e=>[e.entry,e.outcome]),[['ranked','start'],['ranked','other'],['recovery','start'],['recovery','service']]);
  assert.ok(all(ui.render(),node=>node.props?.role==='status').some(node=>String(label(node)).includes('No new credits used')));
  cleanup();
});
test('a known or indeterminate attempt checks that receipt and does not offer another approval',async t=>{
  installBrowser(t);
  const local=new Map();
  globalThis.window.localStorage={getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
  const calls=[];
  const invoice={...order,plan:'monthly',lamports:150_000_000};
  const saved={...access,orders:[invoice],payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  globalThis.fetch=async(_url,options)=>{
    calls.push(options?.body?JSON.parse(options.body):null);
    if(!options?.method)return Response.json(saved);
    return Response.json({...saved,pending:true,settled:false,paymentCheck:{status:'pending',message:'Waiting for finalized payment.'}});
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0];
  const checkoutMarkup=()=>render({...checkout().props,choices:[phantomChoice],selected:'phantom'});
  assert.match(checkoutMarkup(),/Checkout with Phantom/);
  const key=scanPaymentAttemptKey(invoice);
  local.set(key,'pending');
  local.set(scanPaymentAttemptKey({...invoice,wallet:treasury}),encode58(new Uint8Array(64).fill(8)));
  local.set(scanPaymentAttemptKey({...invoice,reference:encode58(new Uint8Array(32).fill(6))}),encode58(new Uint8Array(64).fill(7)));
  const held=checkoutMarkup();
  assert.match(held,/No receipt came back from your wallet/);
  assert.doesNotMatch(held,/explorer\.solana\.com/);
  assert.match(held,/Check payment status/);
  assert.doesNotMatch(held,/Checkout with Phantom/);
  assert.doesNotMatch(held,/solana:/);
  assert.doesNotMatch(held,/Copy Solana Pay request/);
  checkout().props.onCheck();await next();
  assert.deepEqual(calls.at(-1),{action:'payment-status'});
  assert.equal(local.get(key),'pending');
  const signature=encode58(new Uint8Array(64).fill(9));
  local.set(key,signature);
  checkout().props.onCheck();await next();
  assert.deepEqual(calls.at(-1),{action:'payment-status',receiptHints:[{reference:invoice.reference,signature}]});
  assert.equal(local.get(key),signature);
  assert.match(checkoutMarkup(),/Your wallet returned a transaction ID/);
  assert.match(checkoutMarkup(),/Transaction ID<\/dt>/);
  assert.ok(checkoutMarkup().includes('https://explorer.solana.com/tx/'+signature));
  assert.equal(calls.filter(body=>body?.action==='payment-blockhash'||body?.action==='checkout').length,0);
  assert.doesNotMatch(checkoutMarkup(),/Checkout with Phantom/);
  cleanup();
});

test('an empty payment search does not clear a pending wallet return or offer another approval',async t=>{
  installBrowser(t);
  const local=new Map();
  globalThis.window.localStorage={getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
  const invoice={...order,plan:'monthly',lamports:150_000_000};
  const saved={...access,orders:[invoice],payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  globalThis.fetch=async(_url,options)=>{
    if(!options?.method)return Response.json(saved);
    return Response.json({...saved,pending:true,settled:false,paid:0,paymentCheck:{status:'pending',message:'No matching finalized payment was found in the recent sample. If you already paid, check its transaction signature.'}});
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0];
  const key=scanPaymentAttemptKey(invoice);
  local.set(key,'pending');
  checkout().props.onCheck();await next();
  const held=render(checkout().props);
  assert.match(held,/No receipt came back from your wallet/);
  assert.match(held,/No matching finalized payment was found in the recent sample/);
  assert.doesNotMatch(held,/Checkout with Phantom/);
  assert.doesNotMatch(held,/Copy Solana Pay request/);
  assert.equal(local.get(key),'pending');
  cleanup();
});
test('payment recheck preserves access on an RPC error and never invents a successful payment',async t=>{
  installBrowser(t);let check=0;
  globalThis.fetch=async(url,options)=>{
    if(!options.method)return Response.json({...access,orders:[order]});
    check++;
    return check===1?Response.json({error:'Receipt verification unavailable.'},{status:503}):Response.json({...access,orders:[order],pending:true,settled:false,paymentCheck:{status:'pending',message:'Waiting for finalized payment.'}});
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const checkout=()=>all(ui.render(),node=>node.type===ScanCheckout||node.type?.name==='ScanCheckout')[0];
  checkout().props.onCheck();await next();
  assert.equal(checkout().props.access.wallet,wallet);
  assert.equal(checkout().props.paymentMessage,'Receipt verification unavailable.');
  checkout().props.onCheck();await next();
  assert.equal(checkout().props.paymentMessage,'Waiting for finalized payment.');
  assert.equal(checkout().props.access.orders.length,1);
  cleanup();
});

test('rapid repeated actions share one in-flight request instead of issuing duplicate scans',async t=>{
  installBrowser(t);const calls=[];let finish;
  globalThis.fetch=async(url,options)=>{
    if(String(url).includes('history=1'))return Response.json({history:[]});
    calls.push(options);
    if(!options.method)return Response.json(access);
    return new Promise(resolve=>finish=resolve);
  };
  const ui=harness(),cleanup=ui.mount();await next();
  const scan=all(ui.render(),node=>node.type==='button'&&String(label(node)).startsWith('Scan Solana'))[0];
  scan.props.onClick();scan.props.onClick();
  assert.equal(calls.length,2,'one initial access request and one scan');
  finish(Response.json({...access,results:[],cost:0}));await next();cleanup();
});
test('a timed-out request releases loading state and preserves same-scan recovery',async t=>{
  installBrowser(t);const original=AbortSignal.timeout;AbortSignal.timeout=()=>original(5);t.after(()=>AbortSignal.timeout=original);
  globalThis.fetch=async(url,options)=>{
    if(!options.method)return Response.json(access);
    return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
  };
  const ui=harness(),cleanup=ui.mount();await next();
  all(ui.render(),node=>node.type==='button'&&String(label(node)).startsWith('Scan Solana'))[0].props.onClick();
  await new Promise(resolve=>setTimeout(resolve,15));
  const tree=ui.render(),recover=all(tree,node=>node.type==='button'&&label(node)==='Recover previous scan')[0];
  assert.ok(recover);assert.equal(recover.props.disabled,false);
  assert.ok(all(tree,node=>node.props?.role==='status').some(node=>String(label(node)).includes('response timed out')));
  cleanup();
});

test('reloaded recovery uses original terms even when the response already consumed the free allowance',async t=>{
  const memory=installBrowser(t),calls=[];
  const original={...pending,chains:['solana'],maxCredits:0};
  memory.set('pot-chain-scan-pending-v1:'+wallet,JSON.stringify(original));
  globalThis.fetch=async(url,options)=>{
    if(String(url).includes('history=1'))return Response.json({history:[]});
    calls.push(options);
    if(!options.method)return Response.json({...access,free:false,paid:0});
    return Response.json({...access,free:false,paid:0,results:[],cost:0,replayed:true});
  };
  const ui=harness(),cleanup=ui.mount();await next();
  const recover=all(ui.render(),node=>node.type==='button'&&label(node)==='Recover previous scan')[0];
  assert.ok(recover);assert.equal(recover.props.disabled,false);
  recover.props.onClick();await next();
  assert.deepEqual(JSON.parse(calls.at(-1).body),{action:'scan',id:original.id,chains:original.chains,maxCredits:0});
  assert.equal(memory.size,0);cleanup();
});

test('the credits page opens the existing checkout directly without starting a scan or payment',async t=>{
  installBrowser(t);const calls=[];
  const configured={...access,paid:7,payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  globalThis.fetch=async(url,options)=>{calls.push([url,options.method]);return Response.json(configured);};
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const tree=ui.render();
  assert.deepEqual(calls,[['/api/chain-scans',undefined]]);
  assert.ok(all(tree,node=>node.type==='h1'&&label(node)==='Scanner access').length);
  assert.ok(all(tree,node=>node.type==='strong'&&label(node)==='7').length);
  assert.ok(all(tree,node=>node.type==='a'&&node.props.href==='/?view=bonded&tab=scan').length);
  assert.equal(all(tree,node=>node.type==='button'&&String(label(node)).startsWith('Scan Solana')).length,0);
  const checkout=all(tree,node=>node.type?.name==='ScanCheckout')[0];
  assert.equal(checkout.props.plan,'monthly');
  assert.match(render(checkout.props),/3 scan credits/);
  assert.match(render(checkout.props),/Buy 3 credits/);
  cleanup();
});

test('the in-scan top-up links to the central checkout and a signed-out buyer gets a wallet sign-in link',()=>{
  const ui=harness();
  assert.ok(all(ui.first,node=>node.type==='a'&&node.props.href==='/?view=credits').length);
  assert.match(render({guest:true}),/id="add-scan-credits"/);
  assert.match(render({guest:true}),/href="\/\?view=account&amp;connect=1&amp;next=%3Fview%3Dcredits%26plan%3Dsingle">Sign in to buy credits/);
  delete globalThis.__scanHooks;
});

test('public plans show the checkout quotes but require a wallet before creating an invoice',()=>{
  const html=render({guest:true,catalog:{plans:{monthlyPrice:150_000_000,creditPackPrice:15_000_000},intro:true}});
  assert.match(html,/0\.15 SOL/);assert.match(html,/0\.015 SOL/);
  assert.match(html,/No automatic renewals/);assert.match(html,/One introductory ranked report/);
  assert.match(html,/Sign in to buy credits/);assert.doesNotMatch(html,/>Buy 3 credits</);
});

test('Buy 3 credits saves the exact quote without invoking a wallet or fetching a blockhash',async t=>{
  installBrowser(t);
  const calls=[];
  const saved={...access,payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  globalThis.fetch=async(_url,options)=>{
    if(!options?.method)return Response.json(saved);
    calls.push(JSON.parse(options.body));
    return Response.json({order});
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0].props;
  checkout().onCheckout('single');await next();
  assert.deepEqual(calls,[{action:'checkout',plan:'single'}]);
  assert.equal(checkout().plan,'single');
  assert.deepEqual(checkout().access.orders,[order]);
  assert.match(checkout().paymentMessage,/No payment has been sent/);
  cleanup();
});

test('a payment error stays on screen for a guest and after the checkout remounts',()=>{
  const text='Payment cancelled in your wallet. No payment was approved. (4001: User rejected the request.) [wallet-error:4001]';
  assert.match(render({guest:true,paymentMessage:text}),/wallet-error:4001/);
  assert.match(render({guest:true,paymentMessage:text}),/Payment cancelled in your wallet/);
});

test('payment opens the wallet on the explicit review tap, and a later error survives a remount',async t=>{
  const memory=installBrowser(t);
  const local=new Map();
  const storage={getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
  globalThis.window.localStorage=storage;
  globalThis.window.sessionStorage=globalThis.sessionStorage;
  const blockhash=encode58(new Uint8Array(32).fill(6));
  const invoice={...order,plan:'monthly',lamports:150_000_000};
  const saved={...access,orders:[invoice],payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  const signature=encode58(new Uint8Array(64).fill(9));
  const calls=[];
  const sending=injectStandardWallet(globalThis.window,wallet,()=>{calls.push('early');throw Error('wallet opened too soon');});
  globalThis.fetch=async(_url,options)=>{
    const body=options?.body?JSON.parse(options.body):null;
    if(body?.action==='payment-blockhash')return Response.json({blockhash});
    if(!options?.method)return Response.json(saved);
    return Response.json({...saved,pending:true,settled:false,paymentCheck:{status:'pending',message:'Waiting for finalized payment.'}});
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  ui.render();
  ui.effects.find(effect=>effect.name==='watchScanWallets')();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0].props;
  assert.match(render(checkout()),/A fresh Solana blockhash is not ready/);
  assert.match(render(checkout()),/disabled="">(?:Retry with |Checkout with )Phantom/);
  checkout().onApprove();
  assert.deepEqual(calls,[]);
  assert.match(checkout().paymentMessage,/A fresh Solana blockhash is not ready/);
  const delays=[];
  const original=globalThis.setTimeout;
  globalThis.setTimeout=(fn,ms,...args)=>{delays.push(ms);return original(fn,ms,...args);};
  t.after(()=>{globalThis.setTimeout=original;});
  const stopPrefetch=ui.effects.find(effect=>effect.name==='prefetchScanBlockhash')();
  t.after(()=>{try{stopPrefetch?.();}catch{/* The browser stand-in is already gone. */}});
  await next();
  assert.ok(delays.includes(30_000));
  assert.equal(calls.length,0);
  let seen=null;
  sending.signAndSendTransaction=input=>{seen=Transaction.from(input.transaction).recentBlockhash;calls.push('wallet');return Promise.resolve([{signature:new Uint8Array(64).fill(9)}]);};
  const fetches=[];
  const previous=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{fetches.push(options?.body?JSON.parse(options.body).action:'get');return previous(url,options);};
  window.review=async()=>{throw Object.assign(Error('Review cancelled.'),{code:4001});};
  checkout().onApprove();
  await next();
  assert.deepEqual(calls,[]);
  assert.equal(local.get(scanPaymentAttemptKey(invoice)),undefined);
  assert.match(checkout().paymentMessage,/review cancelled/);
  window.review=async()=>{throw Error('Unable to simulate this transaction. Nothing was sent.');};
  checkout().onApprove();
  await next();
  assert.deepEqual(calls,[]);
  assert.equal(local.get(scanPaymentAttemptKey(invoice)),undefined);
  assert.match(checkout().paymentMessage,/Unable to simulate/);
  let approve;
  window.review=options=>new Promise((resolve,reject)=>{
    assert.deepEqual(options.intent,{kind:'scan',reference:invoice.reference});
    assert.equal(options.stillCurrent(),true);
    approve=()=>approveReview(options).then(resolve,reject);
  });
  checkout().onApprove();
  assert.deepEqual(calls,[]);
  assert.equal(local.get(scanPaymentAttemptKey(invoice)),undefined);
  assert.equal(checkout().busy,'payment-review');
  approve();
  assert.deepEqual(calls,['wallet']);
  assert.equal(seen,blockhash);
  assert.deepEqual(fetches,[]);
  await next();
  assert.equal(local.get(scanPaymentAttemptKey(invoice)),signature);
  checkout().onCancel();
  assert.match(checkout().paymentMessage,/payment may still be confirming/);
  assert.equal(fetches.includes('cancel-checkout'),false);
  cleanup();
  memory.set(SCAN_PAYMENT_TRACE_KEY,JSON.stringify({step:'wallet-error:4100',message:'Payment could not be confirmed. Check the saved payment and your wallet activity before trying again. (4100: Internal error)'}));
  const reloaded=harness({checkoutOnly:true});
  const again=all(reloaded.first,node=>node.type?.name==='ScanCheckout')[0].props;
  assert.match(again.paymentMessage,/could not be confirmed/);
  assert.match(again.paymentMessage,/wallet-error:4100/);
  assert.match(render(again),/wallet-error:4100/);
});

test('a wallet failure is shown even if the session changed or the page unmounted',async t=>{
  installBrowser(t);
  const local=new Map([[WALLET_SESSION_REVISION_KEY,'rev-1']]);
  globalThis.window.localStorage={getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
  globalThis.window.sessionStorage=globalThis.sessionStorage;
  const blockhash=encode58(new Uint8Array(32).fill(6));
  const invoice={...order,plan:'monthly',lamports:150_000_000};
  const saved={...access,orders:[invoice],payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  let fail;
  const sending=injectStandardWallet(globalThis.window,wallet,()=>new Promise((_,reject)=>{fail=reject;}));
  globalThis.fetch=async(_url,options)=>{
    const body=options?.body?JSON.parse(options.body):null;
    if(body?.action==='payment-blockhash')return Response.json({blockhash});
    if(!options?.method)return Response.json(saved);
    return Response.json(saved);
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  ui.render();
  ui.effects.find(effect=>effect.name==='watchScanWallets')();
  const stopPrefetch=ui.effects.find(effect=>effect.name==='prefetchScanBlockhash')();
  t.after(()=>{try{stopPrefetch?.();}catch{/* The browser stand-in is already gone. */}});
  await next();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0].props;
  checkout().onApprove();
  local.set(WALLET_SESSION_REVISION_KEY,'rev-2');
  fail(Object.assign(Error('boom\nhttps://rpc.example/secret'),{code:4100}));
  await next();
  assert.match(checkout().paymentMessage,/could not be confirmed/);
  assert.match(checkout().paymentMessage,/4100/);
  assert.match(checkout().paymentMessage,/wallet-error:4100/);
  assert.equal(checkout().paymentMessage.includes('https://'),false);
  assert.equal(checkout().paymentMessage.includes('secret'),false);
  assert.equal(checkout().guest,false);
  assert.equal(checkout().access.wallet,wallet);
  assert.equal(local.get(scanPaymentAttemptKey(invoice)),'pending');
  window.dispatchEvent(new Event('pot-wallet-session-changed'));
  await next();
  assert.match(checkout().paymentMessage,/wallet-error:4100/);
  cleanup();
  local.delete(scanPaymentAttemptKey(invoice));
  local.set(WALLET_SESSION_REVISION_KEY,'rev-1');
  const hung=harness({checkoutOnly:true}),close=hung.mount();
  await next();
  hung.render();
  hung.effects.find(effect=>effect.name==='watchScanWallets')();
  const stopAgain=hung.effects.find(effect=>effect.name==='prefetchScanBlockhash')();
  t.after(()=>{try{stopAgain?.();}catch{/* The browser stand-in is already gone. */}});
  await next();
  let cancel;
  sending.signAndSendTransaction=()=>new Promise((_,reject)=>{cancel=reject;});
  const hungCheckout=()=>all(hung.render(),node=>node.type?.name==='ScanCheckout')[0].props;
  hungCheckout().onApprove();
  close();
  cancel(Object.assign(Error('User rejected the request.'),{code:4001}));
  await next();
  const trace=JSON.parse(globalThis.sessionStorage.getItem(SCAN_PAYMENT_TRACE_KEY));
  assert.equal(trace.step,'wallet-error:4001');
  assert.match(trace.message,/Payment cancelled/);
  const remounted=harness({checkoutOnly:true});
  const shown=all(remounted.first,node=>node.type?.name==='ScanCheckout')[0].props.paymentMessage;
  assert.match(shown,/Payment cancelled in your wallet/);
  assert.match(shown,/wallet-error:4001/);
});

test('a staging 401 asks for a reload and a wallet 401 still signs out',async t=>{
  installBrowser(t);
  globalThis.window.sessionStorage=globalThis.sessionStorage;
  const invoice={...order,plan:'monthly',lamports:150_000_000};
  const saved={...access,orders:[invoice],payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  let mode='ok';
  globalThis.fetch=async(_url,options)=>{
    if(mode==='staging')return Response.json({error:'staging_session_expired',message:'Staging sign-in expired. Reload the page to sign in again.'},{status:401});
    if(mode==='wallet')return Response.json({error:'Sign in with your Solana wallet to run a scan or reopen a report.'},{status:401});
    if(options?.body&&JSON.parse(options.body).action==='payment-blockhash')return Response.json({blockhash:encode58(new Uint8Array(32).fill(6))});
    if(!options?.method)return Response.json(saved);
    return Response.json(saved);
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0].props;
  assert.equal(checkout().guest,false);
  assert.equal(checkout().access.wallet,wallet);
  mode='staging';
  ui.render();
  const stop=ui.effects.find(effect=>effect.name==='prefetchScanBlockhash')();
  t.after(()=>{try{stop?.();}catch{/* The browser stand-in is already gone. */}});
  await next();
  assert.equal(checkout().guest,false);
  assert.equal(checkout().access.wallet,wallet);
  assert.equal(checkout().paymentMessage,'Staging sign-in expired, reload to sign in again');
  mode='ok';
  checkout().onCheck();await next();
  mode='staging';
  checkout().onCheck();await next();
  assert.equal(checkout().guest,false);
  assert.equal(checkout().access.wallet,wallet);
  assert.equal(checkout().paymentMessage,'Staging sign-in expired, reload to sign in again');
  mode='wallet';
  checkout().onCheck();await next();
  assert.equal(checkout().guest,true);
  assert.equal(checkout().access,null);
  cleanup();
});

test('cancel checkout removes a stuck saved invoice only after the server voids it',async t=>{
  installBrowser(t);
  const local=new Map();
  globalThis.window.localStorage={getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
  globalThis.window.location={search:'?view=credits&plan=single',origin:'https://proof.example.test'};
  const saved={...access,orders:[order],payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  const calls=[];
  globalThis.fetch=async(_url,options)=>{
    const body=options?.body?JSON.parse(options.body):null;
    calls.push(body);
    if(body?.action==='cancel-checkout')return Response.json({...saved,orders:[],voided:true,settled:false,paymentCheck:{status:'cancelled',message:'Saved checkout cancelled. No matching payment was found. You can start a new one.'}});
    if(!options?.method)return Response.json(saved);
    return Response.json(saved);
  };
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0].props;
  local.set(scanPaymentAttemptKey(order),'pending');
  assert.match(render(checkout()),/View saved checkout/);
  assert.match(render(checkout()),/Cancel this checkout/);
  assert.match(render(checkout()),/Do not pay again/);
  checkout().onCancel();await next();
  assert.deepEqual(calls.at(-1),{action:'cancel-checkout',plan:'single',reference:order.reference});
  assert.equal(local.get(scanPaymentAttemptKey(order)),undefined);
  assert.equal(checkout().paymentMessage,'Saved checkout cancelled. No matching payment was found. You can start a new one.');
  assert.doesNotMatch(render(checkout()),/View saved checkout/);
  cleanup();
});

test('manual Solana Pay copy waits for review and a copied request prompts recovery instead of a second payment',async t=>{
  installBrowser(t);
  const local=new Map();
  window.localStorage={getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
  window.location={search:'?view=credits&plan=single',origin:'https://proof.example.test'};
  const saved={...access,orders:[order],payment:{price:5_000_000,creditPackPrice:15_000_000,monthlyPrice:150_000_000}};
  globalThis.fetch=async()=>Response.json(saved);
  const ui=harness({checkoutOnly:true}),cleanup=ui.mount();await next();
  const checkout=()=>all(ui.render(),node=>node.type?.name==='ScanCheckout')[0].props;
  const link=scanPaymentLink(order,wallet);
  assert.match(render(checkout()),/Review Solana Pay request/);
  assert.doesNotMatch(render(checkout()),/solana:/);
  window.reviewPay=async()=>{throw Object.assign(Error('cancelled'),{code:4001});};
  checkout().onCopy(link);await next();
  assert.match(checkout().paymentMessage,/No request was copied/);
  assert.equal(local.size,0);
  let submitted;
  window.reviewPay=async(id,details,current,approve,mode)=>{
    assert.equal(id,reference);
    assert.equal(mode,'copy');
    assert.deepEqual(details,{payer:wallet,recipient:treasury,amount:'0.015 SOL'});
    assert.equal(current(),true);
    submitted=true;
    await approve();
  };
  checkout().onCopy(link);await next();
  assert.equal(submitted,true);
  assert.equal(local.get(scanPaymentAttemptKey(order)),'external');
  assert.match(render(checkout()),/Check payment status after approval/);
  assert.doesNotMatch(render(checkout()),/Review Solana Pay request|Checkout with wallet/);
  assert.ok(render(checkout()).includes('solana:'+treasury));
  cleanup();
});
