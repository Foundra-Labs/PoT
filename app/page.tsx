'use client';

import { recordScreen } from '../lib/proof/browser-activity.mjs';
import { lazy, Suspense, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Check, Wallet, X } from 'lucide-react';
import UniversalSearch from '@/components/universal-search';
import PublishedReceipt from '@/components/published-receipt';
import MintQuickCheck from '@/components/mint-quick-check';
import HomeRankings, { PublicMarket } from '@/components/home-rankings';
import {useHomePreferences} from '@/components/home-settings';
import { listedMover } from '@/lib/proof/home-board-cache';
import { moverWindow, overviewTargetFromSearch } from '@/lib/proof/token-overview.mjs';
import type { SetupNetwork } from '@/lib/proof/newly-bonded';
import { lookupFromSearch } from '@/lib/proof/lookup-links.mjs';
import { accessPaywallCopy, viewGate, viewRequirement } from '@/lib/proof/workspace-gate.mjs';
import { openWalletPicker, ToolbarWallet } from '@/components/wallet-picker';
import { adminAccessProblem } from '@/lib/proof/account-security.mjs';
import { titles, viewOf, hrefFor, type View } from '@/lib/proof/workspace-navigation';

const WalletDirectory = lazy(() => import('@/components/scanner-desk').then(module => ({default: module.WalletDirectory})));
const TokenWatchlist = lazy(() => import('@/components/runner-watch').then(module => ({default: module.TokenWatchlist})));
const TokenScanner = lazy(() => import('@/components/token-scanner'));
const PoolChartPage = lazy(() => import('@/components/pool-chart').then(module => ({default: module.PoolChartPage})));
const DailyDeepScan = lazy(() => import('@/components/daily-deep-scan'));

const InvestigativeTerminal = lazy(() => import('@/components/investigative-terminal'));
const EarlyScanner = lazy(() => import('@/components/early-scanner'));
const LaunchReceipts = lazy(() => import('@/components/launch-receipts'));
const TokenOverview = lazy(() => import('@/components/token-overview'));
const NewlyBonded = lazy(() => import('@/components/newly-bonded'));
const Operations = lazy(() => import('@/components/operations'));
const Methodology = lazy(() => import('@/components/operations').then(module => ({ default: module.Methodology })));
const SavedResearch = lazy(() => import('@/components/saved-research'));
const WalletWorkspace = lazy(() => import('@/components/wallet-workspace'));
const TraderStyles = lazy(() => import('@/components/trader-styles'));
const CreditCheckout = lazy(() => import('@/components/chain-scan'));
const Account = lazy(() => import('@/components/account'));
const Admin = lazy(() => import('@/components/admin'));
const Support = lazy(() => import('@/components/support'));

