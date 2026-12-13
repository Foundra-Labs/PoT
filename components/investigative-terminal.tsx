'use client';
import { lookupLink,poolLookupInput } from '../lib/proof/lookup-input.mjs';
import { scanProblem } from '../lib/proof/scan-attempt.mjs';
import { beginScanAttempt,recordAction } from '../lib/proof/browser-activity.mjs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowDownLeft, ArrowRight, ArrowUpRight, Bookmark, Copy, Download, Activity, FileText, GitBranch, Layers3, Loader2, Network, RefreshCw, Search, Wallet, X } from 'lucide-react';
import { deepLaunchBuyerCoverage, tokenScanBuyerCoverage } from '@/lib/proof/buyer-coverage.mjs';
import TokenIcon from './token-icon';
import DexTokenDetails from './dex-token-details';
import { WalletStyle } from './trader-styles';
import CashtagResults from './cashtag-results';
import WalletAtlas from './wallet-atlas';
import WalletNameMatches, { WalletMatchLabel, type PublishedWallet, type WalletChoices } from './wallet-name-matches';
import LookupLink, { type LookupTarget } from './lookup-link';
import TradeBoard from './trade-board';
import TradeTimeline from './trade-timeline';
import TokenMovements from './token-movements';
import TokenTrail from './token-trail';
import DeepLaunchPanel from './deep-launch-panel';
import Buying from './buy-signals';
import WalletFlowSummary from './wallet-flow-summary';
import ExitTrails, { type ExitTrailRoute } from './exit-trails';
import TrailReceipt from './trail-receipt';
import { lookupFromSearch, lookupHref, shouldReviewLookup } from '@/lib/proof/lookup-links.mjs';
import { ActivityPatternPanel, CaseFiltersPanel, XPostAnalytics, type CaseFilters } from './case-signals';
import { ACTIONS, activityPatterns, filteredCase } from '@/lib/proof/case-signals.mjs';
import { paymentsAfterSale } from '@/lib/proof/terminal.mjs';
import { presentFinding, presentPattern } from '@/lib/proof/cited-claim.mjs';
import { ClaimLine } from './cited-claim';
import { exitTrailView } from '@/lib/proof/exit-trails.mjs';
import { readTerminalCases, caseShelf, reopenDeviceCase } from '@/lib/proof/saved-research';
import MarketStrip from './market-strip';
import {receipts,receiptHref} from '@/lib/proof/published-receipts';
import { tokenImageAddress } from '@/lib/proof/token-metadata';
import { APP_VERSION } from '@/lib/proof/build-info.mjs';
import { buildInvestigationReport, renderInvestigationHtml, renderInvestigationMarkdown } from '@/lib/proof/investigation-report.mjs';
import InvestigationReportPanel from './investigation-report-panel';
import TokenHealth from './token-health';
import { publicError } from '@/lib/proof/public-error.mjs';
import { savedAgo, updatedAgo } from '@/lib/proof/refresh-age.mjs';
import { lookupCooldownWait } from '@/lib/proof/lookup-cooldown.mjs';

const short = (address: string) => address?.length > 16 ? address.slice(0, 5) + '…' + address.slice(-4) : address || '';
const amount = (number: number | null) => {
  if (number == null) return '';
  const magnitude = Math.abs(number);
  const notation = magnitude >= 100000 ? 'compact' : magnitude > 0 && magnitude < .0001 ? 'scientific' : 'standard';
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 4, notation }).format(number);
};
const stamp = (value: string | null) => value ? new Date(value).toLocaleString() : '';
const label = (event: any) => ({ buy: 'Entry', sell: 'Exit', receive: 'Received', send: 'Sent' }[event.side as 'buy'] || 'Movement');
const caseSections = [
  { label: 'Overview', tabs: ['Brief'] },
  { label: 'Movements', tabs: ['Funds', 'Entries & exits', 'Exit trails'] },
  { label: 'Signals', tabs: ['Patterns', 'Cohorts', 'X Posts'] },
  { label: 'Evidence', tabs: ['Evidence'] },
];
const tabLabels: Record<string,string> = { 'Entries & exits': 'Trades', 'Exit trails': 'Recipient sales', 'Funds': 'Wallet Atlas' };

const checkingExits = 'Checking recipient activity';
const defaultFilters = (): CaseFilters => ({ enabled: [...ACTIONS], ignored: [], mint: 'all' });
const preferenceKey = (report: any) => 'pot-case-view:' + report.kind + ':' + report.address + (report.historical ? ':historical' : '');

async function post(path: string, body: unknown) {
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data: any = await response.json().catch(() => null);
  if (response.status === 401 && data?.error === 'staging_session_expired') {
    throw Object.assign(Error('Staging sign-in expired, reload to sign in again'), { status: 401 });
  }
  if (!response.ok || !data) throw Object.assign(Error(data?.error || 'Investigation unavailable. Try again shortly.'), { status: response.status, choices: data?.choices });
  return data;
}

