import { activityHtml } from './activity-html.mjs';
import { GET as loadAdmin } from '../api/admin/route';
export const dynamic='force-dynamic';

const headers={
  'Content-Type':'text/html; charset=utf-8',
  'Cache-Control':'private, no-store, max-age=0',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com",
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'X-Robots-Tag':'noindex, nofollow',
  'Vary':'Cookie',
};
const escape=(value:unknown)=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const number=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value.toLocaleString('en-US'):'Unavailable';
const sol=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?String(value/1e9)+' SOL':'Unavailable';
const signIn='/?view=account&amp;next=%3Fview%3Dadmin';
const action=(href:string,label:string)=>'<a class="button" href="'+href+'">'+label+'</a>';
const metrics=(entries:[string,string][])=>'<dl>'+entries.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>';
function date(value:unknown){
  const time=typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(time)?new Date(time).toISOString().replace('T',' ').slice(0,19)+' UTC':'No recorded time';
}

const sampleStatus = {
  off: 'Pump sampling is off in this environment.',
  awaiting: 'No Pump sample recorded yet.',
  stale: 'The last Pump sample is at least 15 minutes old. Check cron, the job queue and the RPC connection.',
  recent: 'A recent Pump sample is recorded.',
};

function page(content:string,status=200){
  // No runtime scripts, external fonts, hydration, or build-versioned assets.
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Admin panel | Proof of Touch</title><style>
  *{box-sizing:border-box}html{color-scheme:dark}body{margin:0;background:#111b14;color:#e7f0e5;font:1rem/1.55 system-ui,-apple-system,sans-serif}main{max-width:64rem;margin:auto;padding:clamp(1rem,4vw,2.5rem)}header,section{border:1px solid #3d5542;background:#1a2820;border-radius:14px;padding:clamp(1rem,3vw,1.5rem);margin:1rem 0}header{display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;flex-wrap:wrap;min-width:0}h1{font-size:clamp(1.9rem,5vw,2.7rem);line-height:1.1;margin:.35rem 0 .7rem}h2{font-size:1.2rem;margin:0 0 .6rem}p{margin:.45rem 0 1rem;color:#b9cbbb}strong,dd{color:#f1faf0}a{color:#b9df9d}a:focus-visible{outline:2px solid #d0ecb5;outline-offset:3px}.tag{font-size:.875rem;letter-spacing:.04em;color:#b9df9d}code{overflow-wrap:anywhere;color:#d0e0cf;font-size:.875rem}.actions{display:flex;gap:.55rem;flex-wrap:wrap}.button{display:inline-flex;align-items:center;min-height:44px;border:1px solid #75926f;border-radius:8px;padding:.5rem .8rem;text-decoration:none;font-weight:650}.button:hover{background:#284332}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:1rem}.grid section{margin:0 0 1rem}dl{display:flex;flex-wrap:wrap;gap:.75rem 1.25rem;margin:.8rem 0 1rem}dt{color:#b9cbbb;font-size:.875rem}dd{margin:0;font-weight:650;font-variant-numeric:tabular-nums}@media(max-width:40rem){.grid{grid-template-columns:1fr}.actions>.button{flex:1 1 auto;justify-content:center}}
  html{scroll-behavior:auto}section{min-width:0}h3{font-size:1rem;margin:1rem 0 .4rem}.scroll{max-width:100%;overflow:auto}table{border-collapse:collapse;width:100%;font-size:.875rem;text-align:left}td,th{padding:.42rem .55rem;border-bottom:1px solid #3d5542;vertical-align:top;overflow-wrap:anywhere}th{color:#bed4bc;font-size:.8rem}#wallets td:first-child{font: .85rem/1.45 ui-monospace,monospace}.numbers dd{font-size:1.65rem}.numbers div{min-width:7rem}.empty{margin:.8rem 0}.button[aria-current=page]{background:#bfdfa9;color:#172219}nav.actions a{padding:.45rem}.actions a:focus-visible{outline:2px solid currentColor}
  </style></head><body><main><a href="/?view=home">Workspace hub</a>${content}</main></body></html>`,{status,headers});
}

export async function GET(request:Request){
  let reply:Response,data:any;
  try{reply=await loadAdmin(request);data=await reply.json();}
  catch{return page('<header><div><h1>Admin panel</h1><p>Could not load the admin panel. Try again shortly.</p></div>'+action('/admin','Retry')+'</header>',503);}
  const params=new URL(request.url).searchParams;
  const days=params.get('days')||'7';
  const analytics=params.get('tab')==='analytics';
  const analyticsPath='/admin?tab=analytics&amp;days='+(['1','7','30'].includes(days)?days:'7');
  const login=analytics?'/?view=account&amp;next='+encodeURIComponent(analyticsPath.replace('&amp;','&')):signIn;
  if(!reply.ok||data?.admin!==true){
    const status=reply.status===401||reply.status===403?reply.status:503;
    return page('<header><div><span class="tag">Proof of Touch</span><h1>Admin panel</h1><p>'+escape(data?.error||'Could not verify admin access.')+'</p></div>'+
      action(status===401||status===403?login:(analytics?analyticsPath:'/admin'),status===401||status===403?'Sign in with dev wallet':'Retry')+'</header>',status);
  }
  if(data.analytics)return page(activityHtml(data.analytics,data.search));
  const counts=data.counts??{}, payment=data.checkout?.payment;
  const checkout=data.checkout?.status==='ready'&&payment;
  const latest=typeof data.latestRun?.status==='string'?escape(data.latestRun.status.replace(/[_-]/g,' ')):'No recorded run';
  const indexer=data.indexer;
  const sample=indexer?.sample;
  const sampleNote=sampleStatus[indexer?.sampleStatus as keyof typeof sampleStatus]??'Pump sample status unavailable.';
  return page(`<header><div><span class="tag">OWNER WORKSPACE</span><h1>Admin panel</h1><p><strong>Dev wallet verified</strong><br><code>${escape(data.address)}</code></p></div>${action('/admin','Refresh')}</header>
  <section><h2>Usage analytics</h2><p>See verified wallets, visitor paths, completed investigations and search traffic.</p>${action('/admin?tab=analytics','Open usage analytics')}</section>
  <section><h2>Admin scans</h2><p>Your verified dev wallet can scan without using credits or a daily allowance.</p>${action('/?view=tokens','Open the scanner')}</section>
  <div class="grid">
    <section><h2>Support inbox</h2>${metrics([['Open',number(counts.supportOpen)],['Investigating',number(counts.supportInvestigating)],['Resolved',number(counts.supportResolved)]])}${action('/?view=support&amp;scope=inbox','Manage requests')}</section>
    <section><h2>Wallet accounts</h2>${metrics([['Registered',number(counts.accounts)]])}<p>Admin access stays with your verified dev wallet.</p>${action('/?view=account','Open wallet account')}</section>
    <section><h2>Scan payments</h2><p>${checkout?'Checkout configured. Credits post after a matching finalized payment.':'Checkout is unavailable or not configured.'}</p>
    ${checkout?'<p>Receiving wallet<br><code>'+escape(payment.address)+'</code></p>'+metrics([['One credit',sol(payment.price)],['3-credit pack',sol(payment.creditPackPrice)],['30-day pass',sol(payment.monthlyPrice)]]):''}
    <p>${number(counts.openInvoices)} open payment requests. A request is not a confirmed payment.</p>${action('/?view=credits','Scanner access')}</section>
    <section><h2>Data and connections</h2><p>${data.connection?.dedicatedRpc?'Dedicated Solana RPC configured.':'Public Solana RPC in use.'}</p>
      <div class="actions">${action('/?view=operations','Data and settings')}${action('/setup','Manage Helius')}${action('/setup/research','Connect X and Grok')}</div></section>
  </div>
  <section><h2>Launch index health</h2>
    ${metrics([['Latest index run',latest],['Run started',date(data.latestRun?.started_at)],['Last successful run',date(indexer?.lastSucceededAt)],
      ['Launches indexed in latest run',number(indexer?.launchesIndexed)],['Failures in latest run',number(indexer?.runFailures)],
      ['Run warnings',number(indexer?.runWarnings)],
      ['Queued jobs',number(counts.pending)],['Failed jobs',number(counts.failed)]])}
    <h3>Pump.fun discovery</h3><p>${sampleNote}</p>
    ${sample?metrics([['Sample taken',date(sample.at)],['Sample age',number(sample.ageMinutes)+' min'],
      ['Oldest sampled slot',number(sample.oldestSlot)],['Newest sampled slot',number(sample.newestSlot)],
      ['Signatures sampled',number(sample.sampled)],['Signatures queued',number(sample.queued)]]):''}
    <p>The sampler checks a bounded set of recent finalized mint-authority signatures.</p>
  </section>
  `);
}
