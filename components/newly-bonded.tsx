'use client';
import { isLiveScanNetwork } from '@/lib/proof/live-networks.mjs';

import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, Bookmark, Check, ChevronDown, Copy, FileSearch, RefreshCw, ShieldAlert } from 'lucide-react';
import { hasPoolMetrics, newPoolSetups, setupNetworks, type Bond, type BondFeed, type PoolSetup, type PoolSetupFeed, type SetupNetwork } from '@/lib/proof/newly-bonded';
import { reportedCount, sortKnown } from '@/lib/proof/list-order.mjs';
import { launchBuyout, requestSetupRisk, marketRisk, retainRiskFindings, riskLabels, setupRiskLevel, type SetupRisk } from '@/lib/proof/setup-risk';
import { lazy, Suspense } from 'react';
import SetupAlerts from './setup-alerts';
import LaunchpadOverview from './launchpad-overview';
import BondReplay from './bond-replay';
import DexTokenDetails from './dex-token-details';
import LookupLink from './lookup-link';
import PoolChartButton from './pool-chart';
import TokenIcon from './token-icon';
import ProjectCheck from './project-check';
import { useRunnerWatch } from './runner-watch';
import base from './bond-replay.module.css';
import styles from './newly-bonded.module.css';
import { useDesk } from './scanner-desk';
import { TokenEvidenceNotes, TokenFact, TokenFlow, TokenIdentity, TokenProjectLinks, TokenResultsTable, type TokenColumn } from './token-results';
import { tokenRowFacts } from './token-results-model';
import { applyLaunchAvoid, liveSetupFeed, liveSetupRows } from './newly-bonded-model';
import type { TokenEvidenceCoverage, TokenRowEvidence } from '@/lib/proof/token-row-evidence';
import rowStyles from './token-results.module.css';
import { TableSizeScope } from './table-size';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const money = (value?: number | null) => value == null ? '—' : dollars.format(value);
const age = (timestamp: number, now: number) => {
  const seconds = Math.max(0, now - timestamp);
  return seconds < 60 ? '<1m ago' : `${Math.floor(seconds / 60)}m ago`;
};
const clock = (value: number) => new Date(value * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const Backtest = lazy(() => import('./bond-backtest'));
type BondedView = 'alerts' | 'pads' | 'latest' | 'ranked' | 'replay' | 'backtest';
type SetupToken = (Bond | PoolSetup) & { noScoreReason?: string };
type FeedState = { data?: BondFeed | PoolSetupFeed; failed?: boolean };
type RiskEntry = SetupRisk & { saved?: boolean };
type RiskMap = Partial<Record<string, RiskEntry>>;
const viewKey = 'pot-bonded-tab-v1';
const networkKey = 'pot-bonded-network-v1';
const riskFilterKey = 'pot-bonded-hide-avoid-v1';
const savedRiskKey = 'pot-bonded-risk-holds-v1';
const RISK_TTL = 180;
const RISK_RETENTION = 3600;
const AUTO_RISK_LIMIT = 3;
const PAGE_SIZE = 25;
const resultColumns: TokenColumn[] = [
  { key: 'score', label: 'Score', detail: 'A market-activity heuristic, not project quality or probability of success.' },
  { key: 'token', label: '# / Token', align: 'left' },
  { key: 'cap', label: 'Market cap / FDV' },
  { key: 'liquidity', label: 'Liquidity' },
  { key: 'volume', label: '5m volume / price' },
  { key: 'flow', label: '5m buys / sells', detail: 'Transaction counts, not distinct traders.' },
  { key: 'launchpad', label: 'Launchpad / DEX', detail: 'Launchpad requires exact token evidence. DEX is the selected pool’s trading venue.' },
  { key: 'kols', label: '# KOLs · 1h', detail: 'Distinct labelled cohort wallets observed trading in the last hour. Not current holders.' },
  { key: 'bundle', label: 'Opening concentration', detail: 'Dated first-10-second holdings, when verified. This is not transaction bundle membership.' },
  { key: 'bonded', label: 'Bonded status' },
  { key: 'updated', label: 'Observed' },
  { key: 'actions', label: 'Actions' },
];
const riskKey = (chain: SetupNetwork, bond: SetupToken) => `${chain}:${bond.mint}:${bond.pool ?? ''}`;
const isSetupNetwork = (value: string | null): value is SetupNetwork =>
  isLiveScanNetwork(value);
const isBondedView = (value: string | null): value is BondedView =>
  value === 'alerts' || value === 'pads' || value === 'latest' || value === 'ranked' || value === 'replay' || value === 'backtest';
const snapshotTime = (value: number) => new Date(value * 1000).toLocaleString([], {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

function quickChecks(bond: SetupToken, fresh: boolean) {
  return [marketRisk(bond, fresh), 'createdAt' in bond ? undefined : launchBuyout(bond)].flatMap(check => check ? [check] : []);
}

function checksFor(bond: SetupToken, fresh: boolean, risk?: SetupRisk) {
  const current = quickChecks(bond, fresh);
  for (const check of risk?.checks ?? []) if (!current.some(row => row.title === check.title)) current.push(check);
  return current;
}

function activeRisk(risk: RiskEntry | undefined, now: number) {
  return risk && !risk.saved && Number.isFinite(risk.checkedAt) && risk.checkedAt <= now && now - risk.checkedAt <= RISK_TTL ? risk : undefined;
}

function effectiveChecks(bond: SetupToken, fresh: boolean, risk: RiskEntry | undefined, now: number) {
  const verified = activeRisk(risk, now);
  const report = verified ?? (risk && { ...risk, checks: risk.checks.filter(check => check.level === 'avoid') });
  return { checks: checksFor(bond, fresh, report), verified };
}

function BondDetails({ bond, now, network, copyAddress, risk, checking, checkRisk, fresh, checkPayment, trackRun, tracked }: {
  bond: SetupToken; now: number; network: SetupNetwork;
  copyAddress: (address: string) => Promise<void>;
  risk?: RiskEntry; checking?: boolean; checkRisk: () => void; fresh: boolean; checkPayment: boolean;
  trackRun?: () => void; tracked?: boolean;
}) {
  const { market, rank } = bond;
  const shortMint = `${bond.mint.slice(0, 5)}…${bond.mint.slice(-5)}`;
  const evm = 'createdAt' in bond;
  const timestamp = evm ? bond.createdAt : bond.bondedAt ?? bond.migratedAt ?? now;
  const name = bond.name ?? bond.symbol ?? shortMint;
  const explorer = network === 'bsc' ? 'https://bscscan.com/token/' : 'https://robinhoodchain.blockscout.com/token/';
  const { checks, verified: verifiedRisk } = effectiveChecks(bond, fresh, risk, now);
  const verdict = setupRiskLevel(checks, !!verifiedRisk);
  const actionHold = verdict !== 'observed';
  const finding = checks.find(check => check.level === verdict);
  const metrics = [
    { label: 'FDV', value: market?.fdv == null ? null : money(market.fdv) },
    { label: 'Liquidity', value: market?.liquidity == null ? null : money(market.liquidity) },
    { label: '5m volume', value: market?.volume == null ? null : money(market.volume) },
    { label: '5m change', value: market?.priceChange == null ? null :
      (market.priceChange > 0 ? '+' : '') + market.priceChange.toFixed(1) + '%',
      tone: market?.priceChange == null ? undefined : market.priceChange >= 0 ? styles.target : styles.caution },
    { label: '5m buys / sells', value: market?.buys == null || market.sells == null ? null : market.buys + ' / ' + market.sells },
    { label: 'Market cap', value: market?.marketCap == null ? null : money(market.marketCap) },
  ].filter(row => row.value !== null);
  const tokenLabel = <>
    <TokenIcon url={bond.icon} mint={bond.mint} network={network} label={bond.symbol ?? bond.name} size={44}/>
    <span><strong>{name}</strong><span className={styles.chartLabel}>
      {bond.pool ? 'Token chart' : 'Open token'} <ArrowUpRight size={13} aria-hidden="true"/>
    </span></span>
  </>;
  return <div className={styles.expandedEvidence}>
    <div className={styles.cardHeader}>
      <PoolChartButton className={styles.tokenLink}
        target={{ network, pool: bond.pool, mint: bond.mint, name, icon: bond.icon, restrictBuying: actionHold }}>{tokenLabel}</PoolChartButton>
      <span className={styles.age} title={new Date(timestamp * 1000).toISOString()}>{age(timestamp, now)}</span>
    </div>
    <div className={styles.mintRow}>
      <small title={bond.mint}>{bond.symbol ? `${bond.symbol} · ` : ''}{shortMint}</small>
      <button type="button" className="copy-ca-button" aria-label={`Copy CA for ${bond.name ?? bond.symbol ?? shortMint}`} title="Copy contract address" onClick={() => void copyAddress(bond.mint)}>
        <Copy size={14} aria-hidden="true"/>Copy CA
      </button>
    </div>
    <div className={styles.status}>
      <span>{evm ? bond.dex ?? 'DEX pool' : bond.pool ? 'PumpSwap migration seen' : 'Bonded · awaiting migration data'}</span>
      {bond.marketSource && <span>Metrics from {bond.marketSource}</span>}
      {market?.fdv != null && market.fdv >= 1_000_000 && <span className={styles.target}>Currently ≥ $1M FDV</span>}
    </div>
    <DexTokenDetails mint={bond.mint} network={network} checkPayment={checkPayment} restrictBuying={actionHold}/>
    <div className={styles.risk} data-risk={verdict} aria-live="polite">
      <div className={styles.riskHeader}>
        <strong><ShieldAlert size={15} aria-hidden="true"/>{checking && verdict === 'unknown' && !verifiedRisk ? 'Checking rug risk…' : riskLabels[verdict]}</strong>
        <button type="button" onClick={checkRisk} disabled={checking} aria-label={(verifiedRisk ? 'Recheck risk for ' : 'Check risk for ') + (bond.name ?? shortMint)}>
          {checking ? 'Checking…' : verifiedRisk ? 'Recheck' : 'Check risk'}
        </button>
      </div>
      {(finding || !verifiedRisk) && <p>{finding?.title ?? 'Check opening trades, holder concentration, and pool risks before buying.'}</p>}
      {checks.length > 0 && <details>
        <summary>Risk evidence{risk ? ' · ' + clock(risk.checkedAt) : ''}</summary>
        <ul>{checks.map(check => <li key={check.title} data-level={check.level}>
          <strong>{check.title}</strong>
          <span>{check.detail} {check.url && <a href={check.url} target="_blank" rel="noreferrer">{check.source}<ArrowUpRight size={12} aria-hidden="true"/></a>}</span>
        </li>)}</ul>
        {verifiedRisk?.sources?.map(source => <p key={source.name}>
          {source.name}: retrieved {clock(source.checkedAt)}. {source.sourceAsOf
            ? `Data observed ${snapshotTime(source.sourceAsOf)}${source.freshness === 'historical' ? ' (historical)' : ''}.`
            : 'Source observation time unavailable.'}
        </p>)}
        <p>Opening concentration is a historical first-10-second measurement. Actual transaction bundle membership is unavailable in this scan.</p>
      </details>}
    </div>
    {metrics.length > 0 && <dl className={styles.metrics}>
      {metrics.map(row => <div key={row.label}><dt>{row.label}</dt><dd className={row.tone}>{row.value}</dd></div>)}
    </dl>}
    {rank && <div className={styles.score}>
      <div><strong>{rank.score}/100</strong><span>Market activity score</span></div>
      <meter min={0} max={100} value={rank.score} aria-label="Market activity score"/>
      <small>Liquidity {rank.liquidity}/30 · Volume {rank.activity}/25 · Price {rank.momentum}/25 · Buy share {rank.buyShare}/20</small>
      <small>Activity ranking · not a project-quality or success probability score.</small>
    </div>}
    {!rank && bond.noScoreReason && <p>Market activity not scored: {bond.noScoreReason}.</p>}
    <ProjectCheck bond={bond} network={network} fresh={fresh} risk={risk} checking={checking} onCheckRisk={checkRisk}/>
    <div className={styles.actions}>
      {trackRun && <button type='button' onClick={trackRun}>{tracked ? 'Open runner watch' : 'Track run'}</button>}
      {evm ? <a href={explorer + bond.mint} target="_blank" rel="noreferrer">View contract <ArrowUpRight size={13}/></a> : <>
        {bond.pool && <>
          {!actionHold && <a href={`https://swap.pump.fun/deposit?pool=${bond.pool}`} target="_blank" rel="noreferrer">Add liquidity</a>}
        </>}
        <LookupLink kind="token" address={bond.mint}>Investigate</LookupLink>
      </>}
    </div>
  </div>;
}

function BondRow({ bond, position, now, network, copyAddress, risk, checking, checkRisk, fresh, checkedAt, sourceAsOf, evidence, coverage, trackRun, tracked, canWatch }: {
  bond: SetupToken; position: number; now: number; network: SetupNetwork;
  copyAddress: (address: string) => Promise<void>; risk?: RiskEntry; checking?: boolean; checkRisk: () => void;
  fresh: boolean; checkedAt?: number; sourceAsOf?: number; evidence?: TokenRowEvidence; coverage?: TokenEvidenceCoverage;
  trackRun?: () => void; tracked?: boolean; canWatch: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const expandButton = useRef<HTMLButtonElement>(null);
  const name = bond.symbol || bond.name || bond.mint.slice(0, 5) + '…' + bond.mint.slice(-4);
  const evm = 'createdAt' in bond;
  const { checks, verified } = effectiveChecks(bond, fresh, risk, now);
  const verdict = setupRiskLevel(checks, !!verified);
  const facts = tokenRowFacts({ network, mint: bond.mint, evidence, coverage, opening: risk?.opening,
    bond: evm ? undefined : bond, bondCheckedAt: checkedAt, bondSourceAsOf: sourceAsOf, now });
  const market = bond.market;
  const change = market?.priceChange;
  const poolVenue = evm ? bond.dex || 'DEX unknown' : bond.pool ? 'PumpSwap migration' : 'Awaiting migration';
  const label = <><strong title={bond.name || name}>{name}</strong><ArrowUpRight size={11} aria-hidden="true"/></>;
  const observedAt = typeof checkedAt === 'number' && Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : undefined;
  const compactRisk = checking && verdict === 'unknown' ? 'Checking' : ({ avoid: 'Avoid', watch: 'Caution', unknown: 'Unknown', observed: 'Screened' } as const)[verdict];
  const avoidFinding = checks.find(check => check.level === 'avoid');
  const quickAvoid = verdict === 'avoid' && quickChecks(bond, fresh).some(check => check.title === avoidFinding?.title);
  const riskQualifier = verdict === 'avoid' ?
    quickAvoid ? 'Screening flag' : verified && !avoidFinding?.detail.includes('Current recheck has not resolved') ? 'Source finding' : 'Prior finding' : undefined;
  const riskDescription = checking && verdict === 'unknown' ? 'Checking risk' :
    [riskLabels[verdict], riskQualifier, avoidFinding?.title].filter(Boolean).join(' · ');
  return <Fragment>
    <tr id={'setup-' + bond.mint} className={rowStyles.row} data-expanded={expanded}>
      <td className={`${rowStyles.scoreCell} ${styles.activityCell}`} title={`${riskDescription}. Market activity only. Eligibility and score inputs are available in the expanded details.`}><span className={rowStyles.score} aria-label={bond.rank ? `Market activity ${bond.rank.score} out of 100` : bond.noScoreReason ? 'Not scored: ' + bond.noScoreReason : 'Market activity unrated'}>{bond.rank ? <><strong>{bond.rank.score}</strong><em>/100</em></> : <em>Not scored</em>}</span><small className={verdict === 'avoid' ? rowStyles.loss : verdict === 'watch' ? rowStyles.caution : rowStyles.muted} title={riskDescription} aria-label={riskDescription}>{compactRisk}</small>{riskQualifier && <small className={rowStyles.muted}>{riskQualifier}</small>}{bond.noScoreReason && <small className={rowStyles.muted}>{bond.noScoreReason}</small>}</td>
      <th scope="row" className={rowStyles.identityCell}><TokenIdentity rank={position} name={name} address={bond.mint} copyAddress={copyAddress} projectLinks={bond.projectLinks}
        icon={<PoolChartButton target={{ network, mint: bond.mint, pool: bond.pool, name, icon: bond.icon, restrictBuying: verdict !== 'observed' }}><TokenIcon url={bond.icon} mint={bond.mint} network={network} label={name} size={30}/></PoolChartButton>}
        label={<PoolChartButton target={{ network, mint: bond.mint, pool: bond.pool, name, icon: bond.icon, restrictBuying: verdict !== 'observed' }}>{label}</PoolChartButton>}/></th>
      <td><strong>{money(market?.marketCap)}</strong><small>FDV {money(market?.fdv)}</small></td>
      <td><strong>{money(market?.liquidity)}</strong><small>{evm ? `Pool ${age(bond.createdAt, now)}` : bond.migratedAt ? `Migrated ${age(bond.migratedAt, now)}` : 'No pool metrics yet'}</small></td>
      <td><strong>{money(market?.volume)}</strong><small><span className={change == null ? rowStyles.muted : change >= 0 ? rowStyles.gain : rowStyles.loss}>{change == null ? '—' : `${change > 0 ? '+' : ''}${change.toFixed(1)}%`}</span> · 5m price</small></td>
      <td><TokenFlow buys={market?.buys} sells={market?.sells}/></td>
      <td><TokenFact fact={facts.launchpad} subline={poolVenue}/></td>
      <td><TokenFact fact={facts.kols} subline="Sampled cohort"/></td>
      <td><TokenFact fact={facts.bundle} subline="Bundle membership unavailable"/></td>
      <td><TokenFact fact={facts.bonded}/></td>
      <td className={rowStyles.updated} data-stale={!fresh} title={observedAt ? 'Retrieved ' + snapshotTime(observedAt) : 'Retrieval timestamp unavailable'}>{observedAt ? <time dateTime={new Date(observedAt * 1000).toISOString()}>{clock(observedAt)}</time> : 'Unknown'}<small>Latest sample</small></td>
      <td><div className={rowStyles.rowActions}>
        <button type="button" className={rowStyles.inspect} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined} aria-label={`Inspect ${name} evidence`} onClick={() => setExpanded(value => !value)}><FileSearch size={13} aria-hidden="true"/>Inspect</button>
        <button type="button" onClick={trackRun} disabled={!trackRun || !canWatch} data-added={tracked} title={network !== 'solana' ? 'Saved runner tracking supports Solana.' : !bond.pool ? 'Runner watch requires an observed pool.' : tracked ? 'Open runner watch' : 'Track this token and pool'} aria-label={`${tracked ? 'Open watch for' : 'Watch'} ${name}`}>{tracked ? <Check size={13} aria-hidden="true"/> : <Bookmark size={13} aria-hidden="true"/>}</button>
        <button type="button" className={rowStyles.expandButton} ref={expandButton} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined} aria-label={`${expanded ? 'Hide' : 'Show'} ${name} details`} title="Token details" onClick={() => setExpanded(value => !value)}><ChevronDown size={14} aria-hidden="true"/></button>
      </div></td>
    </tr>
    {expanded && <tr className={rowStyles.detailRow}><td colSpan={resultColumns.length}><div id={detailId} className={rowStyles.detailBody}>
      <div className={rowStyles.detailHeading}><h3>{name} · evidence</h3><button type="button" onClick={() => { setExpanded(false); expandButton.current?.focus(); }}>Close details</button></div>
      <p>{observedAt ? `Market retrieval: ${snapshotTime(observedAt)}.` : 'Market retrieval time is unavailable.'} {sourceAsOf ? `Event source watermark: ${snapshotTime(sourceAsOf)}.` : 'Event source watermark is unavailable.'}</p>
      <TokenProjectLinks name={name} links={bond.projectLinks}/>
      <TokenEvidenceNotes facts={facts}/>
      <BondDetails bond={bond} now={now} network={network} copyAddress={copyAddress} risk={risk} checking={checking} checkRisk={checkRisk} fresh={fresh} checkPayment trackRun={trackRun} tracked={tracked}/>
    </div></td></tr>}
  </Fragment>;
}

const launchSortLabels={
  newest:'Newest event', score:'Market activity score', liquidity:'Highest liquidity', volume:'Highest 5m volume',
  priceChange:'Biggest 5m price gain', marketCap:'Highest market cap', fdv:'Highest FDV', trades:'Most 5m trades',
} as const;
type LaunchSort=keyof typeof launchSortLabels;

export default function NewlyBonded({ copyAddress }: { copyAddress: (address: string) => Promise<void> }) {
  const [view, setView] = useState<BondedView>();
  const [network, setNetwork] = useState<SetupNetwork>('solana');
  const [feeds, setFeeds] = useState<Partial<Record<SetupNetwork, FeedState>>>({});
  const [loadingNetwork, setLoadingNetwork] = useState<SetupNetwork>();
  const [risks, setRisks] = useState<RiskMap>({});
  const [checksInFlight, setChecksInFlight] = useState<Set<string>>(() => new Set());
  const [hideAvoid, setHideAvoid] = useState(true);
  const [compareBy,setCompareBy]=useState<LaunchSort>('score'),[eventSort,setEventSort]=useState<LaunchSort>('newest');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const watch = useRunnerWatch();
  const desk = useDesk(view === 'latest' || view === 'ranked');
  const active = useRef<AbortController | null>(null);
  const activeRiskChecks = useRef(new Map<string, AbortController>());
  const automatic = useRef(new Map<string, number>());
  const liveNetwork = view === 'latest' ? 'solana' : view === 'ranked' ? network : undefined;

  const selectView = useCallback((next: BondedView, selectedNetwork: SetupNetwork) => {
    setView(next);
    setNetwork(selectedNetwork);
    setVisible(PAGE_SIZE);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    if (next === 'ranked') url.searchParams.set('network', selectedNetwork);
    else url.searchParams.delete('network');
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
    try {
      localStorage.setItem(viewKey, next);
      localStorage.setItem(networkKey, selectedNetwork);
    } catch {}
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    let savedView = params.get('tab');
    let savedNetwork = params.get('network');
    try {
      if (!isBondedView(savedView)) savedView = localStorage.getItem(viewKey);
      if(savedView==='ranked'||savedView==='scan')savedView='latest';
      if (!isSetupNetwork(savedNetwork)) savedNetwork = localStorage.getItem(networkKey);
      setHideAvoid(localStorage.getItem(riskFilterKey) !== 'false');
      const saved = JSON.parse(localStorage.getItem(savedRiskKey) || '{}') as RiskMap;
      const restored: RiskMap = {};
      const now = Math.floor(Date.now() / 1000);
      for (const [key, report] of Object.entries(saved).slice(0, 120)) {
        if (!report || !Number.isFinite(report.checkedAt) || report.checkedAt > now || now - report.checkedAt > RISK_RETENTION ||
            !Array.isArray(report.checks)) continue;
        const checks = report.checks.filter(check => check?.level === 'avoid' && typeof check.title === 'string' && typeof check.detail === 'string')
          .map(check => ({ title: check.title, detail: check.detail, level: check.level }));
        if (checks.length) restored[key] = { checkedAt: report.checkedAt, checks, saved: true };
      }
      setRisks(restored);
    } catch {}
    // Historical rankings are deliberately not restored into a live discovery view.
    selectView(isBondedView(savedView) ? savedView : 'latest', isSetupNetwork(savedNetwork) ? savedNetwork : 'solana');
  }, [selectView]);

  useEffect(() => {
    if (!view) return;
    const saved = Object.entries(risks).flatMap(([key, report]) => {
      const checks = report?.checks.filter(check => check.level === 'avoid')
        .map(({ title, detail, level }) => ({ title, detail, level }));
      return checks?.length ? [[key, { checkedAt: report!.checkedAt, checks }]] : [];
    });
    try { localStorage.setItem(savedRiskKey, JSON.stringify(Object.fromEntries(saved))); } catch {}
  }, [risks, view]);

  const checkRisk = useCallback(async (chain: SetupNetwork, bond: SetupToken) => {
    const key = riskKey(chain, bond);
    if (activeRiskChecks.current.has(key)) return;
    const controller = new AbortController();
    activeRiskChecks.current.set(key, controller);
    setChecksInFlight(current => new Set(current).add(key));
    try {
      const risk = await requestSetupRisk(chain, bond, controller.signal);
      if (!controller.signal.aborted) setRisks(current => {
        return { ...Object.fromEntries(Object.entries(current)
          .filter(([, result]) => result && risk.checkedAt - result.checkedAt <= RISK_RETENTION)),
          [key]: retainRiskFindings(current[key], risk) };
      });
    } catch {
      if (!controller.signal.aborted) setRisks(current => ({
        ...current,
        [key]: { checkedAt: current[key]?.checkedAt ?? Math.floor(Date.now() / 1000), checks: [
          ...(current[key]?.checks.filter(check => check.level === 'avoid') ?? []),
          { title: 'Risk source unavailable', detail: 'Try the risk check again shortly.', level: 'unknown' },
        ] },
      }));
    } finally {
      if (activeRiskChecks.current.get(key) === controller) {
        activeRiskChecks.current.delete(key);
        setChecksInFlight(current => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    }
  }, []);

  useEffect(() => {
    const requests = activeRiskChecks.current;
    return () => { for (const request of requests.values()) request.abort(); };
  }, []);

  const refresh = useCallback(async (chain: SetupNetwork) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoadingNetwork(chain);
    try {
      const next = chain === 'solana'
        ? await fetch('/api/newly-bonded', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(26000)]) }).then(async response => {
            if (!response.ok) throw new Error('Live feed unavailable');
            return await response.json() as BondFeed;
          })
        : await newPoolSetups(chain, controller.signal);
      if (controller.signal.aborted) return;
      if (!Array.isArray(next?.tokens) || !Number.isFinite(next.checkedAt) ||
          ('sourceAsOf' in next) !== (chain === 'solana')) throw new Error('Invalid feed');
      setNow(Math.floor(Date.now() / 1000));
      setFeeds(current => ({ ...current, [chain]: { data: next, failed: false } }));
    } catch {
      if (!controller.signal.aborted) setFeeds(current => ({
        ...current, [chain]: { failed: true },
      }));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setLoadingNetwork(undefined);
      }
    }
  }, []);

  useEffect(() => {
    if (!liveNetwork) return;
    const resume = () => { if (!document.hidden) void refresh(liveNetwork); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) resume(); };
    resume();
    const timer = window.setInterval(resume, liveNetwork === 'solana' ? 30_000 : 60_000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', restore);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', restore);
      active.current?.abort();
      active.current = null;
    };
  }, [liveNetwork, refresh]);

  useEffect(() => {
    if (!liveNetwork) return;
    const tick = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 10_000);
    return () => window.clearInterval(tick);
  }, [liveNetwork]);

  const current = liveNetwork ? feeds[liveNetwork] : undefined;
  const feed = current?.data;
  const solana = feed && 'sourceAsOf' in feed ? feed : undefined;
  const pools = feed && 'poolsScanned' in feed ? feed : undefined;
  const loading = loadingNetwork === liveNetwork || (!feed && !current?.failed);
  const all = liveSetupRows(feed, current?.failed, false, now);
  const selectedFeed = feeds[network];
  const rankedCount = liveSetupRows(selectedFeed?.data, selectedFeed?.failed, true, now).length;
  const rows = view === 'ranked' ? liveSetupRows(feed, current?.failed, true, now) : all;
  const stale = !!feed && !liveSetupFeed(feed, false, now);
  const marketLimitReached = solana && all.filter(bond => bond.pool).length > solana.marketLimit;
  const coveredPools = solana ? all.filter(bond => bond.pool && hasPoolMetrics(bond.market)).length : 0;
  const pendingPools = solana ? all.filter(bond => bond.pool).length - coveredPools : pools?.missingMetrics ?? 0;
  const fresh = liveSetupFeed(feed, current?.failed, now);
  const chosenSort=view==='ranked'?compareBy:eventSort;
  const metric = (bond: SetupToken) => chosenSort==='score'?bond.rank?.score:
    chosenSort==='newest'?('createdAt' in bond?bond.createdAt:bond.eventOrigin?.eventAt??bond.migratedAt??bond.bondedAt):
    chosenSort==='trades'?reportedCount(bond.market?.buys,bond.market?.sells):bond.market?.[chosenSort];
  const { shown: filtered, flagged } = applyLaunchAvoid(rows, hideAvoid, bond => {
    const { checks, verified } = effectiveChecks(bond, fresh, risks[riskKey(liveNetwork ?? network, bond)], now);
    return setupRiskLevel(checks, !!verified);
  });
  const shown = sortKnown(filtered,metric);
  const comparison = view === 'ranked' ? shown.slice(0, 5) : [];
  const screenRows = view === 'ranked' && fresh ? feed : undefined;

  useEffect(() => {
    if (view !== 'ranked' || !screenRows) return;
    const screen = () => {
      if (document.hidden) return;
      const checkedAt = Math.floor(Date.now() / 1000);
      for (const [key, timestamp] of automatic.current) {
        if (checkedAt - timestamp > RISK_RETENTION) automatic.current.delete(key);
      }
      for (const bond of liveSetupRows(screenRows, false, true, checkedAt).slice(0, network === 'solana' ? AUTO_RISK_LIMIT : 2)) {
        const key = riskKey(network, bond);
        if (checkedAt - (automatic.current.get(key) ?? 0) < RISK_TTL) continue;
        automatic.current.set(key, checkedAt);
        void checkRisk(network, bond);
      }
    };
    screen();
    document.addEventListener('visibilitychange', screen);
    return () => document.removeEventListener('visibilitychange', screen);
  }, [view, network, screenRows, checkRisk]);

  function toggleRiskFilter() {
    const next = !hideAvoid;
    setHideAvoid(next);
    setVisible(PAGE_SIZE);
    try { localStorage.setItem(riskFilterKey, String(next)); } catch {}
  }

  return <section className={base.workspace} aria-label="Newly bonded">
    <header className={base.heading + ' ' + styles.heading}>
      <div><h1>Launches</h1><p>Track new launches, bonding events and liquidity across launchpads.</p></div>
      {liveNetwork && <button type="button" className={styles.refresh} aria-label={loading ? 'Refreshing markets' : 'Refresh markets'}
        title="Refresh markets" onClick={() => void refresh(liveNetwork)} disabled={loading}>
        <RefreshCw size={16} className={loading ? 'spin' : ''}/><span>{loading ? 'Refreshing…' : 'Refresh'}</span>
      </button>}
    </header>
    <div className={styles.tabs} aria-label="Bonded views">
      <button aria-pressed={view === 'latest'} onClick={() => selectView('latest', network)}>Launch events {liveSetupFeed(feeds.solana?.data, feeds.solana?.failed, now) && <span>{feeds.solana.data.tokens.length}</span>}</button>
      <button aria-pressed={view === 'pads'} onClick={() => selectView('pads', network)}>Launchpads</button>
      <button aria-pressed={view === 'replay'} onClick={() => selectView('replay', network)}>History</button>
      <button aria-pressed={view === 'alerts'} onClick={()=>selectView('alerts',network)}>Alerts</button>
      <button aria-pressed={view === 'backtest'} onClick={() => selectView('backtest', network)}>Backtest</button>
    </div>
    {view === 'pads' ? <LaunchpadOverview/> : view === 'alerts' ? <SetupAlerts/> : view === 'backtest' ? <Suspense fallback={<p>Loading historical setups…</p>}><Backtest/></Suspense> : view === 'replay' ? <BondReplay/> : liveNetwork && <>
      <div className={styles.feedStatus} aria-live="polite">
        <span>{pools ? 'GeckoTerminal checked at ' + clock(pools.checkedAt) :
          solana?.sourceAsOf ? 'Source updated ' + clock(solana.sourceAsOf) :
            loading ? 'Loading the last hour…' : 'Source timestamp unavailable'}</span>
        <span>{pools ? `${pools.poolsScanned} pools screened` :
          solana && `${coveredPools} of ${coveredPools + pendingPools} migrated pools with complete metrics`}</span>
      </div>
      {(current?.failed || stale || feed?.truncated || pendingPools > 0 || marketLimitReached || solana?.preview) &&
        <p className={styles.notice} role="status">{[
          current?.failed && 'Live refresh failed. Results are hidden until a current scan succeeds.',
          stale && 'The source is delayed or its observation time is unavailable. Older results are hidden.',
          feed?.truncated && (pools ? 'The newest pool sample covers part of the last hour.' : 'The source returned partial event coverage.'),
          pendingPools > 0 && `${pendingPools} ${pendingPools === 1 ? 'pool is' : 'pools are'} missing ranking metrics.`,
          solana?.preview && 'Preview: up to 12 launch events. Full launch coverage requires an active Pro pass.',
          marketLimitReached && `Pool lookups cover the newest ${solana?.marketLimit} migrations.`,
        ].filter(Boolean).join(' ')}</p>}
      {view === 'ranked' && <details className={base.method}>
        <summary>How setups are ranked</summary>
        {liveNetwork !== 'solana' && <p>GeckoTerminal samples indexed DEX pools opened in the past hour. Each token uses its highest-scoring qualifying pool.</p>}
        <p>Ranks pools at least five minutes old with under $1M FDV, at least $10K liquidity, at least $1K volume, and at least 10 trades including both buys and sells in the last five minutes. Scores favor liquidity, volume, positive price movement, and a higher share of buys. Trade counts can include repeated activity from the same wallet. This is a live screening score, with no estimated probability of reaching $1M.</p>
        <p>Risk checks run automatically on the top three Solana setups. Open Inspect on a row to check or refresh its evidence. Provider limits and missing source times are shown as unavailable. Opening concentration is historical evidence; transaction bundle membership is unavailable in this scan.</p>
      </details>}
      {view === 'latest' && <p className={styles.notice}>Latest events stay in time order by default. Market activity scores appear only when exact-pool data qualifies; they do not measure safety. Unknown risk is not a clearance.</p>}
      {rows.length > 0 && <div className={styles.riskFilter}>
        <label><input type="checkbox" checked={hideAvoid} onChange={toggleRiskFilter}/>Hide Avoid</label>
        {flagged > 0 && <span role="status">{flagged} flagged{hideAvoid ? ' and hidden' : ''}</span>}
      </div>}
      {feed && !current?.failed && !stale && (view === 'ranked' ? !rankedCount : !rows.length && !solana?.truncated) &&
        <p className={styles.notice}>{view === 'ranked' ? (pendingPools > 0 || feed.truncated ? 'No setups qualified among the pools with complete data. Coverage is incomplete.' : 'No pools met the ranking criteria in this sample.') : 'No bonding or migration events in the last hour.'}</p>}
      {!!rows.length && !shown.length && <p className={styles.notice}>Every setup in this sample was flagged. Turn off the filter to review the evidence.</p>}
      {shown.length > 0 && <div className={styles.listControls}><span>{shown.length} tokens · {view === 'ranked' ? 'Qualified setups' : 'Latest bonding events'}</span><label>Sort by <select value={chosenSort} onChange={event => {
        const next=event.target.value as LaunchSort;
        if(view==='ranked')setCompareBy(next);else setEventSort(next);
        setVisible(PAGE_SIZE);
      }}>
        {Object.entries(launchSortLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label></div>}
      {comparison.length > 0 && <details className={styles.compare} aria-label="Compare ranked pools">
        <summary>Compare top {comparison.length} setups <ChevronDown size={14} aria-hidden="true"/></summary>
        <TableSizeScope tableId="launch-momentum">
        <header><p>Top {comparison.length} of {shown.length} visible setups. Target multiple uses reported market cap.</p></header>
        <div className={styles.compareScroll} tabIndex={0} role="region" aria-label="Pool comparison, scroll horizontally for all metrics">
        <table><thead><tr>{['Token','Activity','Liquidity','5m volume','5m buy share','To $1M cap'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{comparison.map(bond => {
          const m = bond.market;
          const count = m?.buys == null || m.sells == null ? 0 : m.buys + m.sells;
          return <tr key={bond.mint}><th scope="row"><button onClick={() => {
            setVisible(v => Math.max(v,shown.indexOf(bond)+1));
            requestAnimationFrame(() => document.getElementById('setup-'+bond.mint)?.scrollIntoView({block:'start'}));
          }}>{bond.symbol || bond.name || bond.mint.slice(0,7)}</button></th><td>{bond.rank?.score ?? '—'}</td>
          <td>{m?.liquidity == null ? '—' : money(m.liquidity)}</td><td>{m?.volume == null ? '—' : money(m.volume)}</td>
          <td>{count ? Math.round(100 * m!.buys! / count)+'%' : '—'}</td>
          <td>{m?.marketCap && m.marketCap > 0 ? m.marketCap >= 1000000 ? 'Reached' : (1000000/m.marketCap).toFixed(2)+'×' : '—'}</td></tr>;
        })}</tbody></table></div></TableSizeScope></details>}
      {shown.length > 0 && <TokenResultsTable tableId="bonded-tokens" label={view === 'ranked' ? 'Top token setups' : 'Latest bonded tokens'} columns={resultColumns}
        order={`Top ${Math.min(visible, shown.length)} of ${shown.length} · ${launchSortLabels[chosenSort]}`}>
      {shown.slice(0, visible).map((bond, index) => {
        const key = riskKey(liveNetwork, bond);
        return <BondRow key={key} bond={bond} position={index + 1} now={now} network={liveNetwork} copyAddress={copyAddress}
          evidence={desk.data?.tokenEvidence?.[bond.mint]} coverage={desk.data?.tokenEvidenceCoverage}
          checkedAt={feed?.checkedAt} sourceAsOf={solana?.sourceAsOf}
          risk={risks[key]} checking={checksInFlight.has(key)} checkRisk={() => void checkRisk(liveNetwork, bond)}
          fresh={fresh} canWatch={watch.ready && !watch.readError}
          tracked={liveNetwork === 'solana' && !!bond.pool && watch.hasRunner(bond.mint, bond.pool)}
          trackRun={liveNetwork === 'solana' && bond.pool ? () => {
            watch.addRunner(bond as Bond, fresh ? feed?.checkedAt : undefined, risks[key]);
            window.location.assign('/?view=runners');
          } : undefined}/>;
      })}</TokenResultsTable>}
      {shown.length > visible && <button type="button" className={base.reveal} onClick={() => setVisible(value => value + PAGE_SIZE)}>Show {Math.min(PAGE_SIZE, shown.length - visible)} more · {shown.length - visible} remaining</button>}
    </>}
  </section>;
}