export default function InvestigativeTerminal({ openWallet, copyAddress, fundingAccess, signIn, accountAddress='' }: {
  openWallet: (wallet: string) => void;
  accountAddress?:string;
  fundingAccess?: 'checking'|'signin'|'pass'|'allowed'; signIn?:()=>void;
  copyAddress: (address: string) => Promise<void>;
}) {
  const shelf=caseShelf(accountAddress,fundingAccess==='allowed');
  const [kind, setKind] = useState<'wallet' | 'token'>('token');
  const [query, setQuery] = useState('');
  const [sourceReport, setReport] = useState<any>(null);
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  const [exitError, setExitError] = useState('');
  const [directAddress, setDirectAddress] = useState('');
  const [tab, setTab] = useState('Brief'), [selected, setSelected] = useState('');
  const [filters, setFilters] = useState<CaseFilters>(defaultFilters), [posts, setPosts] = useState<any[]>([]);
  const [xEvidence, setXEvidence] = useState<any>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportView, setReportView] = useState<any>(null);
  const reportRequest = useRef(0);
  const [positionLimit, setPositionLimit] = useState(12);
  const [mapAsset, setMapAsset] = useState<string>();
  const activeCase = useRef('');
  const caseHeading = useRef<HTMLDivElement>(null);
  const caseNavigation = useRef<HTMLDivElement>(null);
  const positionDetail = useRef<HTMLElement>(null);
  const report = useMemo(() => sourceReport ? filteredCase(sourceReport, filters) : null, [sourceReport, filters]);
  const atlasFlow = useMemo(() => sourceReport?.flow && filters.mint !== 'all'
    ? filteredCase(sourceReport,{...filters,mint:'all'}).flow : report?.flow, [sourceReport,report,filters]);
  const exitRoutes = useMemo<ExitTrailRoute[]>(() => exitTrailView(sourceReport?.exitTransfers || [], sourceReport?.exitTrail, filters), [sourceReport, filters]);
  const shown = (_name: string) => true;
  const recentPattern = useMemo(() => report && shown('Brief') ? activityPatterns(report.events, {
    posts: posts.map(row => row.post), cohorts: report.cohorts,
    funding: report.funding?.groups, positions: report.positions,
  })[0] : null, [report, tab, posts]);
  const [suggest, setSuggest] = useState(false);
  const [choices, setChoices] = useState<WalletChoices>();
  const [matchedWallet, setMatchedWallet] = useState<PublishedWallet>();
  const [bundleId, setBundleId] = useState(''), [note, setNote] = useState(''), [message, setMessage] = useState('');
  const [savedView, setSavedView] = useState(false);
  const running = useRef(false), navigation = useRef(0);
  const previous = useRef(new Map<string, { report: any; tab: string; selected: string; filters: CaseFilters; posts: any[]; xEvidence: any; note: string; bundleId: string; positionLimit: number; mapAsset?: string; saved: boolean }>());
  const [backTitle, setBackTitle] = useState('');
  const [lookupOpen, setLookupOpen] = useState(false);

  function remember() {
    const href = sourceReport && lookupHref(sourceReport);
    if (!href) return;
    const key = href + (savedView ? '&snapshot=' + encodeURIComponent(sourceReport.id) : '');
    previous.current.delete(key);
    previous.current.set(key, { report: sourceReport, tab, selected, filters, posts, xEvidence, note, bundleId, positionLimit, mapAsset, saved: savedView });
    if (previous.current.size > 12) previous.current.delete(previous.current.keys().next().value!);
  }
  useEffect(() => {
    const restore = () => {
      const target = lookupFromSearch(window.location.search);
      remember();
      navigation.current++;
      running.current = false;
      setBusy(''); setError(''); setMatchedWallet(undefined); setSuggest(false);
      setBackTitle(window.history.state?.potBackTitle || '');
      if (!target) { setReport(null); setQuery(''); activeCase.current = ''; openPoolLink(); return; }
      const params = new URLSearchParams(window.location.search);
      const saved = params.get('saved') === '1';
      if (shouldReviewLookup(window.location.search)) { openInitial(target, saved, true); return; }
      const frame = previous.current.get(lookupHref(target)! + (saved ? '&snapshot=' + encodeURIComponent(params.get('snapshot') || '') : ''));
      if (!frame || frame.saved !== saved) { openInitial(target, saved); return; }
      show(frame.report, 'keep', '', saved);
      setTab(frame.tab); setSelected(frame.selected); setFilters(frame.filters); setPosts(frame.posts); setXEvidence(frame.xEvidence ?? null);
      setNote(frame.note); setBundleId(frame.bundleId); setPositionLimit(frame.positionLimit); setMapAsset(frame.mapAsset);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const detect = params.get('detect') || '';
    const typed = params.get('q') || '';
    const target = lookupFromSearch(window.location.search);
    if (target) openInitial(target, params.get('saved') === '1', shouldReviewLookup(window.location.search));
    else if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(detect)) {
      void fetch('/api/address-kind?address=' + detect, { cache: 'no-store' }).then(async response => {
        const data = await response.json().catch(() => null) as { kind?: string; address?: string; message?: string } | null;
        if ((data?.kind === 'token' || data?.kind === 'wallet') && data.address) {
          window.history.replaceState(window.history.state, '', '/?case=' + data.kind + '&address=' + data.address);
          void scan(data.kind === 'wallet' ? 'wallet' : 'token', data.address, undefined, 'link');
        } else setError(data?.message || 'This address could not be classified. Paste it again or open Scanner.');
      }).catch(() => setError('This address could not be classified. Paste it again or open Scanner.'));
    } else if (typed) { setQuery(typed); setSuggest(true); setKind(typed.startsWith('@') ? 'wallet' : 'token'); }
    else openPoolLink();
    return () => { navigation.current++; running.current = false; };
  }, []);

  function openPoolLink(){
    const link=poolLookupInput(window.location.search);
    if(link){setKind('token');setQuery(link);void scan('token',link,undefined,'link');}
  }
  function openInitial(target: LookupTarget, saved: boolean, review = false) {
    setKind(target.kind);
    setQuery(target.address);
    if (review) {
      setReport(null); setSavedView(false); setDirectAddress(''); activeCase.current = '';
      return;
    }
    if (!saved) { void scan(target.kind, target.address, undefined, 'link'); return; }
    const params=new URLSearchParams(window.location.search);
    const snapshot=reopenDeviceCase(shelf,target,params.get('snapshot'),params.get('shelf'));
    if (snapshot) { show(snapshot, 'keep', '', true); if (snapshot.historical) setTab('Exit trails'); }
    else { setReport(null); setError('This saved case is unavailable on this device. Run an investigation to load it again.'); }
  }

  function show(next: any, mode: 'replace' | 'push' | 'keep' = 'replace', parent = '', archived = false) {
    const requested = mode !== 'push' && next.kind === 'wallet' ? new URLSearchParams(window.location.search).get('trail') : null;
    const trail = requested === 'exit' || requested === 'atlas' ? requested : null;
    const base = lookupHref(next);
    const href = base && trail ? base+'&trail='+trail : base;
    if (href && mode !== 'keep') {
      const state = { ...window.history.state, potBackTitle: mode === 'push' ? parent : window.history.state?.potBackTitle || '' };
      if (mode === 'push') window.history.pushState(state, '', href);
      else window.history.replaceState(state, '', href);
      setBackTitle(state.potBackTitle);
    }
    setDirectAddress('');
    setKind(next.kind);
    setSavedView(archived);
    setQuery(next.kind === 'wallet' && !next.historical && next.title !== 'Wallet case' ? next.title : next.address);
    activeCase.current = preferenceKey(next);
    let view: any = null;
    try { view = JSON.parse(localStorage.getItem(activeCase.current) || 'null'); } catch {}
    setFilters((!archived && view?.filters) || next.filters || defaultFilters());
    setPosts((!archived && view?.posts) || next.posts || []);
    setXEvidence(next.xEvidence ?? null);
    setLookupOpen(false); setReport(next); reportRequest.current += 1; setReportView(null); setTab(trail === 'exit' ? 'Exit trails' : trail === 'atlas' ? 'Funds' : 'Brief'); setPositionLimit(12); setSelected(next.positions[0]?.id || '');
    setMapAsset(undefined);
    if (mode !== 'keep') requestAnimationFrame(() => (next.kind === 'token' ? document.querySelector('.health-hero') : caseHeading.current)?.scrollIntoView({ block: 'start' }));
    setNote(next.note || ''); setMessage(''); setBundleId(''); setExitError('');
  }
  async function scan(mode = kind, input = query, chosen?: PublishedWallet, entry='lookup') {
    if (running.current || !input.trim()) return;
    const link=lookupLink(input.trim());
    if(link?.type==='pool'||link?.type==='mint')mode='token';
    if(link?.type==='profile')mode='wallet';
    setKind(mode);
    const run = navigation.current;
    running.current = true;
    setBusy(mode === 'wallet' ? 'Looking up wallet' : 'Reading early and recent token history');
    setError(''); setDirectAddress(''); setSuggest(false); setMatchedWallet(chosen);
    const finish=beginScanAttempt(mode,entry);
    let resolvedAddress = '';
    let hold = false;
    try {
      const resolved = chosen ? { address: chosen.address, identity: chosen } :
        await post('/api/wallet', { action: 'resolve', query: input, kind: mode });
      if (run !== navigation.current) return;
      if (mode === 'wallet') { setMatchedWallet(resolved.identity); setBusy('Reading wallet activity'); }
      resolvedAddress = resolved.address;
      const result = await post('/api/terminal', { action: 'scan', kind: mode, address: resolved.address });
      if (run === navigation.current) { show(result); finish('complete'); recordAction('terminal',mode==='wallet'?'walletScan':'tokenScan'); }
    } catch (e: any) {
      if (run === navigation.current) {
        const message = publicError(e);
        const wait = entry === 'cooldown-retry' ? 0 : lookupCooldownWait(message);
        if (wait) {
          hold = true;
          window.setTimeout(() => {
            if (run !== navigation.current) return;
            running.current = false;
            void scan(mode, input, chosen, 'cooldown-retry');
          }, wait);
          return;
        }
        finish(scanProblem(e,resolvedAddress?'report':'resolve'));
        setError(message);
        if (mode === 'wallet' && e.status === 503 && resolvedAddress) setDirectAddress(resolvedAddress);
        if (mode === 'wallet' && e.status === 409) {
          if (Array.isArray(e.choices)) setChoices({ query: input, records: e.choices });
          setSuggest(true);
        }
      }
    }
    finally { if (!hold && run === navigation.current) { running.current = false; setBusy(''); } }
  }
  async function openDirectWallet() {
    if (!directAddress || running.current) return;
    const run = navigation.current;
    running.current = true;
    const finish=beginScanAttempt('wallet','fallback');
    setBusy('Reading finalized transactions from Solana');
    setError('');
    try {
      const { readBrowserWallet } = await import('@/lib/proof/browser-wallet');
      const next = await readBrowserWallet(directAddress);
      if (run === navigation.current) { show(next); setTab('Exit trails'); finish('complete'); recordAction('terminal','walletScan'); }
    } catch (e) {
      if (run === navigation.current) { finish(scanProblem(e)); setError(publicError(e, 'The public Solana endpoint did not return a wallet history.')); }
    } finally {
      if (run === navigation.current) { running.current = false; setBusy(''); }
    }
  }

  async function enrich(action: 'funding' | 'bundle' | 'exit-trails', routeId?: string, transferSignature?: string) {
    const direct = action === 'exit-trails' && sourceReport?.browserWallet && !savedView && routeId && transferSignature;
    if (running.current || (!report?.ticket && !direct)) return;
    const run = navigation.current;
    running.current = true;
    setError(''); setExitError('');
    setBusy({ funding: 'Reading pre-entry funding', bundle: 'Checking bundle receipt', 'exit-trails': checkingExits }[action]);
    try {
      const result = direct
        ? await (await import('@/lib/proof/browser-wallet')).checkBrowserTransfer(sourceReport, routeId!, transferSignature!)
        : await post('/api/terminal', { action, ticket: report.ticket, bundleId, routeId, transferSignature });
      if (run === navigation.current) setReport(result);
    }
    catch (e: any) { if (run === navigation.current) (action === 'exit-trails' ? setExitError : setError)(publicError(e)); }
    finally { if (run === navigation.current) { running.current = false; setBusy(''); } }
  }
  async function followLookup(target: LookupTarget) {
    const href = lookupHref(target);
    if (!href || running.current || href === lookupHref(sourceReport)) return;
    const run = navigation.current;
    const finish=beginScanAttempt(target.kind,'related');
    running.current = true; setBusy('Opening ' + target.kind + ' lookup'); setError('');
    try {
      let next;
      if (sourceReport.ticket) {
        try { next = await post('/api/terminal', { ...target, action: 'drill', ticket: sourceReport.ticket }); }
        catch (e: any) { if (![404, 409, 410].includes(e.status)) throw e; }
      }
      if (!next) next = await post('/api/terminal', { ...target, action: 'scan' });
      if (run === navigation.current) { remember(); show(next, 'push', sourceReport.title); finish('complete'); recordAction('terminal',target.kind==='wallet'?'walletScan':'tokenScan'); }
    } catch (e: any) { if (run === navigation.current) { finish(scanProblem(e)); setError(publicError(e)); } }
    finally { if (run === navigation.current) { running.current = false; setBusy(''); } }
  }
  function updateView(nextFilters: CaseFilters, nextPosts = posts) {
    const key = preferenceKey(sourceReport);
    if (activeCase.current === key) { setFilters(nextFilters); setPosts(nextPosts); }
    try { localStorage.setItem(key, JSON.stringify({ filters: nextFilters, posts: nextPosts })); } catch {}
  }
  function ignore(signature: string) {
    if (filters.ignored.includes(signature) || filters.ignored.length >= 120) return;
    updateView({ ...filters, ignored: [...filters.ignored, signature] });
  }
  function openSection(section: string, position?: string) {
    if (position) setSelected(position);
    setTab(section);
    const ids: Record<string, string> = { Brief: 'verdict', 'X Posts': 'social', Funds: 'holders', 'Entries & exits': 'buyers', Patterns: 'buyers', Cohorts: 'buyers', 'Exit trails': 'buyers', Evidence: 'verdict' };
    requestAnimationFrame(() => {
      const target = position ? positionDetail.current : document.getElementById(ids[section] || '');
      target?.scrollIntoView({ block: 'start' });
    });
  }
  function evidenceSnapshot() {
    const { ticket, ...snapshot } = sourceReport;
    const events = Array.isArray(snapshot.events) ? snapshot.events : [];
    const times = events.map((event: { time?: string }) => Date.parse(event?.time || '')).filter((time: number) => Number.isFinite(time));
    const observedBuyers = new Set(events.filter((event: { side?: string; wallet?: string }) => event?.side === 'buy' && event.wallet).map((event: { wallet?: string }) => event.wallet)).size;
    const buyerCoverage = snapshot.kind === 'token' ? tokenScanBuyerCoverage({
      decoded: snapshot.coverage?.decoded, window: snapshot.coverage?.window, generatedAt: snapshot.generatedAt,
      eventStart: times.length ? Math.min(...times) : null, eventEnd: times.length ? Math.max(...times) : null,
      warnings: snapshot.warnings, observedBuyers,
    }) : null;
    const depth = snapshot.depth ? { ...snapshot.depth, buyerCoverage: snapshot.depth.buyerCoverage ?? deepLaunchBuyerCoverage(snapshot.depth) } : snapshot.depth;
    const claims = Array.isArray(snapshot.findings) ? snapshot.findings.map((finding: Parameters<typeof presentFinding>[0]) => presentFinding(finding, events)) : [];
    return { ...snapshot, ...(depth ? { depth } : {}), ...(buyerCoverage ? { buyerCoverage } : {}), claims, note, filters, posts, ...(xEvidence ? { xEvidence } : {}) };
  }
  function save() {
    try {
      const prior = readTerminalCases(shelf.primary).filter(row => row.address !== report.address || row.kind !== report.kind || Boolean(row.historical) !== Boolean(report.historical));
      const next = [evidenceSnapshot(), ...prior].slice(0, 6);
      localStorage.setItem(shelf.primary, JSON.stringify(next)); setMessage('Saved to this device.');
    } catch { setError('Browser storage is unavailable. Export the case to keep a copy.'); }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(evidenceSnapshot(), null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'POT-case-' + report.address.slice(0, 8) + '.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function browserReport(notice: string) {
    return buildInvestigationReport({
      case: evidenceSnapshot(),
      provenance: { appVersion: APP_VERSION, commit: 'unrecorded', generatedAt: new Date().toISOString() },
    }).then(body => ({
      contentHash: body.contentHash, markdown: renderInvestigationMarkdown(body, null), html: renderInvestigationHtml(body, null),
      document: body, anchor: null, narrative: body.narrative, notice,
    }));
  }
  async function copyReport(includeNarrative = false) {
    if (sourceReport?.kind !== 'token' || reportBusy) return;
    const request = reportRequest.current + 1;
    reportRequest.current = request;
    setReportBusy(true); setError('');
    try {
      let view;
      if (sourceReport.ticket && !sourceReport.historical) {
        try {
          view = { ...await post('/api/terminal', { action: 'investigation-report', ticket: sourceReport.ticket, includeNarrative }), notice: '' };
        } catch (cause: any) {
          view = await browserReport(cause?.message || 'The evidence log was not updated. This copy was built in the browser.');
        }
      } else view = await browserReport('This saved case was built in the browser and was not appended to the evidence log.');
      if (request !== reportRequest.current) return;
      try { await navigator.clipboard.writeText(view.markdown); setMessage('Investigation report copied.'); }
      catch { setMessage('Investigation report ready to copy.'); }
      setReportView(view);
    } catch (cause: any) { if (request === reportRequest.current) setError(publicError(cause, 'The investigation report could not be prepared.')); }
    finally { if (request === reportRequest.current) setReportBusy(false); }
  }
  const name = (wallet: string) => report?.identities?.[wallet]?.name || report?.exitTrail?.identities?.[wallet]?.name || short(wallet);
  const token = (mint: string) => {
    const { name, symbol } = report?.metadata?.[mint] || {};
    return name && symbol && name !== symbol ? `${name} (${symbol})` : name || symbol || short(mint);
  };
  const positions = report?.positions || [];
  const tradedPositions = positions.filter((row: any) => row.buys || row.sells);
  const assets = [...new Set([
    ...(sourceReport?.tokenTransfers || []).map((row: any) => row.mint),
    ...(sourceReport?.positions || []).map((row: any) => row.mint),
    ...(sourceReport?.flow?.flows || []).map((row: any) => row.asset),
    ...(sourceReport?.exitTransfers || []).map((row: any) => row.mint),
    ...(sourceReport?.exitTrail?.routes || []).map((row: any) => row.mint),
  ])] as string[];
  const exitMatches = exitRoutes.filter(route => route.sales.length).length;
  const events = report?.events || [];
  const hasFlow = Boolean(report?.flow?.flows?.length);
  const tradeWindows = new Set(sourceReport?.events.filter((row: any) => row.side === 'buy' || row.side === 'sell').map((row: any) => row.window || 'recent'));
  const hasTimedTrades = sourceReport?.events.some((row: any) => (row.side === 'buy' || row.side === 'sell') && Number.isFinite(Date.parse(row.time)));
  const focus = tradedPositions.find((row: any) => row.id === selected) || tradedPositions[0];
  const onward = paymentsAfterSale(report?.flow?.transfers || [], focus?.lastSell);
  const groups = report?.cohorts || [];
  const receipt = (signature: string, text = 'Transaction') => <a href={'https://solscan.io/tx/' + signature} target='_blank' rel='noreferrer'>{text}<ArrowUpRight size={12}/></a>;
  const walletLink = (address: string) => <LookupLink kind='wallet' address={address} disabled={report?.kind === 'wallet' && report.address === address} onOpen={followLookup}>{name(address)}</LookupLink>;
  const tokenLink = (address: string) => <LookupLink kind='token' address={address} disabled={report?.kind === 'token' && report.address === address} onOpen={followLookup}><TokenIcon url={report?.metadata?.[address]?.iconUrl} mint={address} label={token(address)}/>{token(address)}</LookupLink>;
  const showLookup = !report || lookupOpen;
  const enteredMint = !report && kind === 'token' ? tokenImageAddress('solana', query.trim()) : undefined;

  return <div className='terminal'>
    <header className="workspace-heading research-case-heading"><div><h1>{report?.kind==='token' ? 'Token investigation' : report ? 'Investigation' : 'Investigate a wallet or token'}</h1>
      {!report && <p>Paste a mint, wallet, or X handle. Trace transfers, check recipient sales, and inspect the transaction receipts.</p>}</div>
    </header>
    {backTitle && <button className='outline-button lookup-back' onClick={() => window.history.back()}><ArrowLeft size={15}/>Back to {backTitle}</button>}
    {showLookup && suggest && <CashtagResults query={query} focusMint={report?.kind==='token'?report.address:undefined} focusSymbol={report?.kind==='token'?report.metadata?.[report.address]?.symbol:undefined} focusName={report?.kind==='token'?report.metadata?.[report.address]?.name:undefined}/>}
    {showLookup && suggest && !query.trim().startsWith('$') && kind === 'wallet' && <WalletNameMatches query={query} choices={choices} onDismiss={() => setSuggest(false)}
      onChoose={wallet => { setQuery(wallet.address); void scan('wallet', wallet.address, wallet); }}/>}
    {kind === 'wallet' && matchedWallet && report?.address !== matchedWallet.address && <WalletMatchLabel wallet={matchedWallet}/>}
    {kind==='token' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(query.trim()) && <>
      <h2 id="verdict" className="case-section-title">Verdict</h2>
      <TokenHealth mint={query.trim()}/>
    </>}
    {error && !(kind === 'token' && error.startsWith('Saved investigation storage')) && <div className='term-alert' role='alert'>{error}<button onClick={() => setError('')} aria-label='Dismiss error'><X size={15}/></button></div>}
    {directAddress && !busy && error && <section className='term-panel'>
      <h3>Read this wallet directly</h3>
      <p className='term-muted'>Your browser can request a recent transaction sample for <code>{short(directAddress)}</code> through PublicNode’s public Solana endpoint.</p>
      <button type='button' className='outline-button' onClick={() => void openDirectWallet()}>Read from Solana</button>
    </section>}
    {busy && <div className='term-progress' role='status'><Loader2 size={17} className='spin'/><strong>{busy}…</strong></div>}
    {report && <>
      <div className='term-case-strip'><span>{report.generatedAt ? (report.historical || savedView ? savedAgo(Date.parse(report.generatedAt)) : updatedAgo(Date.parse(report.generatedAt))) : 'Reading this case'}</span><div>
        <button type='button' title='Refresh case' aria-label='Refresh case' disabled={!!busy} onClick={() => void scan(report.kind, report.address)}><RefreshCw size={15}/></button>
        <button type='button' onClick={save} disabled={fundingAccess==='checking'}><Bookmark size={15}/>Save</button><button type='button' onClick={download} title="Download the full case, including notes, as JSON"><Download size={15}/>Export JSON</button>
        {report.kind === 'token' && <button type='button' onClick={() => void copyReport(false)} disabled={!!busy || reportBusy}><FileText size={15}/>{reportBusy ? 'Preparing report…' : 'Copy report'}</button>}
      </div></div>
      {report.kind === 'token' && reportView && <InvestigationReportPanel
        markdown={reportView.markdown} html={reportView.html} contentHash={reportView.contentHash}
        anchor={reportView.anchor} narrative={reportView.narrative} notice={reportView.notice}
        filename={'POT-report-' + report.address.slice(0, 8)}
        onCopy={() => { void navigator.clipboard.writeText(reportView.markdown).then(() => setMessage('Investigation report copied.')).catch(() => setMessage('Copy the report from the preview.')); }}
        onNarrative={() => void copyReport(true)} narrativeBusy={reportBusy}/>}
      <div className='term-case-head' ref={caseHeading}>
        <div className='term-case-identity'>
          <h2>{report.kind === 'token' ? <><TokenIcon url={report.metadata?.[report.address]?.iconUrl} mint={report.address} label={report.title} size={42}/>{report.title}{report.metadata?.[report.address]?.symbol && <small className="case-symbol">{' $'+report.metadata[report.address].symbol.replace(/^\$+/,'')}</small>}</> : report.title}</h2>
          <div className='term-case-address'>
            <code>{report.address}</code>
            <button type='button' aria-label='Copy address' title='Copy address' onClick={() => void copyAddress(report.address)}>
              <Copy size={16} aria-hidden='true'/>
            </button>
          </div>
        </div>
        {report.kind==='token'&&<MarketStrip market={report.tokenMarket}/>}
        {report.kind==='token'&&receipts.some(r=>r.mint===report.address)&&<a className="archive-case-link" href={receiptHref(report.address)}>View published transfer receipt ↗</a>}
      </div>
      {report.kind==='token' && shown('Brief') && (<>
          <TokenTrail key={report.id} deepPanel={((report.ticket&&!savedView&&report.launches?.some((r:any)=>r.mint===report.address))||sourceReport.depth)?<DeepLaunchPanel
            mint={report.address} ticket={savedView?undefined:report.ticket} initial={sourceReport.depth}
            onUpdate={data=>setReport((current:any)=>current?.id===report.id?{...current,depth:data}:current)}/>:null} mint={report.address} opening={report.opening} events={events} transfers={report.tokenTransfers} launch={report.launches?.find((row:any)=>row.mint===report.address)}
            positions={report.positions} launchPages={report.coverage.launchPages} funding={sourceReport.funding} fundingAccess={report.ticket&&!savedView?fundingAccess:undefined} signIn={signIn}
            traceFunding={fundingAccess==='allowed'&&report.ticket&&!savedView&&report.positions.some((r:any)=>r.firstBuy)?async()=>{
              const id=report.id, data=await post('/api/terminal',{action:'funding',ticket:report.ticket});
              setReport((current:any)=>current?.id===id?{...current,funding:data.funding}:current);
            }:undefined}
            checkRecipient={report.ticket && !savedView ? async transferId => (await post('/api/terminal', {action:'token-recipient',ticket:report.ticket,transferId})).check : undefined}
            trace={sourceReport.tokenSourceTrace} traceSources={report.ticket && !savedView ? async ()=>{
              const id=report.id, response=await post('/api/terminal',{action:'token-source-trace',ticket:report.ticket});
              setReport((current:any)=>current?.id!==id?current:{...current,tokenSourceTrace:response.trace,
                tokenTransfers:[...new Map([...(current.tokenTransfers||[]),...response.trace.transfers].map((r:any)=>[r.id,r])).values()]});
              return response.trace;
            } : undefined}
            checkAmount={report.ticket && !savedView ? async (transferId,saleSignature)=>(await post('/api/terminal',{action:'token-sale-amount',ticket:report.ticket,transferId,saleSignature})).proof : undefined}
            decoded={report.coverage.decoded} early={report.coverage.early} recent={report.coverage.recent} generatedAt={report.generatedAt}
            ignored={filters.ignored} salesVisible={filters.enabled.includes('sell')}
            filtersActive={filters.mint !== 'all' || filters.ignored.length > 0 || filters.enabled.length !== ACTIONS.length}
            symbol={report.metadata?.[report.address]?.symbol || 'tokens'} wallet={walletLink} receipt={receipt} details={openSection} formatAmount={amount}/>
      </>)}
      {report.kind==='token' && shown('Brief') ? <details className="trail-drawer trail-options"><summary>Activity filters</summary>
        <CaseFiltersPanel filters={filters} assets={assets} token={token} update={updateView} total={sourceReport.events.length} visible={events.length}/></details> :
        <CaseFiltersPanel filters={filters} assets={assets} token={token} update={updateView} total={sourceReport.events.length} visible={events.length}/>}
      {shown('Patterns') && <ActivityPatternPanel report={report} filters={filters} posts={posts} name={name} token={token} ignore={ignore} onLookup={followLookup}/>}
      {shown('X Posts') && <section id={report.kind==='token'?'social':undefined} aria-labelledby={report.kind==='token'?'social-title':undefined}>{report.kind==='token' && <h2 id="social-title" className="case-section-title">Social</h2>}<XPostAnalytics key={sourceReport.id} report={sourceReport} filters={filters} posts={posts} name={name} token={token} ignore={ignore} onLookup={followLookup} updatePosts={next => updateView(filters, next)} initialReceipt={xEvidence} onEvidence={setXEvidence}/></section>}
      {shown('Exit trails') && <ExitTrails key={report.id} routes={exitRoutes} symbol={token} scan={sourceReport.exitTrail}
        busy={!!busy} checking={busy === checkingExits} canCheck={!!report.ticket || (!!report.browserWallet && !savedView)} individualOnly={!!report.browserWallet} historical={!!report.historical} error={exitError}
        filtersActive={filters.mint !== 'all' || !filters.enabled.includes('send') || filters.ignored.length > 0}
        wallet={walletLink} token={tokenLink} receipt={receipt} formatAmount={amount}
        renderReceipt={(route, signature) => <TrailReceipt key={signature} caseId={report.id} generatedAt={report.generatedAt}
          token={token(route.mint)} route={route} signature={signature} note={note}/>}
        onCheck={(routeId, transferSignature) => enrich('exit-trails', routeId, transferSignature)} onIgnore={ignore}/>}
      {shown('Brief') && <>
        {report.kind === 'token' && <>
          <h2 id="buyers" className="case-section-title">Buyers</h2>
          <details className="term-panel token-trail-details" open><summary>Explore buying patterns and all transfers</summary>
            <Buying events={events} mint={report.address} launches={report.launches || []} receipt={receipt}/>
            <TokenMovements key={report.id} transfers={report.tokenTransfers} events={events}
              symbol={report.metadata?.[report.address]?.symbol || 'tokens'} wallet={walletLink} receipt={receipt} formatAmount={amount}/>
          </details>
        </>}
        {hasFlow && <WalletFlowSummary key={report.id} flow={report.flow}
          wallet={walletLink} token={tokenLink} tokenName={token} receipt={signature => receipt(signature, 'Receipt')}
          formatAmount={amount} openMap={asset => { setMapAsset(asset); openSection('Funds'); }}/>}
        {report.kind === 'wallet' && <section className='term-panel exit-callout'>
          <GitBranch size={19} aria-hidden='true'/>
          <div><h3>Exit trails</h3><p className='term-muted'>{exitMatches
            ? exitMatches + (exitMatches === 1 ? ' route with a later sell' : ' routes with later sells')
            : 'Follow outgoing tokens and check whether the recipient sold.'}</p></div>
          <button className='outline-button' onClick={() => openSection('Exit trails')}>Open exit trails<ArrowRight size={15}/></button>
        </section>}
        {report.kind === 'wallet' && <WalletStyle report={report}/>}
        <TradeBoard key={'board-' + sourceReport.id} kind={report.kind} positions={positions} coverage={report.coverage}
          splitHistory={tradeWindows.size > 1} hasTrades={tradeWindows.size > 0} hasFunds={hasFlow}
          wallet={walletLink} token={tokenLink} receipt={signature => receipt(signature, 'Receipt')}
          formatAmount={amount} inspect={position => openSection('Entries & exits', position)}
          openEvidence={() => openSection('Evidence')} openFunds={() => openSection('Funds')}/>
        {hasTimedTrades && <details className='trade-context' key={'trades-' + sourceReport.id}>
          <summary>Trade timing and receipts</summary>
          <TradeTimeline sample={sourceReport.events} events={events}
            wallet={walletLink} token={tokenLink} receipt={signature => receipt(signature, 'Receipt')}
            formatAmount={amount} inspect={position => openSection('Entries & exits', position)}
            openEvidence={() => openSection('Evidence')} openFunds={() => openSection('Funds')}/>
        </details>}
        <div className='term-findings'>
          {recentPattern && (() => {
            const view = presentPattern(recentPattern);
            return <article>
              <span className={'term-tag ' + view.trade.status}>{view.trade.label}</span>
              <h3>{tokenLink(recentPattern.mint)}</h3>
              <ClaimLine claim={view.trade}/>
              <ClaimLine claim={view.intent}/>
              <div><button className='term-text' onClick={() => openSection('Patterns')}>Inspect pattern<ArrowRight size={13}/></button></div>
            </article>;
          })()}
          {report.findings.filter((finding: any) => finding.status !== 'unknown').map((finding: any, i: number) => { const view = presentFinding(finding, report.events || []); return <article key={i}>
            <span className={'term-tag ' + view.trade.status}>{view.trade.label}</span>
            <h3>{view.trade.asserted ? finding.title : view.trade.label}</h3><ClaimLine claim={view.trade}/>{view.sensitive && <ClaimLine claim={view.sensitive}/>}
            <div><button className='term-text' onClick={() => openSection(finding.tab || 'Entries & exits', finding.position)}>Explore finding<ArrowRight size={13}/></button>{finding.receipts[0] && receipt(finding.receipts[0], 'Source')}</div>
          </article>; })}
        </div>
        {report.launches[0] && <section className='term-panel term-launch'><span className='term-kicker'>OBSERVED CREATION</span><h3>Launch roles</h3><div><span>Declared creator<strong>{walletLink(report.launches[0].creator)}</strong><code>{report.launches[0].creator}</code></span><span>Creation fee payer<strong>{walletLink(report.launches[0].payer)}</strong><code>{report.launches[0].payer}</code></span></div><p>Slot {report.launches[0].slot} · {stamp(report.launches[0].time)} · {receipt(report.launches[0].signature, 'Creation receipt')}</p></section>}
      </>}
      {shown('Entries & exits') && <>
        <div className='term-position-grid'><section className='term-panel'><span className='term-kicker'>POSITION WATCH</span><h3>Who is adding or exiting?</h3><div className='term-scroll'><table className='term-table'><thead><tr><th>Wallet / token</th><th>Observed buys / sales</th><th>Holding now</th><th>Position</th></tr></thead><tbody>{tradedPositions.slice(0, positionLimit).map((row: any) => <tr key={row.id} className={focus?.id === row.id ? 'active' : ''}><td data-label='Wallet / token'><strong>{walletLink(row.wallet)}</strong><small>{tokenLink(row.mint)} · {short(row.wallet)}</small><button className='term-text lookup-inspect' onClick={() => openSection('Entries & exits', row.id)}>Inspect position</button></td><td data-label='Buys / sales'><span className='term-green'>+{amount(row.bought)}</span><span className='term-red'>−{amount(row.sold)}</span><small>{row.buys} entries / {row.sells} exits</small></td><td data-label='Holding now'>{amount(row.holding)}<small>{row.holding == null ? 'Not read' : stamp(row.balanceAt)}</small></td><td data-label='Position'>{row.behavior}{row.launchSlots != null && <small>Entry +{row.launchSlots} slots from launch</small>}</td></tr>)}</tbody></table></div>{tradedPositions.length > positionLimit && <button className='outline-button term-more' onClick={() => setPositionLimit(positionLimit + 12)}>Show more positions</button>}{!tradedPositions.length && <p className='term-muted'>This view contains zero classified buys or sells. Open Funds or Evidence for the movements that were returned.</p>}</section>
        <aside className='term-panel term-position' ref={positionDetail} tabIndex={-1}>{focus ? <><span className='term-kicker'>SELECTED POSITION</span><h3>{walletLink(focus.wallet)}</h3><code>{tokenLink(focus.mint)} / {short(focus.wallet)}</code><BalanceChart events={focus.events}/><p className='term-muted'>Observed post-transaction balances, in event order. Gaps can contain additional trades.</p><div className='term-quote'>{Object.entries(focus.quotes).map(([unit, values]: any) => <div key={unit}><strong>{unit}</strong><span className='term-red'>−{amount(values.spent)} spent</span><span className='term-green'>+{amount(values.received)} received</span></div>)}</div>{onward.length > 0 && <div className='term-quote'><h4>Payments after the last sampled sale</h4><p className='term-muted'>Same quote asset, within 15 minutes. These receipts show subsequent payments.</p>{onward.map((row: any) => <div key={row.id}><strong>{amount(row.amount)} {focus.lastSell.quote.asset}</strong><span>→ {walletLink(row.destination)}</span>{receipt(row.signature)}</div>)}</div>}{!report.example && <div className='term-start'><button className='term-text' onClick={() => openWallet(focus.wallet)}>Explore wallet connections<ArrowUpRight size={13}/></button>{report.kind === 'wallet' && <button className='term-text' disabled={!!busy} onClick={() => followLookup({ kind: 'token', address: focus.mint })}>Investigate token<ArrowUpRight size={13}/></button>}</div>}</> : <p className='term-muted'>Select a decoded position.</p>}</aside></div>
        {shown('Entries & exits') && <section className='term-panel'><span className='term-kicker'>TRANSACTION SEQUENCE</span><h3>{focus ? name(focus.wallet) + ' · ' + token(focus.mint) : 'Observed activity'}</h3><div className='term-events'>{events.filter((row: any) => focus && row.wallet + ':' + row.mint === focus.id).slice(-60).reverse().map((row: any) => <Event key={row.id} row={row} name={walletLink(row.wallet)} token={tokenLink(row.mint)} source={receipt(row.signature)} onIgnore={() => ignore(row.signature)} />)}</div></section>}
      </>}
      {shown('Cohorts') && <>
        <section className='term-panel'><div className='term-panel-title'><div><span className='term-kicker'>ENTRY PATTERNS</span><h3>Wallets that entered together</h3></div><button className='outline-button' disabled={!!busy || !report.ticket || !!report.funding || !report.positions.some((p: any) => p.firstBuy)} onClick={() => enrich('funding')}><Network size={15}/>{report.funding ? 'Funding checked' : 'Trace pre-entry funding'}</button></div>
        <div className='term-cohorts'>{groups.map((group: any) => <article key={group.id}><span className='term-tag inferred'>Same-slot candidate</span><h4>{group.wallets.length} wallets · {tokenLink(group.mint)}</h4><p>Slot {group.slot} · {group.tips.length} matching Jito tip payments</p>{group.entries.map((row: any) => <div className='term-link' key={row.id}>{walletLink(row.wallet)}<small>+{amount(row.amount)} units</small></div>)}<div className='term-receipts'>{group.signatures.map((sig: string) => <span key={sig}>{receipt(sig, short(sig))}</span>)}</div></article>)}</div>
        {!groups.length && <p className='term-muted'>No same-slot entry group was established in this sample. A token case can compare multiple traders.</p>}
        {report.funding && <div className='term-funding'><h4>Shared funding before entry</h4><p>{report.funding.wallets.length} wallets checked · {report.funding.unavailable.length} unavailable. Up to 40 incoming SOL transfers in the preceding 24 hours per wallet.</p>{report.funding.groups.map((group: any) => <div key={group.source}><strong>{walletLink(group.source)} sent SOL to {group.wallets.length} sampled entrants</strong>{group.receipts.map((row: any) => <p key={row.id}>{amount(row.amount)} SOL → {walletLink(row.destination)} · {receipt(row.signature, 'Funding receipt')}</p>)}</div>)}{!report.funding.groups.length && <p>No shared sender was established in those windows.</p>}<p className='term-muted'>A shared funding address can be a service or exchange. Ownership remains unresolved.</p></div>}</section>
        <section className='term-panel term-bundle'><span className='term-kicker'>BUNDLE RECEIPT</span><h3>Verify Jito transaction membership</h3><p>Enter a known bundle ID to match finalized receipt signatures to this case. Organizer attribution requires separate evidence.</p><form onSubmit={e => { e.preventDefault(); void enrich('bundle'); }}><input aria-label='Jito bundle ID' placeholder='64-character hexadecimal bundle ID' value={bundleId} onChange={e => setBundleId(e.target.value)}/><button className='primary-button' disabled={!!busy || !report.ticket || !/^[a-f0-9]{64}$/i.test(bundleId)}>Check receipt</button></form>{report.receipt && <><p><strong>{report.receipt.status}</strong> · {report.receipt.matched.length} matching signatures</p><p>{report.receipt.wallets.map((wallet: string) => <span key={wallet} className='lookup-participant'>{walletLink(wallet)}</span>)}</p>{report.receipt.matched.map((sig: string) => <div key={sig}>{receipt(sig, short(sig))}</div>)}</>}</section>
      </>}
      {shown('Funds') && <>{report.kind==='token' && <h2 id="holders" className="case-section-title">Holders</h2>}
        {report.flow ? <WalletAtlas key={filters.mint + ':' + filters.enabled.join(',') + ':' + filters.ignored.length} report={atlasFlow} initialAsset={mapAsset || (filters.mint === 'all' ? undefined : filters.mint)} historySource={{transfers:sourceReport.flow?.transfers,events:sourceReport.events}} metadata={report.metadata} allowLive={!report.example} onLookup={followLookup} /> : <section className='term-panel'><h3>Follow a participant’s wallet</h3><p className='term-muted'>Open a wallet lookup to follow its payments after a trade.</p>{positions.slice(0, 18).map((row: any) => <div className='term-link' key={row.id}>{walletLink(row.wallet)}<small>{row.behavior}</small></div>)}</section>}
        {report.kind === 'wallet' && !report.example && <button className="outline-button connection-link" onClick={()=>openWallet(report.address)}>Explore wallet connections <ArrowUpRight size={15}/></button>}
        {report.flow && <section className='term-panel'><h3>Largest outgoing SOL transfers</h3>{report.flow.transfers.filter((row: any) => row.source === report.address && row.asset === 'SOL').sort((a: any, b: any) => b.amount - a.amount).slice(0, 8).map((row: any) => <div className='term-money-row' key={row.id}><strong>{amount(row.amount)} SOL</strong><span>→ {walletLink(row.destination)}</span>{receipt(row.signature)}<button className='term-text' onClick={() => ignore(row.signature)}>Ignore</button></div>)}</section>}
        <section className='term-panel'><h3>Published Jito tip destinations</h3>{report.tips.slice(0, 20).map((row: any, i: number) => <div className='term-money-row' key={i}><strong>{amount(row.amount)} SOL</strong><span>{walletLink(row.payer)} → {walletLink(row.recipient)}</span>{receipt(row.signature)}</div>)}{!report.tips.length && <p className='term-muted'>No matching tip receipts in the decoded sample.</p>}</section>
      </>}
      {shown('Evidence') && <><section className='term-panel'><h3>Evidence tape</h3><p className='term-muted'>{events.length} events match these filters. Showing up to 80.</p><div className='term-events'>{events.slice(-80).reverse().map((row: any) => <Event key={row.id} row={row} name={walletLink(row.wallet)} token={tokenLink(row.mint)} source={receipt(row.signature)} onIgnore={() => ignore(row.signature)}/>)}</div></section><section className='term-panel term-notes'><h3>Analyst notes</h3><textarea aria-label='Analyst notes' value={note} onChange={e => setNote(e.target.value)} placeholder='Record a hypothesis or the next wallet to check.'/><button className='outline-button' onClick={save} disabled={fundingAccess==='checking'}>Save case and notes</button></section></>}
      {shown('Brief') && report.kind === 'token' && <details className="term-panel token-trail-details"><summary>Market details and chart</summary><DexTokenDetails key={report.address} mint={report.address} checkPayment/></details>}
      {message && <p className='term-muted' role='status'>{message}</p>}
      <details className='term-coverage'>
        <summary>Evidence coverage · {report.coverage.decoded} full transactions decoded</summary>
        <p>{report.coverage.window}. {report.coverage.balancesRead} of {report.coverage.balancesRequested} current balance reads returned.</p>
        {report.coverage.signedByWallet != null && <p>{report.coverage.signedByWallet} of the decoded transactions list this address as a signer.</p>}
        {report.warnings.map((warning: string) => <p key={warning}>{warning}</p>)}
      </details>
    </>}
  </div>;
}

