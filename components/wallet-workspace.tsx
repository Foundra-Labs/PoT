'use client';
import LookupLink from './lookup-link';
import TokenIcon from './token-icon';
import WalletNameMatches, {WalletMatchLabel, type PublishedWallet, type WalletChoices} from './wallet-name-matches';
import CashtagResults from './cashtag-results';
import WalletAtlas from '@/components/wallet-atlas';
import {useState,useEffect,useRef,useCallback} from 'react';
import {Wallet,Search,ArrowUpRight,ArrowDownLeft,RefreshCw,Download,Network,ShieldCheck,ChevronRight,Activity,X} from 'lucide-react';
import { adminAccessProblem } from '@/lib/proof/account-security.mjs';
import { openWalletPicker } from '@/lib/proof/wallet-connect.mjs';
import { savedAgo, updatedAgo } from '@/lib/proof/refresh-age.mjs';
import { advanceWalletSessionRevision, bindSignedWalletProvider, notifyWalletSession, providerAddress, serializeWalletMutation } from '@/lib/proof/wallet-session-client.mjs';
const short=(s:string)=>s?.length>16?`${s.slice(0,5)}…${s.slice(-5)}`:s;
const num=(n:number)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:6}).format(n);
const usd=(n:number|null)=>n==null?'':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(n);
const time=(s:string)=>s?new Date(s).toLocaleString():'';
export async function walletApi(action:string,params:any={},signer?:{provider:any;address:string}){
 const send=async(kind=action)=>{
  const auth=kind==='challenge'?'/api/auth/wallet/challenge':kind==='verify'?'/api/auth/wallet/verify':kind==='logout'?'/api/auth/logout':'';
  const path=auth||'/api/wallet';
  const body=auth?(kind==='logout'?{}:params):{action:kind,...(kind===action?params:{})};
  const r=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const data:any=await r.json().catch(()=>null);if(!r.ok||!data)throw Object.assign(new Error(data?.error||'Wallet data is unavailable. Try again shortly.'),{status:r.status,choices:data?.choices});return data;};
 if(action!=='verify'&&action!=='logout')return send();
 return serializeWalletMutation(async()=>{
  const changed=()=>signer&&'publicKey' in signer.provider&&providerAddress(signer.provider)!==signer.address;
  if(action==='verify'&&changed())throw new Error('Your wallet changed while signing. Sign in again with the selected wallet.');
  const data=await send();
  const revision=action==='logout'||!data.linked?advanceWalletSessionRevision():null;
  if(action==='verify'&&!data.linked){
   if(changed()) {
    notifyWalletSession('invalidating','',revision);
    try {await send('logout');notifyWalletSession('logout','',advanceWalletSessionRevision());}
    catch {notifyWalletSession('logout-error','',revision);throw new Error('Your wallet changed and sign-out could not be confirmed. Retry sign-out to continue.');}
    throw new Error('Your wallet changed while signing. Sign in again with the selected wallet.');
   }
   if(signer)bindSignedWalletProvider(signer.provider,data.address);
  }
  // Association does not replace the session or its active wallet provider.
  if(action==='logout'||!data.linked)notifyWalletSession(action,'',revision);
  return data;
 });
}

type WorkspaceAccount = {
  signedIn: boolean;
  address?: string;
  error?: string;
  identities?: { wallets?: { address: string; signedIn?: boolean }[] };
  access?: unknown;
  previewAccess?: boolean;
  portfolio?: { batchId?: string; generatedAt: string };
};

// /api/account/me returns a 401 for a normal guest. Staging and service errors
// still need to reach the caller so the user can recover the existing session.
export async function readWorkspaceAccount(): Promise<WorkspaceAccount> {
  const response = await fetch('/api/account/me', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(10000) });
  const data = await response.json() as WorkspaceAccount;
  if (response.status === 401 && data?.signedIn === false && !data.error) return { signedIn: false };
  const problem = adminAccessProblem(response.status, data);
  if (problem?.kind === 'staging') throw new Error(problem.message);
  if (!response.ok) throw new Error(data?.error || 'Account unavailable.');
  return data;
}

function save(data:any,name:string){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}


