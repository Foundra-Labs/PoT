'use client';

import { ProviderRateLimitError } from '@/lib/proof/gecko-transport.mjs';
import { refreshLabel, savedAgo, updatedAgo } from '@/lib/proof/refresh-age.mjs';

import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, Bookmark, Check, ChevronDown, FileSearch, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { setupNetworks, type Bond, type SetupNetwork } from '@/lib/proof/newly-bonded';
import {
  capBands, fetchScannerSearch, fetchTokenScanner, filterScannerTokens, hourVolumePace, hourVolumePaceDetail, poolAgeBands,
  scannerFocusDetail, scannerFocusMatches, scannerSignal, sortScannerTokens, volumePace, volumePaceDetail,
  discoveryExclusion, discoveryExclusionLabels, discoveryRequirements, eligibleDiscoveryTokens, SCANNER_DEFAULT_LIQUIDITY, SCANNER_MAX_AGE_SECONDS,
  type CapBand, type CapBasis, type PoolAgeBand, type ScannerFeed, type ScannerFilters, type ScannerFocus,
  type ScannerSort, type ScannerToken,
} from '@/lib/proof/token-scanner';
import PoolChartButton from './pool-chart';
import TokenIcon from './token-icon';
import { useRunnerWatch } from './runner-watch';
import TokenBriefDialog from './token-brief';
import styles from './token-scanner.module.css';
import { TokenDeployer, useDesk } from './scanner-desk';
import { momentumChecks, momentumDetail } from '@/lib/proof/token-scanner';
import type { Deployer } from '@/lib/proof/scanner-intel';
import type { TokenEvidenceCoverage, TokenRowEvidence } from '@/lib/proof/token-row-evidence';
import { TokenEvidenceNotes, TokenFact, TokenFlow, TokenIdentity, TokenProjectLinks, TokenResultsTable, type TokenColumn } from './token-results';
import { tokenRowFacts, tokenSourceMatches, type SourceCategory } from './token-results-model';
import rowStyles from './token-results.module.css';
import {PoolActivityList, marketWindows} from './pool-activity-list';
import {poolMarketRow, type WireRange} from '@/lib/proof/wire-market';
import {tokenOverviewHref} from '@/lib/proof/token-overview.mjs';
import activityStyles from './pool-activity-list.module.css';

type FeedEntry = { data: ScannerFeed; restored?: boolean; error?: string };
const PREFERENCES = 'pot-token-scanner-preferences-v1';
const REFRESH_MS = 60_000;
const PAGE_SIZE = 25;
const defaults: ScannerFilters = { capBand: 'all', capBasis: 'marketCap', query: '', minLiquidity: SCANNER_DEFAULT_LIQUIDITY, focus: 'all', poolAgeBand: 'all' };
const sortOptions: { value: ScannerSort; label: string }[] = [
  { value: 'momentum', label: 'Momentum checks' }, { value: 'pace', label: '5m volume burst' }, { value: 'pace1h', label: '1h volume pace' }, { value: 'change5m', label: '5m price change' },
  { value: 'decline5m', label: '5m price change · lowest first' }, { value: 'buyShare', label: '5m buy share' }, { value: 'sellShare', label: '5m sell share' },
  { value: 'change1h', label: '1h price change' }, { value: 'change24h', label: '24h price change' }, { value: 'liquidity', label: 'Liquidity' },
  { value: 'volume5m', label: '5m volume' }, { value: 'volume1h', label: '1h volume' }, { value: 'volume24h', label: '24h volume' },
  { value: 'cap', label: 'Market size' }, { value: 'trades5m', label: '5m trades' }, { value: 'newest', label: 'Newest pool' }, { value: 'name', label: 'Token name A–Z' },
];
const focusOptions: { value: ScannerFocus; label: string }[] = [
  { value: 'all', label: 'All activity' }, { value: 'sustained', label: 'Sustained activity' }, { value: 'expanding', label: 'Volume movers' }, { value: 'waking', label: 'Waking up' },
  { value: 'pullbacks', label: 'Pullbacks' }, { value: 'cooling', label: 'Cooling' },
];
type ActivityChoice = ScannerFocus | Exclude<SourceCategory, 'all'>;
const activityOptions: { value: ActivityChoice; label: string }[] = [
  { value: 'all', label: 'Active tokens' }, { value: 'new', label: 'New pairs' }, { value: 'trending', label: 'Trending' }, ...focusOptions.slice(1),
];
const activityDetail = (choice: ActivityChoice) => choice === 'new'
  ? 'Tokens observed in the provider’s new-pool sample. This marks source membership, not a verified token launch date. Metrics belong to the selected pool.'
  : choice === 'trending'
    ? 'Tokens observed in the provider’s trending-pool sample. Ranked here by your selected sort; source membership is not a prediction of future performance.'
    : scannerFocusDetail[choice];