export default function Home() {
  const preferences=useHomePreferences();
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [address,setAddress]=useState('');
  const [view, setView] = useState<View | null>('home');
  useEffect(()=>{if(view)recordScreen(view);},[view]);
  const viewRef = useRef<View | null>(null);
  const [revision, setRevision] = useState(0);
  const [walletRevision,setWalletRevision]=useState(0);
  const lastSession=useRef<string|null>(null);
  const [toast, setToast] = useState('');
  const [copyValue, setCopyValue] = useState('');
  const [admin, setAdmin] = useState(false);
  const [toolAccess, setToolAccess] = useState({tools:false,charts:false});
  const [signedIn, setSignedIn] = useState<boolean|null>(null);
  const [accountIssue,setAccountIssue]=useState(false);
  const [stagingNotice,setStagingNotice]=useState(false);
  const [accountAttempt,retryAccount]=useState(0);
  const [paidCredits, setPaidCredits] = useState<number | null>(null);
  const copyDialog = useRef<HTMLDialogElement>(null);
  const copyInput = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLElement>(null);

  useEffect(() => {
    let controller: AbortController | null = null, lastCheck = 0;
    const refresh = async (force = false) => {
      if (document.visibilityState !== 'visible' || (!force && Date.now() - lastCheck < 120_000)) return;
      lastCheck = Date.now(); controller?.abort(); controller = new AbortController();
      const current = controller;
      try {
        const response = await fetch('/api/account?summary=1&credits=1&work=1', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]) });
        const result = await response.json().catch(() => null) as { signedIn?: boolean; address?:string; admin?: boolean; paidCredits?: number; tools?: boolean; charts?: boolean; error?: string } | null;
        if (!current.signal.aborted && adminAccessProblem(response.status, result)?.kind === 'staging') { setStagingNotice(true); setAccountIssue(true); return; }
        if (!current.signal.aborted) {
          setStagingNotice(false);
          if(!response.ok || typeof result?.signedIn!=='boolean')throw Error('Account check unavailable');
          const verified=result.signedIn;
          const sessionKey=verified?[result.address,result.tools===true,result.charts===true].join(':'):'guest';
          if(lastSession.current!==null&&lastSession.current!==sessionKey)setWalletRevision(n=>n+1);
          lastSession.current=sessionKey;
          setAccountIssue(false);
          setSignedIn(verified);setAddress(verified ? result.address || '' : '');
          setAdmin(verified && result.admin === true);
          setToolAccess({tools:verified&&result.tools===true,charts:verified&&result.charts===true});
          setPaidCredits(verified && typeof result.paidCredits === 'number' && Number.isSafeInteger(result.paidCredits) && result.paidCredits >= 0 ? result.paidCredits : null);
        }
      } catch { if (!current.signal.aborted) { setStagingNotice(false); if(lastSession.current && lastSession.current!=='guest')setWalletRevision(n=>n+1);lastSession.current=null;setAccountIssue(true); setSignedIn(null); setAddress(''); setAdmin(false); setPaidCredits(null); setToolAccess({tools:false,charts:false}); } }
    };
    const changed = () => { controller?.abort(); lastSession.current=null; lastCheck=0; setWalletRevision(value=>value+1); setAddress('');setAccountIssue(false);setSignedIn(null); setAdmin(false); setPaidCredits(null); setToolAccess({tools:false,charts:false}); void refresh(true); };
    const creditsChanged = () => { void refresh(true); };
    const visible = () => { void refresh(); };
    void refresh(true);
    window.addEventListener('pot-wallet-session-changed', changed);
    window.addEventListener('pot-scan-credits-changed', creditsChanged);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    return () => { controller?.abort(); window.removeEventListener('pot-wallet-session-changed', changed); window.removeEventListener('pot-scan-credits-changed', creditsChanged); document.removeEventListener('visibilitychange', visible); window.removeEventListener('focus', visible); };
  }, [accountAttempt]);

  useEffect(() => {
    const restore = () => {
      const next = viewOf(window.location.search);
      // A second token can use the same view. Recreate its query-bound content on
      // back/forward navigation instead of leaving the previous token mounted.
      // Case navigation restores its own history, including filters and the selected trade.
      if (next !== 'terminal' || viewRef.current !== 'terminal') setRevision(value => value + 1);
      viewRef.current = next;
      setView(next);
    };
    restore();
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(id);
  }, [toast]);

  function go(href: string) {
    if (window.location.pathname + window.location.search === href) return;
    const next = viewOf(new URL(href, window.location.origin).search);
    window.history.pushState({ ...window.history.state, potBackTitle: '' }, '', href);
    if (view === next) setRevision(value => value + 1);
    viewRef.current = next;
    setView(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
    requestAnimationFrame(() => content.current?.focus({ preventScroll: true }));
  }

  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(event.currentTarget.getAttribute('href')!);
  }

  async function copyAddress(address: string) {
    try { await navigator.clipboard.writeText(address); setToast('Address copied.'); }
    catch {
      setCopyValue(address);
      requestAnimationFrame(() => {
        if (copyDialog.current && !copyDialog.current.open) copyDialog.current.showModal();
        copyInput.current?.focus();
        copyInput.current?.select();
      });
    }
  }

  const current: View = view ?? 'home';
  const overviewSearch=current==='overview'&&typeof window!=='undefined'?window.location.search:'';
  const overview=overviewSearch?overviewTargetFromSearch(overviewSearch) as {network:SetupNetwork;mint:string;pool:string}|null:null;
  const overviewQuery=new URLSearchParams(overviewSearch);
  const overviewScan=overviewQuery.get('scan')??undefined;
  const overviewWindow=moverWindow(overviewQuery.get('window'));
  const access = {signedIn: signedIn === true, admin, ...toolAccess};
  const openingSavedCase=current==='terminal'&&typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('saved')==='1';
  const shelfPending=signedIn===null&&(current==='saved'||openingSavedCase);
  const preview = signedIn !== true;
  const requirement = viewRequirement(current);
  const paidTool = requirement === 'pro' || requirement === 'charts';
  const pageLookup = typeof window === 'undefined' ? null : lookupFromSearch(window.location.search);
  const focusMint = pageLookup?.kind === 'token' ? pageLookup.address : overview?.mint || '';
  const checkAccount=()=>{setAccountIssue(false);retryAccount(n=>n+1);};
  const signIn = () => { openWalletPicker(); };
  const resumeAfterSignIn = () => {
    setSignedIn(true);
    const next = new URLSearchParams(window.location.search).get('next') || '';
    if(/^\/admin\?tab=analytics&days=(1|7|30)$/.test(next)){window.location.assign(next);return;}
    if(/^\/setup\/chat\?link=[a-f0-9]{64}\.[a-f0-9-]{36}$/.test(next)){window.location.assign(next);return;}
    if(next==='/setup/research'){window.location.assign(next);return;}
    if(next==='?view=admin'){window.location.assign('/admin');return;}
    if (next.startsWith('?') && next.length <= 1200 && viewOf(next) !== 'account') go('/' + next);
    else go('/');
  };
  const brand = <a className='workspace-brand' href={hrefFor('home')} aria-label='Proof of Touch Home' onClick={follow}>
    <img className='workspace-brand-mark' src='/proof-mark.png' width={36} height={36} alt=''/>
    <strong>Proof of Touch</strong>
  </a>;

  return <div className="workspace-shell research-shell">
    <a href="#workspace-content" className="workspace-skip">Skip to content</a>
    <header className="research-header"><div className="research-bar">
      {brand}
      <UniversalSearch go={go} route={current+':'+revision} focusMint={focusMint}/>
      <nav className="shell-links" aria-label="Primary">
        <a href={hrefFor('market')} onClick={follow} aria-current={current==='market'?'page':undefined}>Scanner</a>
        <a href={hrefFor('credits')} onClick={follow} aria-current={current==='credits'?'page':undefined}>Pricing</a>
      </nav>
      <div className="research-actions">
        {accountIssue ? <button className="research-account" onClick={checkAccount}><Wallet size={15}/>Retry</button> :
          <ToolbarWallet signedIn={signedIn===true} address={address} admin={admin} onSignedIn={resumeAfterSignIn}/>}
      </div>
    </div></header>
    <main id="workspace-content" className="workspace-main" data-workspace={current} ref={content} tabIndex={-1}>
      <div className="workspace-content" key={current + ':' + revision}>
        <Suspense fallback={<p className='workspace-muted' role='status'>Opening workspace…</p>}>
        {view === 'home' && <><MintQuickCheck/><details open={discoveryOpen} onToggle={event => setDiscoveryOpen(event.currentTarget.open)}>
          <summary>Browse Solana rankings and findings</summary>
          {discoveryOpen && <HomeRankings auto={preferences.auto} follow={follow}/>}
        </details></>}
        {view === 'account' && <Account paidCredits={paidCredits} onSignedIn={resumeAfterSignIn}/>}
        {view==='admin'&&(typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('tools')==='wallet'?<Admin key={walletRevision}/>:<a className='primary-button' href='/admin'>Open Admin panel</a>)}
        {view && view !== 'home' && view !== 'account' && view !== 'admin' && (!viewGate(view,access) ? (accountIssue ? <section className='workspace-panel workspace-block'><h1>{titles[view]}</h1><p role="status">{stagingNotice ? 'Staging sign-in expired, reload to sign in again' : 'Your wallet session could not be checked.'}</p>{stagingNotice ? <button className='outline-button' type="button" onClick={() => window.location.reload()}>Reload to sign in again</button> : <button className='outline-button' type="button" onClick={checkAccount}>Retry account check</button>}</section> : signedIn === null ? <p className='workspace-muted' role='status'>Checking access…</p> : preview && paidTool ?
          <section className='workspace-panel workspace-block workspace-preview-gate'><h1>{titles[view]}</h1>
            <p>{requirement==='charts'?'Chart access is a paid pass. Sign in with a wallet that has it, or review plans.':'Pro is required. Sign in with a wallet that has an active pass, or review plans.'}</p>
            <button type='button' className='primary-button' onClick={signIn}><Wallet size={17} aria-hidden='true'/>Sign in with wallet</button>
            <a className='outline-button' href={hrefFor('credits')} onClick={follow}>See plans</a>
          </section> : preview ?
          <section className='workspace-panel workspace-block workspace-preview-gate'><h1>{titles[view]}</h1>
            <p>Sign in with your Solana wallet to open this tool.</p>
            <button type='button' className='primary-button' onClick={signIn}><Wallet size={17} aria-hidden='true'/>Sign in with wallet</button>
          </section> :
          <section className='workspace-panel workspace-block workspace-preview-gate'><h1>{titles[view]}</h1>
            <p>{accessPaywallCopy(view)}</p>
            <a className='primary-button' href={hrefFor('credits')} onClick={follow}>See access options</a>
          </section>) : <>
        {view === 'overview' && (overview?<TokenOverview key={[walletRevision,address,access.tools,access.charts].join(':')} target={overview} initialWindow={overviewWindow} preview={listedMover(overview,overviewWindow??'h24')} scanId={overviewScan} signedIn={signedIn===true} copyAddress={copyAddress}/>:
          <section className='workspace-panel workspace-block'><h1>Token overview</h1><p>This link does not identify a valid token and pool.</p><a className='outline-button' href={hrefFor('home')} onClick={follow}>Back to Home</a></section>)}
        {view==='rankings'&&<HomeRankings auto={preferences.auto} follow={follow} rankingsOnly/>}
        {view==='receipt'&&<PublishedReceipt proof={new URLSearchParams(window.location.search).get('proof')} mint={new URLSearchParams(window.location.search).get('mint')||''} follow={follow} copy={copyAddress}/>}
        {view === 'tokens' && <CreditCheckout copyAddress={copyAddress}/>}
        {view === 'market' && (access.tools ? <TokenScanner copyAddress={copyAddress}/> : <PublicMarket auto={preferences.auto} follow={follow}/>)}
        {view === 'early' && <EarlyScanner/>}
        {(view === 'kols' || view === 'deployers') && <WalletDirectory view={view}/>}
        {view === 'runners' && <TokenWatchlist copyAddress={copyAddress}/>}
        {view === 'daily' && <DailyDeepScan/>}
        {view === 'terminal' && !shelfPending && <InvestigativeTerminal key={walletRevision+':'+(openingSavedCase?address+':'+access.tools:'live')} accountAddress={address} fundingAccess={signedIn===null?'checking':!access.signedIn?'signin':access.tools?'allowed':'pass'} signIn={signIn} copyAddress={copyAddress} openWallet={wallet => go('/?view=explorer&wallet=' + encodeURIComponent(wallet))}/>}
        {view === 'bonded' && <NewlyBonded copyAddress={copyAddress}/>}
        {(view === 'portfolio' || view === 'explorer') && <WalletWorkspace mode={view}/>}
        {view === 'saved' && !shelfPending && <SavedResearch address={address} full={access.tools}/>}
        {shelfPending&&<p role='status'>{accountIssue?<><button className='outline-button' onClick={checkAccount}>Retry account check</button> to open saved cases.</>:'Opening saved cases…'}</p>}
        {view === 'launch' && <LaunchReceipts copyAddress={copyAddress}/>}
        {view === 'operations' && <Operations/>}
        {view === 'method' && <Methodology/>}
        {view === 'chart' && <PoolChartPage/>}
        {view === 'styles' && <TraderStyles/>}
        {view === 'credits' && <CreditCheckout checkoutOnly/>}
        {view === 'support' && <Support/>}
        </>)}
        </Suspense>
      </div>
    </main>
    {preferences.desktop && <button className="restore-layout" onClick={()=>preferences.changeDesktop(false)}>Use responsive view</button>}
    <dialog ref={copyDialog} className='workspace-menu workspace-copy' aria-labelledby='workspace-copy-title'
      onClose={() => setCopyValue('')}>
      <div>
        <header><h2 id='workspace-copy-title'>Copy address</h2>
          <button type='button' className='workspace-icon-button' aria-label='Close copy dialog' onClick={() => copyDialog.current?.close()}><X size={20}/></button>
        </header>
        <p>Copy the selected address.</p>
        <input ref={copyInput} aria-label='Full address' readOnly value={copyValue} onFocus={event => event.currentTarget.select()}/>
      </div>
    </dialog>
    {!!toast && <div className='workspace-toast' role='status'><Check size={16}/>{toast}
      <button type='button' aria-label='Dismiss message' onClick={() => setToast('')}><X size={16}/></button></div>}
  </div>;
}