export default function WalletWorkspace({mode,initialWallet}:{initialWallet?:string;mode:'portfolio'|'explorer'}){
 const [choices, setChoices] = useState<WalletChoices>();
 const [account,setAccount]=useState<any>(null),[access,setAccess]=useState<any>(null),[holdings,setHoldings]=useState<any>(null),[assessments,setAssessments]=useState<Record<string,any>>({}),[matchedWallet,setMatchedWallet]=useState<PublishedWallet>(),[suggestions,setSuggestions]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(''),[preview,setPreview]=useState(false),[elapsed,setElapsed]=useState(0),[q,setQ]=useState(''),[report,setReport]=useState<any>(null),[selected,setSelected]=useState(''),[asset,setAsset]=useState('SOL'),[tab,setTab]=useState('Flows'),[live,setLive]=useState(false),[bundleId,setBundleId]=useState(''),[bundleReceipt,setBundleReceipt]=useState<any>(null),[minCount,setMinCount]=useState(1),[screening,setScreening]=useState({done:0,total:0});
 const epoch=useRef(0),inflight=useRef(false),current=useRef<any>(null);
 const accountState = useCallback(async () => {
  const d = await readWorkspaceAccount();
  const address = d.address || d.identities?.wallets?.find(row => row.signedIn)?.address || null;
  setAccount(address); setAccess(d.access); setPreview(Boolean(d.previewAccess));
  return { ...d, address };
 }, []);
 const screen=useCallback(async(p:any)=>{const run=++epoch.current;setScreening({done:0,total:p.holdings.length});setAssessments({});let done=0;for(let i=0;i<p.holdings.length;i+=2){if(run!==epoch.current)return;await Promise.allSettled(p.holdings.slice(i,i+2).map(async(h:any)=>{try{const d=await walletApi('assessment',{mint:h.mint,batchId:p.batchId});if(run===epoch.current)setAssessments(old=>({...old,[h.mint]:d}));}catch(e:any){if(run===epoch.current)setAssessments(old=>({...old,[h.mint]:{level:'unknown',label:'Unavailable',error:e.message}}));}finally{if(run===epoch.current)setScreening({done:++done,total:p.holdings.length});}}));}},[]);
 const loadPortfolio=useCallback(async(refresh=false)=>{setBusy('Loading portfolio');setError('');try{const p=await walletApi('portfolio',{refresh});setHoldings(p);await accountState();await screen(p);}catch(e:any){setError(e.message);}finally{setBusy('');}},[accountState,screen]);
 useEffect(()=>{let mounted=true;accountState().then(d=>{if(!mounted||!d.address)return;if(d.portfolio){setHoldings(d.portfolio);if(d.portfolio.batchId&&Date.now()-Date.parse(d.portfolio.generatedAt)<1200000)void screen(d.portfolio);}else if(mode==='portfolio')void loadPortfolio();}).catch(e=>mounted&&setError(e.message));return()=>{mounted=false;epoch.current++;};},[accountState]);
 useEffect(()=>{if(mode==='portfolio'&&account&&!holdings&&!busy)void loadPortfolio();},[mode,account]);
 function pickWallet() {
  setError('');
  openWalletPicker({ onComplete: () => {
   void accountState().catch(error => setError(error.message));
  } });
 }
 async function disconnect(){try{await walletApi('logout');epoch.current++;setAccount(null);setAccess(null);setHoldings(null);setAssessments({});setReport(null);setLive(false);}catch(e:any){setError(e.message);}}
 const runExplorer=useCallback(async(address:string,ticket?:string)=>{if(inflight.current)return;inflight.current=true;setBusy(ticket?'Refreshing finalized data':'Tracing wallet');setError('');try{const d=await walletApi('explore',{address,ticket});setReport(d);current.current=d;setSelected('');setAsset(d.flows?.some((f:any)=>f.asset==='SOL')?'SOL':d.flows?.[0]?.asset||'SOL');setTab('Flows');setBundleReceipt(null);await accountState();}catch(e:any){setError(e.message);setLive(false);}finally{setBusy('');inflight.current=false;}},[accountState]);
 useEffect(()=>{
  const params=new URLSearchParams(window.location.search);
  const initial=initialWallet||params.get('wallet');
  const typed=params.get('q');
  if(mode!=='explorer')return;
  if(initial){setQ(initial);void runExplorer(initial);return;}
  if(!typed)return;
  setQ(typed);setSuggestions(true);
  void walletApi('resolve',{query:typed,kind:'wallet'}).then(result=>{setMatchedWallet(result.identity);return runExplorer(result.address);}).catch((e:any)=>setError(e.message||'No wallet matched that name.'));
 },[initialWallet]);
 useEffect(()=>{if(!busy){setElapsed(0);return;}const started=Date.now();const id=setInterval(()=>setElapsed(Math.floor((Date.now()-started)/1000)),1000);return()=>clearInterval(id);},[busy]);
 async function search(e: React.FormEvent) {
  e.preventDefault();
  if (inflight.current || !q.trim()) return;
  if(q.trim().startsWith('$')) {setSuggestions(true);return;}
  inflight.current = true;
  setSuggestions(false); setLive(false); setError(''); setBusy('Looking up wallet'); setMatchedWallet(undefined);
  let result;
  try { result = await walletApi('resolve', { query: q, kind: 'wallet' }); }
  catch (e: any) {
   setError(e.message);
   if (e.status === 409) {
    if (Array.isArray(e.choices)) setChoices({ query: q, records: e.choices });
    setSuggestions(true);
   }
  }
  finally { inflight.current = false; setBusy(''); }
  if (result) { setMatchedWallet(result.identity); await runExplorer(result.address); }
 }
 useEffect(()=>{if(!live)return;const id=setInterval(()=>{const r=current.current;if(document.hidden||!r?.ticket)return;if(Date.parse(r.ticketExpires)<=Date.now()){setLive(false);return;}void runExplorer(r.address,r.ticket);},31000);return()=>clearInterval(id);},[live,runExplorer]);
 const focus=(report?.flows||[]).find((f:any)=>f.wallet===selected&&f.asset===asset),transfers=(report?.transfers||[]).filter((t:any)=>(!selected||t.counterparty===selected)&&t.asset===asset),isPortfolio=mode==='portfolio';
 return <div className='intel-workspace workspace-stack'>
 <header className='workspace-heading'><div><h1>{isPortfolio?'Portfolio':'Wallet explorer'}</h1>
 <p>{isPortfolio?'Review holdings and the evidence behind token risk signals.':'Follow incoming and outgoing transfers for a Solana wallet.'}</p></div>
 {account&&<div className='wallet-controls'><span className='signed-wallet'><ShieldCheck size={14}/>{short(account)}</span><button className='outline-button' onClick={()=>void disconnect()}>Disconnect</button></div>}</header>
 {error&&<div className='workspace-error wallet-error' role='alert'><span>{error}</span><button type='button' className='workspace-icon-button' aria-label='Dismiss error' onClick={()=>setError('')}><X size={16}/></button></div>}
 {account&&access?.admin&&<div className='access-strip'><span><i className='network-dot'/>Admin access</span><span>No scan credits or daily allowance used.</span></div>}
 {account&&!preview&&!access?.admin&&<div className='access-strip'><span><i className='network-dot'/>{access?.tier ? access.tier + ' access' : 'Access'}</span>{access?.remaining!=null && <span>{access.remaining} {access?.holder?'lookups left today':'lookup available'}</span>}<span>{`Refill: ${access?.intervalHours||24} hours`}</span><details><summary>Access policy</summary><p>Your first 3 health checks each day are on us. The Scanner is part of Pro. Wallet research has one non-stacking lookup per 24h, 6h, 1h or 15m. One portfolio screen counts as one lookup.</p>{access?.warnings?.map((w:string)=><p key={w}>{w}</p>)}{access?.nextAt&&time(access.nextAt)&&<p>Next allowance: {time(access.nextAt)}</p>}</details></div>}
 {isPortfolio?<>
 {!account?<section className='workspace-panel workspace-empty'><Wallet size={25}/><h2>Connect a Solana wallet</h2>
 <p>Sign a message to verify the address and load its SOL and token holdings.</p>
 <button className='primary-button' onClick={pickWallet} aria-haspopup='dialog' disabled={!!busy}><Wallet size={16}/>{busy||'Connect wallet'}</button></section>:<>
 <div className='portfolio-metrics'>{holdings?.sol!=null && <div><small>WALLET SOL</small><strong>{num(holdings.sol)}</strong><span>Finalized balance</span></div>}{holdings?.holdings && <div><small>TOKEN POSITIONS</small><strong>{holdings.holdings.length}</strong><span>Nonzero returned mints</span></div>}<div><small>ASSESSMENT COVERAGE</small><strong>{screening.done}<em> / {screening.total}</em></strong><span>{busy||'Latest portfolio session'}</span></div><button className='outline-button' onClick={()=>loadPortfolio(true)} disabled={!!busy}><RefreshCw size={14} className={busy?'spin':''}/>Refresh portfolio</button></div>
 <section className='intel-panel'><div className='intel-panel-title'><h3>Portfolio signals</h3><div className='risk-key'><span className='risk-dot high'/>Elevated<span className='risk-dot watch'/>Watch<span className='risk-dot unknown'/>Unresolved</div></div><div className='table-scroll'><table className='intel-table'><thead><tr><th>Asset / position</th><th>Assessment</th><th>Known wallets</th><th>Top traders</th><th>Evidence</th></tr></thead><tbody>{holdings?.holdings?.map((h:any)=>{const a=assessments[h.mint];return <tr key={h.mint}><td><LookupLink kind='token' address={h.mint} className='token-link'><TokenIcon mint={h.mint} label={a?.symbol||h.mint} size={32}/><span><strong>{a?.symbol||short(h.mint)}</strong><small>{num(h.balance)}{usd(a?.priceUsd==null?null:a.priceUsd*h.balance) ? ' · ' + usd(a.priceUsd*h.balance) : ''}</small></span><ArrowUpRight size={13}/></LookupLink><code>{short(h.mint)}</code></td><td><span className={`risk-label ${a?.level||'unknown'}`}>{a?.label||(screening.total>screening.done?'Screening…':'Not screened')}</span><small>{a?.error||a?.flags?.join(' · ')||a?.coverage||(screening.total>screening.done?'Waiting for source data':'Refresh portfolio to assess')}</small></td><td>{a?.knownWallets?.length?<details><summary>{a.knownWallets.length} indexed roles</summary>{a.knownWallets.map((w:any,i:number)=><div key={i}><LookupLink kind='wallet' address={w.wallet}>{w.role}: {w.identity?.name||short(w.wallet)}</LookupLink><a href={`https://solscan.io/tx/${w.signature}`} target='_blank' rel='noreferrer'>Receipt ↗</a></div>)}</details>:'Unresolved'}</td><td>{a?.topTraders?.length?<details><summary>{a.topTraders.length} observed traders</summary><small>{a.traderRanking}</small>{a.topTraders.map((t:any)=><LookupLink key={t.wallet} kind='wallet' address={t.wallet}>{t.identity?.name||short(t.wallet)} · {t.buys} buys / {t.sells} sells ↗</LookupLink>)}</details>:'No indexed ranking'}</td><td>{a?.sources?.map((s:any)=><span className={`source-tag ${s.available?'available':''}`} key={s.name}>{s.name}: {s.available?'observed':'unavailable'}</span>)}</td></tr>;})}</tbody></table></div>{holdings?.holdings?.length===0&&<div className='empty-intel'>No nonzero supported token positions were returned.</div>}{!holdings&&<div className='empty-intel'>{busy||'Load your portfolio to begin.'}</div>}</section>
 {holdings&&<div className='coverage-note'><strong>{holdings.complete?'Both token programs returned data.':'Partial portfolio — one or more sources failed.'}</strong><p>{holdings.note} Snapshot: {time(holdings.generatedAt)}.</p><p>Colors describe observed risk signals, never a safety rating. Unknown fields remain unresolved; no known cabal is inferred from shared funding alone.</p></div>}</>}
 </>:<>
 <form className='wallet-search' onSubmit={search}><Search size={21}/><input aria-label='Trader name, handle, wallet address or cashtag' value={q} onFocus={()=>setSuggestions(true)} onChange={e=>{setQ(e.target.value);setSuggestions(true);setError('');setMatchedWallet(undefined);}} placeholder='Wallet, @handle or $cashtag' autoCapitalize='none' autoComplete='off' spellCheck={false}/><button className='primary-button' disabled={!!busy||!q.trim()}>{busy||(q.trim().startsWith('$')?'Find mint':'Trace wallet')}<ChevronRight size={16}/></button></form>
 {suggestions && <CashtagResults query={q}/>}
 {suggestions && !q.trim().startsWith('$') && <WalletNameMatches query={q} choices={choices} onDismiss={() => setSuggestions(false)} onChoose={wallet => {
   if (inflight.current) return;
   setQ(wallet.address); setMatchedWallet(wallet); setSuggestions(false); setLive(false); void runExplorer(wallet.address);
 }}/>}
 {matchedWallet && matchedWallet.address !== report?.address && <WalletMatchLabel wallet={matchedWallet}/>}



 {busy&&<div className='research-progress' role='status'><RefreshCw size={18} className='spin'/><div><strong>{busy}{elapsed>0?` · ${elapsed}s`:''}</strong><small>Reading finalized Solana records.</small></div></div>}
 {report&&<>
 <div className='snapshot-banner'><span><Activity size={14}/>{report.generatedAt ? (report.stale || report.cached ? savedAgo(Date.parse(report.generatedAt)) : updatedAgo(Date.parse(report.generatedAt))) : 'Reading this wallet'}</span>
 <div>{report.ticket&&Date.parse(report.ticketExpires)>Date.now()&&<label><input type='checkbox' checked={live} onChange={e=>setLive(e.target.checked)}/>Auto-refresh</label>}
 <button type='button' onClick={()=>{const {ticket,...snapshot}=report;save(snapshot,'POT-wallet-evidence.json');}}><Download size={14}/>Export</button></div></div>
 <section className='wallet-identity'><div className='wallet-avatar'><Wallet size={23}/></div><div><span className='section-caption'>INVESTIGATED WALLET</span><h2>{report.identities?.[report.address]?.name||short(report.address)}</h2><code>{report.address}</code></div><div className='identity-meta'><span>{report.identities?.[report.address]?.requiresConfirmation?'Platform username · person unverified':report.identities?.[report.address]?'Source-reported trader listing':report.attribution?.status==='platform-reported'?'Platform profile available':'Identity unresolved'}</span>{report.attribution?.status==='platform-reported'&&<details><summary>Platform-reported profile</summary><a href={report.attribution.sourceUrl} target='_blank' rel='noreferrer'>View source ↗</a></details>}<small>{report.coverage.indexedTransferRecords?`${report.coverage.indexedTransferRecords} provider-indexed transfers`:`${report.coverage.decoded}/${report.coverage.sampled} sampled transactions decoded`} · {report.coverage.signatures} {report.coverage.statusFilter?'successful signatures returned':'signatures searched'}</small>{report.coverage.failedSkipped>0&&<small>{report.coverage.failedSkipped} failed transactions skipped</small>}{report.identityCoverage&&<small>{report.identityCoverage.matched} named matches · {report.identityCoverage.directoryWallets} public wallet labels</small>}</div></section>
 <section className='intel-panel'><div className='intel-panel-title'><div className='explorer-tabs'>{['Flows','Associations','Transactions','Sources'].map(t=><button key={t} className={tab===t?'active':''} onClick={()=>setTab(t)}>{t}{t==='Associations'&&<b>{report.associations.length}</b>}</button>)}</div><div className='graph-filters'><label>Asset <select value={asset} onChange={e=>{setAsset(e.target.value);setSelected('');}}>{Array.from(new Set(['SOL',...report.flows.map((f:any)=>f.asset)])).map(a=><option key={String(a)} value={String(a)}>{short(String(a))}</option>)}</select></label><label>Min. tx <select value={minCount} onChange={e=>setMinCount(Number(e.target.value))}><option value={1}>1</option><option value={3}>3</option><option value={5}>5</option></select></label></div></div>
 {tab==='Flows'&&<WalletAtlas report={report} onExpand={address=>walletApi('expand',{address,parentTicket:report.ticket})}/>}
 {tab==='Associations'&&<div className='associations'><div className='association-rule'><Network size={21}/><div><h3>Relationships, with receipts.</h3><p>Repeated counterparty: ≥3 distinct transfer transactions. Repeated co-signing: ≥2 signed transactions. Neither establishes common ownership or coordinated trading.</p></div></div><div className='bundle-state'><span className='risk-label unknown'>Bundles unverified</span><p>{report.bundleStatus}</p></div>{report.ticket&&<form className='bundle-form' onSubmit={async e=>{e.preventDefault();setBusy('Checking bundle');setError('');try{setBundleReceipt(await walletApi('bundle',{bundleId,ticket:report.ticket}));}catch(e:any){setError(e.message);}finally{setBusy('');}}}><label htmlFor='bundle-id'>Have a Jito bundle ID? Verify its transaction membership.</label><div><input id='bundle-id' placeholder='64-character bundle ID' value={bundleId} onChange={e=>setBundleId(e.target.value)}/><button className='outline-button' disabled={!!busy||!bundleId}>Verify receipt</button></div><small>Recent Jito history only. No bundle IDs are inferred from transfer timing.</small></form>}{bundleReceipt&&<div className='bundle-state'><span className={`risk-label ${bundleReceipt.verified?'watch':'unknown'}`}>{bundleReceipt.status}</span><div><p>{bundleReceipt.matched.length} sampled transactions matched · {bundleReceipt.confirmation||'status unavailable'}</p><p>{bundleReceipt.limitation}</p><button className='text-button' onClick={()=>save(bundleReceipt,'POT-bundle-receipt.json')}>Export receipt</button></div></div>}{!report.associations.length&&<div className='empty-intel'>No association met the published thresholds in this sample.</div>}{report.associations.map((a:any,i:number)=><details className='association-row' key={i}><summary><span className='association-icon'><Network size={18}/></span><span><strong><LookupLink kind='wallet' address={a.wallet}>{report.identities?.[a.wallet]?.name||short(a.wallet)}</LookupLink></strong><small>{a.kind}</small></span><span className='association-count'>{a.count} transactions</span><span className='source-tag available'>{a.confidence}</span></summary><p>{a.detail}</p><code>{a.wallet}</code><div className='evidence-links'>{a.signatures.map((s:string)=><a key={s} href={`https://solscan.io/tx/${s}`} target='_blank' rel='noreferrer'>{short(s)}<ArrowUpRight size={12}/></a>)}</div><button className='outline-button' onClick={()=>{setSelected(a.wallet);setTab('Transactions');}}>Inspect shared activity</button></details>)}</div>}
 {tab==='Transactions'&&<div className='table-scroll'><table className='intel-table wallet-transfer-table'><thead><tr><th>Direction / amount</th><th>Counterparty</th><th>Time</th><th>Evidence</th></tr></thead><tbody>{transfers.map((t:any)=><tr key={t.id}><td><span className={t.direction==='in'?'in-text':'out-text'}>{t.direction==='in'?<ArrowDownLeft size={13}/>:<ArrowUpRight size={13}/>} {num(t.amount)} <LookupLink kind='token' address={t.asset}>{short(t.asset)}</LookupLink></span></td><td><LookupLink kind='wallet' address={t.counterparty}>{report.identities?.[t.counterparty]?.name||short(t.counterparty)}</LookupLink></td><td>{time(t.time)}</td><td><a href={`https://solscan.io/tx/${t.signature}`} target='_blank' rel='noreferrer'>{short(t.signature)} ↗</a></td></tr>)}</tbody></table>{!transfers.length&&<div className='empty-intel'>No matching parsed transfers in this sample.</div>}{selected&&<button className='outline-button clear-filter' onClick={()=>setSelected('')}>Clear wallet filter</button>}</div>}
 {tab==='Sources'&&<div className='source-details'><h3>Coverage & attribution</h3><p>{report.coverage.signatures} signatures returned, {report.coverage.sampled} sampled, {report.coverage.decoded} decoded, {report.coverage.unavailable} unavailable. Commitment: finalized. Full-history coverage: no.</p>{report.coverage.failedSkipped>0&&<p>{report.coverage.failedSkipped} failed transactions skipped. Searched {time(report.coverage.oldestSearched)} to {time(report.coverage.newestSearched)}.</p>}{report.coverage.unavailableReasons&&Object.keys(report.coverage.unavailableReasons).length>0&&<p>Unresolved reads: {Object.entries(report.coverage.unavailableReasons).map(([reason,count])=>`${reason}: ${count}`).join(' · ')}. The scan does not fill these gaps with assumed transfers.</p>}<p>{report.attribution?.reason||report.attribution?.source} {report.attribution?.collectedAt&&`Collected ${time(report.attribution.collectedAt)}.`}</p><h4>Exact-address launch history</h4>{report.history.length?report.history.map((h:any,i:number)=><a key={i} href={`https://solscan.io/tx/${h.signature}`} target='_blank' rel='noreferrer'>{h.symbol} · {h.role} · {short(h.signature)} ↗</a>):<p>No launch-role records for this exact address in the local index.</p>}</div>}
 </section><div className='coverage-note'>{report.warnings.map((w:string)=><p key={w}>{w}</p>)}{live&&<p>Refresh uses the current 10-minute investigation session, without additional scan credits. It stops at session expiry.</p>}</div></>}
 </>}

 </div>;
}