function rangeForSort(sort: ScannerSort): WireRange {
  if (sort==='change24h'||sort==='volume24h') return 'h24';
  if (sort==='change1h'||sort==='volume1h'||sort==='pace1h') return 'h1';
  return 'm5';
}
const resultColumns = (basis: CapBasis, hourFirst: boolean, range: WireRange): TokenColumn[] => [
  { key: 'score', label: 'Score', detail: 'Momentum checks. ' + momentumDetail },
  { key: 'token', label: '# / Token', align: 'left' },
  { key: 'cap', label: basis === 'marketCap' ? 'Market cap' : 'FDV' },
  { key: 'liquidity', label: 'Liquidity / pool age' },
  { key: 'volume', label: marketWindows[range]+' volume / change' },
  { key: 'flow', label: marketWindows[range]+' buys / sells', detail: 'Transaction counts, not distinct traders.' },
  { key: 'launchpad', label: 'Launchpad / DEX', detail: 'Launchpad requires exact token evidence. DEX is the selected pool’s trading venue.' },
  { key: 'kols', label: '# KOLs · 1h', detail: 'Distinct labelled cohort wallets observed trading in the last hour. Not current holders.' },
  { key: 'bundle', label: 'Bundle evidence', detail: 'Opening concentration does not prove bundle membership.' },
  { key: 'bonded', label: 'Bonded status' },
  { key: 'pace', label: hourFirst ? '1h / 5m pace' : '5m / 1h pace' },
  { key: 'updated', label: 'Fetched', detail: 'When this response was retrieved. Providers may have additional delay.' },
  { key: 'actions', label: 'Actions' },
];
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const quote = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumSignificantDigits: 5 });
const money = (value: number | null | undefined) => value == null ? null : dollars.format(value);
const pct = (value: number | null) => value === null ? null : `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
const tone = (value: number | null) => value === null ? styles.unknown : value >= 0 ? styles.gain : styles.loss;
const tokenKey = (token: ScannerToken) => `${token.network}:${token.mint}:${token.pool}`;
const nameOf = (token: ScannerToken) => token.symbol || token.name || `${token.mint.slice(0, 5)}…${token.mint.slice(-4)}`;
const dateTime = (seconds: number) => new Date(seconds * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const age = (createdAt: number | null, checkedAt: number) => {
  if (createdAt === null || createdAt > checkedAt) return '';
  const minutes = Math.floor((checkedAt - createdAt) / 60);
  return minutes < 60 ? `${minutes}m pool` : minutes < 1440 ? `${Math.floor(minutes / 60)}h pool` : `${Math.floor(minutes / 1440)}d pool`;
};
const safeUrl = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
};
function TokenRow({ token, position, basis, hourFirst, range, tracked, canWatch, onWatch, copyAddress, selected, canCompare, onCompare, onInspect, deployer, evidence, coverage, now, fresh }: {
  deployer?: Deployer;
  token: ScannerToken; position: number; basis: CapBasis; hourFirst: boolean; range: WireRange; tracked: boolean; canWatch: boolean;
  onWatch: () => void; copyAddress: (address: string) => Promise<void>;
  selected: boolean; canCompare: boolean; onCompare: () => void; onInspect: () => void;
  evidence?: TokenRowEvidence; coverage?: TokenEvidenceCoverage; now: number; fresh: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const expandButton = useRef<HTMLButtonElement>(null);
  const name = nameOf(token);
  const displayName=token.name?.trim()||name;
  const ticker=token.symbol?.trim();
  const pace = volumePace(token);
  const hourPace = hourVolumePace(token);
  const momentum = momentumChecks(token);
  const primaryPace = hourFirst ? hourPace : pace, secondaryPace = hourFirst ? pace : hourPace;
  const signal = scannerSignal(token);
  const otherBasis = basis === 'marketCap' ? 'fdv' : 'marketCap';
  const chart = { network: token.network, mint: token.mint, pool: token.pool, name: token.name || name, icon: token.icon, restrictBuying: true };
  const sourceUrl = safeUrl(token.sourceUrl);
  const capSourceUrl = safeUrl(token.marketCapSourceUrl);
  const facts = tokenRowFacts({ network: token.network, mint: token.mint, evidence, coverage, now });
  return <Fragment>
    <tr className={rowStyles.row} data-expanded={expanded}>
      <td className={rowStyles.scoreCell} title={momentumDetail}><span className={rowStyles.score} aria-label={momentum === null ? 'Momentum unrated' : `Momentum ${momentum} out of 4`}>{momentum === null ? null : <><strong>{momentum}</strong><em>/4</em></>}</span><span className={rowStyles.signal} data-tone={signal.tone} title={`${signal.label}. ${signal.detail}`}>{signal.label}</span></td>
      <th scope="row" className={rowStyles.identityCell}><TokenIdentity rank={position} name={displayName} ticker={ticker && ticker.toLowerCase()!==displayName.toLowerCase()?ticker:''} address={token.mint} copyAddress={copyAddress} projectLinks={token.projectLinks}
        icon={<PoolChartButton target={chart}><TokenIcon url={token.icon} mint={token.mint} network={token.network} label={name} size={30}/></PoolChartButton>}
        label={<a href={tokenOverviewHref(token,undefined,range)!}><strong title={displayName}>{displayName}</strong></a>}/></th>
      <td><strong>{money(token[basis])}</strong><small>{otherBasis === 'fdv' ? 'FDV' : 'MC'} {money(token[otherBasis])}</small></td>
      <td><strong>{money(token.liquidity)}</strong><small title={token.createdAt ? `Pool created ${dateTime(token.createdAt)}` : 'Pool creation time unavailable'}>{age(token.createdAt, token.checkedAt)}</small></td>
      <td><strong>{money(token.volume[range])}</strong><small><span className={tone(token.change[range])}>{pct(token.change[range])}</span> · {marketWindows[range]} price</small></td>
      <td><TokenFlow buys={token.txns[range]?.buys} sells={token.txns[range]?.sells}/></td>
      <td>{facts.launchpad.value === 'Unknown' ? null : <TokenFact fact={facts.launchpad} subline={token.dex || undefined}/>}</td>
      <td><TokenFact fact={facts.kols} subline="Sampled cohort"/></td>
      <td><TokenFact fact={facts.bundle} subline="Bundle unproven"/></td>
      <td><TokenFact fact={facts.bonded}/></td>
      <td><strong title={hourFirst ? hourVolumePaceDetail : volumePaceDetail}>{primaryPace === null ? null : `${primaryPace.toFixed(2)}×`}</strong><small title={hourFirst ? volumePaceDetail : hourVolumePaceDetail}>{secondaryPace === null ? null : `${secondaryPace.toFixed(2)}×`} · {hourFirst ? '5m' : '1h'}</small></td>
      <td className={rowStyles.updated} data-stale={!fresh} title={dateTime(token.checkedAt)}><time dateTime={new Date(token.checkedAt * 1000).toISOString()}>{new Date(token.checkedAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time><small>{fresh ? updatedAgo(token.checkedAt * 1000) : savedAgo(token.checkedAt * 1000)}</small></td>
      <td><div className={rowStyles.rowActions}>
        <button type="button" className={rowStyles.inspect} onClick={onInspect} aria-label={`Inspect ${name} evidence`}><FileSearch size={13} aria-hidden="true"/>Inspect</button>
        <button type="button" onClick={onWatch} disabled={tracked || !canWatch} data-added={tracked} title={token.network !== 'solana' ? 'Saved runner tracking currently supports Solana.' : tracked ? 'Saved to Watchlist' : 'Add token and pool to Watchlist'} aria-label={tracked ? `${name} is watched` : `Watch ${name}`}>{tracked ? <Check size={13} aria-hidden="true"/> : <Bookmark size={13} aria-hidden="true"/>}</button>
        <label title={`Compare ${name}`}><input type="checkbox" checked={selected} disabled={!selected && !canCompare} onChange={onCompare}/><span className={rowStyles.srOnly}>Compare {name}</span></label>
        <button type="button" className={rowStyles.expandButton} ref={expandButton} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined} aria-label={`${expanded ? 'Hide' : 'Show'} ${name} pool and signal details`} title="Pool & signal details" onClick={() => setExpanded(value => !value)}><ChevronDown size={14} aria-hidden="true"/></button>
      </div></td>
    </tr>
    {expanded && <tr className={rowStyles.detailRow}><td colSpan={13}><div id={detailId} className={rowStyles.detailBody}>
        <div className={rowStyles.detailHeading}><h3>{name} · pool &amp; signals</h3><button type="button" onClick={() => { setExpanded(false); expandButton.current?.focus(); }}>Close details</button></div>
        <TokenProjectLinks name={name} links={token.projectLinks}/>
        <TokenEvidenceNotes facts={facts}/>
        {token.network==='solana' && <TokenDeployer key={token.mint} mint={token.mint} known={deployer}/>}
        <p><strong>Momentum {momentum === null ? 'unrated' : momentum+'/4'}.</strong> {momentumDetail}</p>
        <p><strong>{signal.label}.</strong> {signal.detail}</p>
        <dl className={styles.detailGrid}>
          <div><dt>Price</dt><dd>{token.priceUsd === null ? 'Unavailable' : quote.format(token.priceUsd)}</dd></div>
          <div><dt>1h volume</dt><dd>{money(token.volume.h1)}</dd></div>
          <div><dt>24h volume</dt><dd>{money(token.volume.h24)}</dd></div>
          <div><dt>24h change</dt><dd className={tone(token.change.h24)}>{pct(token.change.h24)}</dd></div>
          <div><dt>1h price change</dt><dd className={tone(token.change.h1)}>{pct(token.change.h1)}</dd></div>
          {token.txns.m5.buys != null && token.txns.m5.sells != null && <div><dt>5m buys / sells</dt><dd>{token.txns.m5.buys} / {token.txns.m5.sells}</dd></div>}
          {token.txns.h1.buys != null && token.txns.h1.sells != null && <div><dt>1h buys / sells</dt><dd>{token.txns.h1.buys} / {token.txns.h1.sells}</dd></div>}
          <div><dt>Reported market cap</dt><dd>{money(token.marketCap)}</dd></div>
          <div><dt>FDV</dt><dd>{money(token.fdv)}</dd></div>
          <div><dt>5m volume burst</dt><dd>{pace === null ? 'Insufficient baseline' : `${pace.toFixed(2)}×`}</dd></div>
          <div><dt>1h volume pace</dt><dd>{hourPace === null ? 'Insufficient baseline' : `${hourPace.toFixed(2)}×`}</dd></div>
          {token.createdAt !== null && <div><dt>Pool created</dt><dd>{dateTime(token.createdAt)}</dd></div>}
          <div><dt>Pool age at snapshot</dt><dd>{age(token.createdAt, token.checkedAt)}</dd></div>
        </dl>
        <p>Age is for this pool. Signals describe activity, not contract safety.</p>
        <div className={styles.sourceLinks}><span>Fetched {dateTime(token.checkedAt)}</span>{sourceUrl && <a href={sourceUrl} target="_blank" rel="noreferrer">Pool source <ArrowUpRight size={11}/></a>}{capSourceUrl && <a href={capSourceUrl} target="_blank" rel="noreferrer">Market cap: {token.marketCapSource || 'source'} <ArrowUpRight size={11}/></a>}<PoolChartButton target={chart}>Open chart <ArrowUpRight size={11}/></PoolChartButton></div>
        <p className={styles.pool}>CA {token.mint}<br/>Selected pool {token.pool}</p>
      </div></td></tr>}
  </Fragment>;
}

export default function TokenScanner({ copyAddress }: { copyAddress: (address: string) => Promise<void> }) {
  const [network] = useState<SetupNetwork>('solana');
  const [filters, setFilters] = useState<ScannerFilters>(defaults);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [category, setCategory] = useState<SourceCategory>('all');
  const [sort, setSort] = useState<ScannerSort>('momentum');
  const [layout, setLayout] = useState<'activity'|'evidence'>('activity');
  const range=rangeForSort(sort);
  const [ready, setReady] = useState(false);
  const [feeds, setFeeds] = useState<Partial<Record<SetupNetwork, FeedEntry>>>({});
  const [loading, setLoading] = useState(false);
  const [feedError, setFeedError] = useState('');
  const [lookup, setLookup] = useState<{ network: SetupNetwork; query: string; data: ScannerFeed; error?: string }>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [now, setNow] = useState(0);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [comparison, setComparison] = useState<ScannerToken[]>([]);
  const [inspected, setInspected] = useState<ScannerToken>();
  const desk = useDesk(true);
  const launchByMint = useMemo(() => new Map(desk.data?.deployers.map(row => [row.mint,row])), [desk.data]);
  const watch = useRunnerWatch();
  const refreshNow = useRef<() => void>(() => {});
  const searchRequest = useRef<AbortController | null>(null);
  const query = filters.query || '';
  const basis: CapBasis = filters.capBasis === 'fdv' ? 'fdv' : 'marketCap';
  const searchingThis = lookup?.network === network && lookup.query === query.trim() ? lookup : undefined;
  const candidateFeed = searchingThis?.data || feeds[network]?.data;
  const entry = feeds[network];
  const error = searchingThis?.error || (searchingThis ? '' : entry?.error || feedError);
  const freshness = !!candidateFeed && candidateFeed.checkedAt <= now && now - candidateFeed.checkedAt <= SCANNER_MAX_AGE_SECONDS && !error && Boolean(searchingThis || !entry?.restored);
  const feed = freshness && !candidateFeed?.previewStatus ? candidateFeed : undefined;
  const recoveredSearch = Boolean(searchingThis && feed?.sources.some(source => source.id === 'dex-search' && source.status === 'ok'));
  const activity: ActivityChoice = category !== 'all' ? category : filters.focus || 'all';
  const eligible = useMemo(() => eligibleDiscoveryTokens(feed?.tokens || [], now), [feed, now]);
  const exclusions = useMemo(() => {
    const reasons = new Map<string, number>();
    for (const token of feed?.tokens || []) {
      const reason = discoveryExclusion(token, now);
      if (reason) reasons.set(discoveryExclusionLabels[reason], (reasons.get(discoveryExclusionLabels[reason]) || 0) + 1);
    }
    return [...reasons.entries()];
  }, [feed, now]);
  const rows = useMemo(() => sortScannerTokens(filterScannerTokens(eligible, filters).filter(token => tokenSourceMatches(token, category)), sort, basis), [eligible, filters, category, sort, basis]);
  const leaders = sortScannerTokens(eligible.filter(token => token.liquidity! >= SCANNER_DEFAULT_LIQUIDITY &&
      scannerFocusMatches(token, 'sustained')), 'pace1h').slice(0, 3);
  const wakingAgeConflict = filters.focus === 'waking' && ['under24h', '1d7d', 'unknown'].includes(filters.poolAgeBand || 'all');
  const pulse = useMemo(() => {
    const sample = filterScannerTokens(eligible, { ...filters, focus: 'all' });
    return Object.fromEntries(activityOptions.map(option => [option.value, sample.filter(token => option.value === 'new' || option.value === 'trending' ? tokenSourceMatches(token, option.value) : scannerFocusMatches(token, option.value)).length])) as Record<ActivityChoice, number>;
  }, [eligible, filters]);
  const selectedComparison = comparison.flatMap(saved => { const current = eligible.find(token => tokenKey(token) === tokenKey(saved)); return current ? [current] : []; });

  useEffect(() => {
    const at = Math.floor(Date.now() / 1000);
    setNow(at);
    try {
      const saved = JSON.parse(localStorage.getItem(PREFERENCES) || '{}');
      if(saved.layout==='evidence')setLayout('evidence');
      if (sortOptions.some(option => option.value === saved.sort)) setSort(saved.sort);
      if (saved.category === 'new' || saved.category === 'trending') setCategory(saved.category);
      const f = saved.filters || {};
      setFilters({
        capBand: capBands.some(band => band.value === f.capBand) ? f.capBand : 'all',
        capBasis: f.capBasis === 'fdv' ? 'fdv' : 'marketCap',
        query: typeof f.query === 'string' ? f.query.slice(0, 100) : '',
        minLiquidity: [10000, 25000, 50000, 100000].includes(f.minLiquidity) ? f.minLiquidity : SCANNER_DEFAULT_LIQUIDITY,
        focus: saved.category === 'new' || saved.category === 'trending' ? 'all' : focusOptions.some(option => option.value === f.focus) ? f.focus : 'all',
        poolAgeBand: poolAgeBands.some(band => band.value === f.poolAgeBand) ? f.poolAgeBand : 'all',
      });
    } catch {}
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    try { localStorage.setItem(PREFERENCES, JSON.stringify({ network, filters, category, sort, layout })); } catch {}
  }, [ready, network, filters, category, sort, layout]);
  useEffect(() => { setVisible(PAGE_SIZE); }, [network, filters, category, sort]);
  useEffect(() => {
    searchRequest.current?.abort(); searchRequest.current = null;
    setSearching(false); setSearchError('');
    return () => { searchRequest.current?.abort(); searchRequest.current = null; };
  }, [network, query]);

  useEffect(() => {
    if (!ready) return;
    let active = true, controller: AbortController | null = null, lastAttempt = 0, retryAt = 0;
    async function refresh(force = false) {
      if (!active || document.hidden || controller || Date.now()<retryAt || !force && Date.now() - lastAttempt < REFRESH_MS) return;
      controller = new AbortController();
      const request = controller;
      lastAttempt = Date.now(); setLoading(true); setFeedError('');
      try {
        const data = await fetchTokenScanner(network, request.signal, true);
        if(data.retryAfterSeconds)retryAt=Date.now()+1000*data.retryAfterSeconds;
        if (!active || request.signal.aborted || controller !== request) return;
        if (data.partial && data.tokens.length === 0) {
          const message = 'Market refresh is incomplete. No tokens were returned by the responding sources.';
          setFeedError(message);
          setFeeds(current => ({ ...current, [network]: { ...(current[network] || { data }), error: message } }));
          return;
        }
        setFeeds(current => ({ ...current, [network]: { data } }));
      } catch (cause) {
        if (!active || request.signal.aborted || controller !== request) return;
        if (cause instanceof ProviderRateLimitError) retryAt=Date.now()+1000*cause.retryAfterSeconds;
        const message = cause instanceof Error ? cause.message : 'Market refresh failed.';
        setFeedError(message);
        setFeeds(current => current[network] ? { ...current, [network]: { ...current[network]!, error: message } } : current);
      } finally {
        if (controller === request) {
          controller = null;
          if (active) { setLoading(false); setNow(Math.floor(Date.now() / 1000)); }
        }
      }
    }
    const tick = () => { setNow(Math.floor(Date.now() / 1000)); void refresh(); };
    const visibility = () => {
      if (document.hidden) { controller?.abort(); controller = null; lastAttempt = 0; if (active) setLoading(false); }
      else tick();
    };
    refreshNow.current = () => void refresh(true);
    setLoading(false); setFeedError('');
    void refresh();
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', visibility);
    return () => { active = false; controller?.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', visibility); };
  }, [ready, network]);

  async function searchMarket(event?: FormEvent) {
    event?.preventDefault();
    const submitted = query.trim();
    if (submitted.length < 2) { setSearchError('Enter at least two characters or a contract address.'); return; }
    searchRequest.current?.abort();
    const controller = new AbortController(); searchRequest.current = controller;
    setSearching(true); setSearchError('');
    try {
      const data = await fetchScannerSearch(network, submitted, controller.signal);
      if (controller.signal.aborted || searchRequest.current !== controller) return;
      setLookup({ network, query: submitted, data }); setNow(Math.floor(Date.now() / 1000));
    } catch (cause) {
      if (controller.signal.aborted || searchRequest.current !== controller) return;
      const message = cause instanceof Error ? cause.message : 'Indexed token search is temporarily unavailable.';
      setSearchError(message);
      setLookup(current => current?.network === network && current.query === submitted ? { ...current, error: message } : current);
    } finally {
      if (searchRequest.current === controller) { searchRequest.current = null; setSearching(false); }
    }
  }

  function addWatch(token: ScannerToken) {
    if (token.network !== 'solana') return;
    // Scanner cap and activity may have different providers. The first independent
    // exact-pool Runner quote establishes its own coherent observation baseline.
    const bond: Bond = { mint: token.mint, pool: token.pool, name: token.name, symbol: token.symbol, icon: token.icon };
    watch.addRunner(bond);
  }
  function toggleComparison(token: ScannerToken) {
    setComparison(current => current.some(row => tokenKey(row) === tokenKey(token)) ? current.filter(row => tokenKey(row) !== tokenKey(token)) : current.length < 3 ? [...current, token] : current);
  }
  function reset() { setFilters(defaults); setCategory('all'); setSort('momentum'); setLookup(undefined); setSearchError(''); }
  function chooseActivity(choice: ActivityChoice) {
    setCategory(choice === 'new' || choice === 'trending' ? choice : 'all');
    setFilters(current => ({ ...current, focus: choice === 'new' || choice === 'trending' ? 'all' : choice }));
  }

  const profileFallback = feed?.sources.some(source => source.id === 'dex-profiles' && source.status === 'ok');
  const filterCount = [Boolean(query.trim()), filters.capBand !== 'all', basis !== 'marketCap',
    (filters.poolAgeBand || 'all') !== 'all', filters.minLiquidity !== SCANNER_DEFAULT_LIQUIDITY].filter(Boolean).length;
  const sortLabel = sortOptions.find(option => option.value === sort)?.label;

  return <section className={styles.workspace + ' scan-workspace'} aria-label="Market scanner">
    <header className="scan-heading">
      <h1>Market scanner</h1>
      <p><a href="/?view=early">Early pools</a> from 15 minutes to 48 hours old.</p>
      <div className="scan-controls">
        <select className="scan-category" aria-label="Activity category" value={activity} onChange={event => chooseActivity(event.target.value as ActivityChoice)}>
          {activityOptions.map(option => <option key={option.value} value={option.value}>{option.label}{feed ? ' · ' + pulse[option.value] : ''}</option>)}
        </select>
        <button className="scan-menu-button" type="button" aria-expanded={optionsOpen} aria-controls="market-options" onClick={() => setOptionsOpen(!optionsOpen)}>
          <SlidersHorizontal size={14} aria-hidden="true"/>Filters &amp; sort{filterCount > 0 && <b>{filterCount}</b>}
        </button>
        <button className="scan-refresh" type="button" disabled={loading || searching || !ready} onClick={() => searchingThis ? void searchMarket() : refreshNow.current()} aria-label="Refresh token scanner" title="Refresh market sample"><RefreshCw size={15} className={loading || searching ? 'spin' : ''}/></button>
      </div>
    </header>
    <div id="market-options" className="scan-options" hidden={!optionsOpen}>
      <form className={styles.search} onSubmit={event => void searchMarket(event)}>
        <Search size={15} aria-hidden="true"/><input aria-label="Find a token" maxLength={100} value={query} onChange={event => setFilters(current => ({ ...current, query: event.target.value }))} placeholder="Name, symbol, or contract"/>
        <button type="submit" disabled={searching || query.trim().length < 2} title="Search the indexed market beyond this sample">{searching ? 'Searching…' : 'Search market'}<ArrowUpRight size={12}/></button>
      </form>
      <div className="scan-fields">
        <label>Sort by<select value={sort} onChange={event => setSort(event.target.value as ScannerSort)}>{sortOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label>Results view<select value={layout} onChange={event => setLayout(event.target.value as 'activity'|'evidence')}><option value="activity">Market activity</option><option value="evidence">Evidence table</option></select></label>
        <label>Size by<select value={basis} onChange={event => setFilters(current => ({ ...current, capBasis: event.target.value as CapBasis }))}><option value="marketCap">Market cap</option><option value="fdv">FDV</option></select></label>
        <label>{basis === 'marketCap' ? 'Market cap range' : 'FDV range'}<select value={filters.capBand} onChange={event => setFilters(current => ({ ...current, capBand: event.target.value as CapBand }))}>{capBands.map(band => <option key={band.value} value={band.value}>{band.label}</option>)}</select></label>
        <label>Pool age<select value={filters.poolAgeBand || 'all'} onChange={event => setFilters(current => ({ ...current, poolAgeBand: event.target.value as PoolAgeBand }))}>{poolAgeBands.map(band => <option key={band.value} value={band.value}>{band.label}</option>)}</select></label>
        <label>Minimum liquidity<select value={filters.minLiquidity || SCANNER_DEFAULT_LIQUIDITY} onChange={event => setFilters(current => ({ ...current, minLiquidity: Number(event.target.value) }))}><option value={10000}>$10K</option><option value={25000}>$25K · default</option><option value={50000}>$50K</option><option value={100000}>$100K</option></select></label>
      </div>
      <div className="scan-options-foot"><button type="button" className={styles.reset} onClick={reset}>Reset filters</button></div>
    </div>
    <div id="market-results" className={styles.status} role="status">
      <span><strong>{rows.length}</strong> {rows.length === 1 ? 'token' : 'tokens'}{feed ? ` of ${feed.tokens.length} in ${searchingThis ? 'search results' : 'sample'}` : loading ? ' · Loading…' : ''} · {sortLabel}{query.trim() && <> · “{query.trim()}”</>}</span>
      <span className={styles.live} data-stale={!freshness}>{candidateFeed ? (freshness ? updatedAgo(candidateFeed.checkedAt * 1000) : error ? refreshLabel({ at: candidateFeed.checkedAt * 1000, failed: true }) : savedAgo(candidateFeed.checkedAt * 1000)) : ''}</span>
    </div>
      {error && <p className={styles.error} role="status">{error} Results will return when a current scan succeeds.</p>}
      {searchError && <p className={styles.error} role="status">{searchError}</p>}
      {watch.error && <p className={styles.error} role="status">{watch.error}</p>}
      {watch.notice && <p className={styles.added} role="status">{watch.notice}</p>}
      {comparison.length > 0 && <details className={styles.comparison}><summary><SlidersHorizontal size={14}/>Compare {comparison.length}/3 <ChevronDown size={13}/></summary><button type="button" onClick={() => setComparison([])}>Clear comparison</button>{selectedComparison.length ? <div className={styles.compareGrid}>{selectedComparison.map(token => {
        const name = nameOf(token), pace = volumePace(token), hourPace = hourVolumePace(token);
        return <article key={tokenKey(token)}><header><PoolChartButton target={{ network: token.network, mint: token.mint, pool: token.pool, name, restrictBuying: true }}>{name}<ArrowUpRight size={12}/></PoolChartButton><button type="button" aria-label={`Remove ${name} from comparison`} onClick={() => toggleComparison(token)}><X size={14}/></button></header><small>{setupNetworks[token.network]} · {age(token.createdAt, token.checkedAt)}<br/>{dateTime(token.checkedAt)}</small><dl><div><dt>{basis === 'marketCap' ? 'Market cap' : 'FDV'}</dt><dd>{money(token[basis])}</dd></div><div><dt>Liquidity</dt><dd>{money(token.liquidity)}</dd></div><div><dt>5m / 1h price</dt><dd><span className={tone(token.change.m5)}>{pct(token.change.m5)}</span> / <span className={tone(token.change.h1)}>{pct(token.change.h1)}</span></dd></div><div><dt>5m volume</dt><dd>{money(token.volume.m5)}</dd></div><div><dt>5m / 1h pace</dt><dd>{pace === null ? null : `${pace.toFixed(2)}×`} / {hourPace === null ? null : `${hourPace.toFixed(2)}×`}</dd></div></dl></article>;
      })}</div> : <p>The selected tokens need current scan data before they can be compared.</p>}</details>}
      {!ready || !feed && loading ? <div className={styles.empty} role="status"><RefreshCw size={20} className="spin"/><h2>Loading market activity…</h2><p>Checking indexed pool activity across market caps.</p></div> : rows.length && layout==='activity' ? <div className={activityStyles.frame}><PoolActivityList range={range} basis={basis}
        items={rows.slice(0,visible).map((token,index)=>({row:poolMarketRow(token,range),rank:index+1}))}
        actions={(_,index)=>{
          const token=rows[index], watched=watch.hasRunner(token.mint,token.pool);
          const selected=comparison.some(item=>tokenKey(item)===tokenKey(token));
          const pace=sort==='pace1h'?hourVolumePace(token):volumePace(token);
          const facts=tokenRowFacts({network:token.network,mint:token.mint,evidence:desk.data?.tokenEvidence?.[token.mint],coverage:desk.data?.tokenEvidenceCoverage,now});
          return <><span>{scannerSignal(token).label}{pace==null?'':' · '+(sort==='pace1h'?'1h':'5m')+' volume pace '+pace.toFixed(1)+'×'}
              {facts.kols.value!=='Unknown' && <span title={facts.kols.detail}> · KOLs (1h) {facts.kols.value}</span>}
              {facts.bundle.value!=='Unknown' && <span title={facts.bundle.detail}> · Opening supply {facts.bundle.value}</span>}
            </span>
            <button type="button" onClick={()=>setInspected(token)}>Inspect evidence</button>
            <button type="button" disabled={watched||!watch.ready||watch.readError||token.network!=='solana'} onClick={()=>addWatch(token)}>{watched?'Watched':'Watch'}</button>
            <label><input type="checkbox" checked={selected} disabled={!selected&&comparison.length>=3} onChange={()=>toggleComparison(token)}/> Compare</label></>;
        }}/></div> : rows.length ? <TokenResultsTable
        tableId="market-tokens"
        label={`${activityOptions.find(option => option.value === activity)?.label || 'Token'} results`}
        order={`Top ${Math.min(visible, rows.length)} of ${rows.length} · ${sortOptions.find(option => option.value === sort)?.label || 'Selected order'}`}
        columns={resultColumns(basis, sort === 'pace1h', range)}>
        {rows.slice(0, visible).map((token, index) => <TokenRow key={tokenKey(token)} token={token} position={index + 1}
          deployer={token.network==='solana' ? launchByMint.get(token.mint) : undefined}
          evidence={desk.data?.tokenEvidence?.[token.mint]} coverage={desk.data?.tokenEvidenceCoverage} now={now} fresh={!!freshness && token.checkedAt <= now && now - token.checkedAt <= 120}
          basis={basis} hourFirst={sort === 'pace1h'} range={range} tracked={token.network === 'solana' && watch.hasRunner(token.mint, token.pool)} canWatch={token.network === 'solana' && watch.ready && !watch.readError} onWatch={() => addWatch(token)} copyAddress={copyAddress} selected={comparison.some(row => tokenKey(row) === tokenKey(token))} canCompare={comparison.length < 3} onCompare={() => toggleComparison(token)} onInspect={() => setInspected(token)}/>)}
      </TokenResultsTable> : <div className={styles.empty}><Search size={23}/><h2>{feed ? 'No tokens match these filters.' : 'Market data is temporarily unavailable.'}</h2><p>{feed ? wakingAgeConflict ? 'Waking up looks for rising activity in pools at least 7 days old. Select All ages, 7–30d or 30d+ to include those pools.' : category !== 'all' && searchingThis ? 'Search results do not establish new-pair or trending membership. Choose Active tokens to review eligible search results.' : query ? 'Try Search market for tokens outside this sample, or reset the cap, pool age and liquidity filters.' : 'Try another pool age, cap range or activity focus. Tokens with zero, missing or insufficient liquidity and activity are excluded.' : 'Open Filters & sort to search by symbol or contract address.'}</p><button type="button" onClick={feed ? wakingAgeConflict ? () => setFilters(current => ({ ...current, poolAgeBand: 'all' })) : category !== 'all' && searchingThis ? () => chooseActivity('all') : reset : () => refreshNow.current()}>{feed ? wakingAgeConflict ? 'Use all pool ages' : category !== 'all' && searchingThis ? 'Show all search results' : 'Reset filters' : 'Try again'}</button></div>}
      {rows.length > visible && <button type="button" className={styles.more} onClick={() => setVisible(current => current + PAGE_SIZE)}>Show {Math.min(PAGE_SIZE, rows.length - visible)} more <ChevronDown size={13}/></button>}
      <section className={styles.movement} aria-label="Sustained activity">
        <header><div><small>{setupNetworks[network]} · {searchingThis ? 'Search sample' : 'Market sample'}</small><h2>Sustained activity</h2></div><details><summary>Signal criteria</summary><p>{scannerFocusDetail.sustained} Requires the current discovery checks and at least $25K liquidity. Ranked by 1h volume pace.</p></details></header>
        {leaders.length ? <div className={styles.leaders}>{leaders.map(token => <article key={tokenKey(token)}>
          <div><PoolChartButton target={{network, mint:token.mint, pool:token.pool, name:nameOf(token), restrictBuying:true}}><TokenIcon url={token.icon} mint={token.mint} network={network} label={nameOf(token)} size={32}/><strong>{nameOf(token)}</strong></PoolChartButton><span className={styles.gain}>{pct(token.change.m5)} · 5m</span></div>
          <p>{pct(token.change.h1)} over 1h · {volumePace(token)?.toFixed(1)}× pace · {money(token.liquidity)} liquidity</p>
          <footer><PoolChartButton target={{network, mint:token.mint, pool:token.pool, name:nameOf(token), restrictBuying:true}}>Open chart ↗</PoolChartButton><button type="button" onClick={()=>setInspected(token)}>Inspect evidence</button></footer>
        </article>)}</div> : <p>{freshness ? 'No tokens in this sample pass the sustained-activity filter with $25K liquidity.' : loading ? 'Checking recent market activity…' : 'Waiting for a fresh market sample.'}</p>}
      </section>
      <details className={styles.coverage}><summary>How this is counted <ChevronDown size={13}/></summary>
        {activity !== 'all' && <p>{activityDetail(activity)}</p>}
        <p><strong>Liquidity and activity</strong>{feed ? ` · ${feed.tokens.length - eligible.length} excluded` : ''}. Current sample, at least $10K liquidity, and two-sided trades.</p>
        {exclusions.length > 0 && <ul>{exclusions.map(([label, count]) => <li key={label}>{label}: {count}</li>)}</ul>}
      {feed?.partial && <p className={styles.notice}>{recoveredSearch ? 'Search recovered with DEX Screener while GeckoTerminal is unavailable. Coverage is limited to matching tokens; these results are not a market-wide movers feed.' : 'Some market sources did not respond. Available results are shown; coverage details are below.'}</p>}
      {profileFallback && <p className={styles.notice}>Showing a limited DEX Screener profile sample. New-pair and trending membership are unavailable for these fallback rows.</p>}
        <p>One selected pool per token. Counts use the current sample.</p>{feed && <ul>{feed.sources.map(source => <li key={source.id} data-failed={source.status === 'failed'}>{source.label}: {source.status === 'ok' ? `${source.count} pools` : 'unavailable'}</li>)}</ul>}</details>
    {inspected && <TokenBriefDialog key={tokenKey(inspected)} token={inspected} onClose={() => setInspected(undefined)} copyAddress={copyAddress}/>}
  </section>;
}