function Event({ row, name, token, source, onIgnore }: { row: any; name: React.ReactNode; token: React.ReactNode; source: React.ReactNode; onIgnore: () => void }) {
  const incoming = row.side === 'buy' || row.side === 'receive';
  return <article className='term-event'><span className={incoming ? 'term-green' : 'term-red'}>{incoming ? <ArrowDownLeft size={19}/> : <ArrowUpRight size={19}/>}</span><div><strong>{name} · {label(row)} · {amount(row.amount)} {token}</strong><small>{row.venue || 'Venue unresolved'} · Slot {row.slot} · {stamp(row.time)}</small><small>{row.basis} · {row.status}</small></div><div><strong>{amount(row.before)} → {amount(row.after)}</strong><small>{row.quote ? amount(row.quote.amount) + ' ' + row.quote.asset + ' ' + row.quote.direction : 'Token balance before / after'}</small>{row.quote && row.amount > 0 && <small>≈ {amount(row.quote.amount / row.amount)} {row.quote.asset} per token in this receipt</small>}</div><div className='term-event-actions'>{source}<button className='term-text' onClick={onIgnore} aria-label={'Ignore transaction ' + short(row.signature)}>Ignore</button></div></article>;
}
function BalanceChart({ events }: { events: any[] }) {
  const max = Math.max(1, ...events.map(row => row.after));
  const points = events.map((row, i) => ({ x: 16 + 286 * i / Math.max(1, events.length - 1), y: 107 - 86 * row.after / max, row }));
  return <svg viewBox='0 0 318 128' className='term-chart' role='img' aria-label='Observed token balances in event order'><line x1='16' y1='107' x2='302' y2='107' stroke='#344b40'/><line x1='16' y1='63' x2='302' y2='63' stroke='#26382e' strokeDasharray='3 4'/><polyline points={points.map(p => p.x + ',' + p.y).join(' ')} fill='none' stroke='#739b86' strokeDasharray='4 4'/>{points.map(({ x, y, row }) => <circle key={row.id} cx={x} cy={y} r='4.5' fill={row.side === 'buy' || row.side === 'receive' ? '#c4f563' : '#f49aa1'}><title>{label(row)} · {amount(row.after)} remaining · {stamp(row.time)}</title></circle>)}<text x='16' y='121' fill='#90a497' fontSize='9'>First sampled event</text><text x='302' y='121' fill='#90a497' fontSize='9' textAnchor='end'>Latest sampled event</text></svg>;
}
