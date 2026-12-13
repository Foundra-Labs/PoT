import {actions,pages,sources} from '../../lib/proof/activity-labels.mjs';
import {scanTools,entryNames,outcomes} from '../../lib/proof/scan-attempt.mjs';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const count=n=>Number.isFinite(n)?n.toLocaleString('en-US'):'—';
function utc(n){
  if(!n)return '—';
  const time=new Date(n);
  return Number.isFinite(time.getTime())?time.toISOString().slice(0,16).replace('T',' '):'—';
}
function table(head,rows,empty){
  if(!rows.length)return '<p class="empty">'+escape(empty)+'</p>';
  return '<div class="scroll"><table><thead><tr>'+head.map(h=>'<th scope="col">'+escape(h)+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(cells=>'<tr>'+cells.map(cell=>'<td>'+escape(cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function metrics(entries){
  return '<dl class="numbers">'+entries.map(([k,v])=>'<div><dt>'+escape(k)+'</dt><dd>'+escape(v)+'</dd></div>').join('')+'</dl>';
}
const panel=(title,body)=>'<section><h2>'+title+'</h2>'+body+'</section>';
const href=(days,p=1)=>'/admin?tab=analytics&amp;days='+days+'&amp;walletPage='+p;
const gscLink='<a href="https://search.google.com/search-console/performance/search-analytics?resource_id=sc-domain%3Aproofoftouch.com" rel="noreferrer">Open Google Search Console ↗</a>';
function google(g){
  if(g?.status!=='connected')return panel('Google Search performance','<p>'+(g?.status==='unavailable'?'Google could not return the report. Check the service account’s property access and try again.':'Search Console is awaiting connection. Enable the Search Console API, grant a read-only service account access to the verified proofoftouch.com property, and configure its JSON key as the private POT_SEARCH_CONSOLE_SERVICE_ACCOUNT setting.')+'</p>'+gscLink);
  const fields=r=>[count(r.clicks),count(r.impressions),(r.ctr*100).toFixed(1)+'%',r.position.toFixed(1)];
  const columns=['Clicks','Impressions','CTR','Avg. position'];
  return panel('Google Search performance','<p>'+escape(g.startDate)+' – '+escape(g.endDate)+' · Pacific dates · finalized Google web search data. Recent dates can lag.</p>'+
    (g.total?metrics(columns.map((label,i)=>[label,fields(g.total)[i]])):'<p>No finalized totals returned for this period.</p>')+
    '<h3>Top search queries</h3>'+table(['Query',...columns],g.queries.map(r=>[r.label,...fields(r)]),'No queries returned.')+
    '<h3>Top search pages</h3>'+table(['Page',...columns],g.landing.map(r=>[r.label,...fields(r)]),'No pages returned.')+gscLink);
}
function investigationSection(report){
  const total=report.tools.map(r=>[scanTools[r.tool],count(r.starts),count(r.completed),count(r.finished-r.completed),count(r.starts-r.finished),
    (100*r.completed/r.starts).toFixed(0)+'%',r.averageMs===null?'—':(r.averageMs/1000).toFixed(1)+' s']);
  return '<section id="investigations"><h2>Investigation outcomes</h2>'+
    table(['Scanner','Starts','Report opened','Other outcome','Unresolved','Opened / starts','Avg. time to open'],total,'No investigation starts recorded in this period.')+
    '<p>Each attempt counts once, including retries. Unresolved attempts include work in progress and visits that ended before a result was recorded. Time measures the wait for a report that opened.</p>'+
    '<h3>Where attempts started</h3>'+table(['Entry point','Starts','Reports opened'],report.entries.map(r=>[entryNames[r.entry],count(r.starts),count(r.completed)]),'No entry points recorded yet.')+
    '<h3>What interrupted a scan</h3>'+table(['Scanner','Reported outcome','Attempts'],report.issues.map(r=>[scanTools[r.tool],outcomes[r.outcome],count(r.n)]),'No interruptions recorded in this window.')+'</section>';
}
export function activityHtml(a,g){
  const page=key=>pages[key]||'Unknown screen';
  const top=table(['Screen','Views','Browsers'],a.top.map(r=>[page(r.page),count(r.n),count(r.reach)]),'No screen views yet.');
  const transitions=table(['From','To','Moves'],a.edges.map(r=>[page(r.previous),page(r.page),count(r.n)]),'No screen-to-screen moves yet.');
  const ranges=[1,7,30].map(d=>'<a class="button" '+(d===a.days?'aria-current="page" ':'')+'href="'+href(d)+'">'+(d===1?'24 hours':d+' days')+'</a>').join('');
  const walletNav=(a.walletPage>1?'<a href="'+href(a.days,a.walletPage-1)+'#wallets">Previous</a> · ':'')+
    'Page '+count(a.walletPage)+' of '+count(a.walletPages)+(a.walletPage<a.walletPages?' · <a href="'+href(a.days,a.walletPage+1)+'#wallets">Next</a>':'');
  return '<header><div><a href="/admin">← Admin panel</a><h1>Usage analytics</h1><p>Updated '+utc(a.asOf)+' UTC</p></div><nav class="actions" aria-label="Reporting period">'+ranges+'</nav></header>'+
    '<nav class="actions" aria-label="Analytics sections"><a href="#audience">Visitors</a><a href="#investigations">Investigations</a><a href="#tools">Tools &amp; paths</a><a href="#search">Search</a><a href="#wallets">Wallets</a></nav>'+
    '<section id="audience"><h2>Audience</h2>'+metrics([['Unique browsers',count(a.totals.browsers)],['Visits',count(a.totals.visits)],['Screen views',count(a.totals.views)]])+
    '<p>Rolling '+(a.days===1?'24 hours':a.days+' days')+'. Visits are per tab and restart after 30 minutes of inactivity. Returning browsers count once in this window. Privacy signals and blocked analytics reduce coverage.</p>'+
    '<details><summary>Traffic by day (UTC)</summary>'+table(['Date','Browsers','Visits','Views'],a.trend.map(r=>[r.date,count(r.browsers),count(r.visits),count(r.views)]),'No daily activity recorded.')+'</details>'+
    '<h3>Recent visitors</h3>'+table(['Last seen (UTC)','Last screen','Visits','Views'],a.visitors.map(r=>[utc(r.lastSeen),page(r.page),count(r.visits),count(r.views)]),'No browser visits recorded in this window.')+
    '<p>One row per browser, up to the 25 most recent. Wallet identities are kept separate.</p></section>'+
    investigationSection(a.scans)+
    '<div class="grid" id="tools">'+panel('Most-used screens',top)+panel('Common paths',transitions)+
    panel('Completed tool actions',table(['Action','Completions','Browsers'],a.features.map(r=>[actions[r.kind],count(r.n),count(r.reach)]),'No measured actions completed yet.')+'<p>Standalone Daily Deep Scan · '+count(a.nativeDaily)+' page requests across '+a.days+' UTC calendar day'+(a.days===1?'':'s')+', including sign-in screens. These requests are counted separately from browser visits.</p>')+
    panel('Landing screens',table(['First screen','Visits'],a.entries.map(r=>[page(r.page),count(r.n)]),'No visit entries yet.'))+panel('Last screen before inactivity',table(['Last screen','Visits'],a.lastScreens.map(r=>[page(r.page),count(r.n)]),'No visits have been idle for 30 minutes yet.')+'<p>Shows the last observed screen after 30 minutes without another recorded event.</p>')+'</div>'+
    '<div class="grid" id="search">'+panel('Where visits came from',table(['Referral source','Visit entries'],a.channels.map(r=>[sources[r.source],count(r.n)]),'No referral sources recorded.')+'<p>Direct / unknown includes visits where the referring site was unavailable.</p>')+
    panel('Search referral landings',table(['Search engine','First screen','Visits'],a.organic.map(r=>[sources[r.source],page(r.page),count(r.n)]),'No visits with a recognized search referrer yet.'))+'</div>'+google(g)+'<p><a href="/sitemap.xml">Public sitemap</a> · <a href="/robots.txt">Crawler rules</a></p>'+
    '<section id="wallets"><h2>Verified wallets</h2><p>'+count(a.walletCount)+' linked across all time. Session status is checked at refresh. A wallet can stay signed in after its tab closes.</p>'+
    table(['Wallet address','First linked (UTC)','Last recorded sign-in (UTC)','Session'],a.wallets.map(w=>[w.address,utc(w.linkedAt),utc(w.lastVerified),w.signedIn?'Unexpired sign-in':'No current sign-in']),'No verified wallets linked yet.')+
    '<p>'+walletNav+'</p></section>';
}
