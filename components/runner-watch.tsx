'use client';
import { sortKnown } from '@/lib/proof/list-order.mjs';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, Bookmark, Copy, Download, Pause, Play, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { Bond } from '@/lib/proof/newly-bonded';
import { loadSetupRisk, retainRiskFindings, type SetupRisk } from '@/lib/proof/setup-risk';
import {
  MAX_RUNNERS, createRunnerRecord, refreshRunnerRecords, restoreRunnerRecords, runnerSummary,
  type RunnerRecord,
} from '@/lib/proof/runner-watch';
import LookupLink from './lookup-link';
import PoolChartButton from './pool-chart';
import ProjectCheck from './project-check';
import TokenIcon from './token-icon';
import styles from './runner-watch.module.css';

const STORAGE_KEY = 'pot-runner-watch-v1';
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const money = (value: number | null | undefined) => value == null ? 'Unavailable' : dollars.format(value);
const time = (seconds: number) => new Date(seconds * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const change = (value: number | null) => value == null ? 'No comparison' : `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
const message = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
type RunnerUpdate = Pick<RunnerRecord, 'thesis' | 'reviewBelowMarketCap' | 'reviewBelowLiquidity'>;

export function useRunnerWatch() {
  const [records, setRecords] = useState<RunnerRecord[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [checking, setChecking] = useState<Set<string>>(() => new Set());
  const [readError, setReadError] = useState(false);
  const current = useRef<RunnerRecord[]>([]);
  const loaded = useRef(false);
  const blocked = useRef(false);
  const rawSaved = useRef<string | null>(null);
  const mounted = useRef(false);
  const request = useRef<AbortController | null>(null);
  const riskRequests = useRef(new Map<string, AbortController>());
  const riskAttempts = useRef(new Map<string, number>());
  const lastAttempt = useRef(0);

  const cancelMarketRefresh = useCallback(() => {
    request.current?.abort();
    request.current = null;
    if (mounted.current) setRefreshing(false);
  }, []);

  const cancelPending = useCallback(() => {
    cancelMarketRefresh();
    for (const controller of riskRequests.current.values()) controller.abort();
    riskRequests.current.clear();
    if (mounted.current) setChecking(new Set());
  }, [cancelMarketRefresh]);

  useEffect(() => {
    mounted.current = true;
    const restore = () => {
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        rawSaved.current = saved;
        const next = saved === null ? [] : restoreRunnerRecords(saved, Math.floor(Date.now() / 1000));
        current.current = next; setRecords(next);
        blocked.current = false; setReadError(false); setError('');
      } catch (cause) {
        blocked.current = true; setReadError(true);
        setError(`${message(cause, 'Saved runners could not be read.')} Existing stored data has not been changed. Import a valid backup to recover it.`);
      }
      loaded.current = true; setReady(true);
    };
    restore();
    const sync = (event: StorageEvent) => { if (event.key === STORAGE_KEY || event.key === null) { cancelPending(); restore(); } };
    window.addEventListener('storage', sync);
    return () => { mounted.current = false; cancelPending(); window.removeEventListener('storage', sync); };
  }, [cancelPending]);

  const persist = useCallback((next: RunnerRecord[], replaceUnreadable = false) => {
    if (!loaded.current) { setError('The saved watchlist is still loading.'); return false; }
    if (blocked.current && !replaceUnreadable) { setError('Saved data could not be read. Import a valid backup before making changes; the existing data has not been overwritten.'); return false; }
    if (next.length > MAX_RUNNERS) { setError(`This watchlist holds up to ${MAX_RUNNERS} runners. Remove one before adding another.`); return false; }
    try {
      const json = JSON.stringify(next);
      localStorage.setItem(STORAGE_KEY, json);
      rawSaved.current = json; blocked.current = false; setReadError(false);
      current.current = next; setRecords(next); setError('');
      return true;
    } catch {
      setError('Browser storage could not save this change. The last saved watchlist is still shown. Export a backup or clear storage before trying again.');
      return false;
    }
  }, []);

  const addRunner = useCallback((bond: Bond, observedAt?: number, risk?: SetupRisk) => {
    const runner = createRunnerRecord(bond, Math.floor(Date.now() / 1000), observedAt);
    if (!runner) { setError('Choose a Solana token with an identified trading pool to track.'); return false; }
    if (current.current.some(row => row.id === runner.id)) { setNotice('This token and pool are already in Runner watch.'); return false; }
    if (risk) runner.risk = risk;
    // A new watch must never inherit a response from a previous watch with the same identity.
    cancelMarketRefresh();
    if (!persist([...current.current, runner])) return false;
    setNotice(`${bond.symbol || bond.name || 'Token'} added to Runner watch on this device.`);
    return true;
  }, [persist, cancelMarketRefresh]);

  const removeRunner = useCallback((id: string) => {
    cancelMarketRefresh();
    riskRequests.current.get(id)?.abort();
    riskRequests.current.delete(id);
    riskAttempts.current.delete(id);
    setChecking(previous => { const next = new Set(previous); next.delete(id); return next; });
    if (persist(current.current.filter(row => row.id !== id))) setNotice('Runner removed from this device.');
  }, [persist, cancelMarketRefresh]);

  const updateRunner = useCallback((id: string, update: RunnerUpdate) => {
    const thresholds = [update.reviewBelowMarketCap, update.reviewBelowLiquidity];
    if (update.thesis.length > 1000 || thresholds.some(value => value !== null && (!Number.isFinite(value) || value < 0))) {
      setError('Keep the research note under 1,000 characters and use non-negative review levels, or leave them blank.'); return false;
    }
    if (!current.current.some(row => row.id === id)) { setError('This runner is no longer saved.'); return false; }
    if (!persist(current.current.map(row => row.id === id ? { ...row, ...update, thesis: update.thesis.trim() } : row))) return false;
    setNotice('Research note and review levels saved on this device.');
    return true;
  }, [persist]);

  const refresh = useCallback(async () => {
    if (!loaded.current || blocked.current || document.hidden || request.current || !current.current.length || Date.now() - lastAttempt.current < 5000) return;
    const controller = new AbortController();
    request.current = controller; lastAttempt.current = Date.now(); setRefreshing(true);
    try {
      const refreshed = await refreshRunnerRecords(current.current, controller.signal);
      if (controller.signal.aborted || !mounted.current) return;
      const byId = new Map(refreshed.map(row => [row.id, row]));
      persist(current.current.map(row => {
        const latest = byId.get(row.id);
        return latest ? { ...row, bond: latest.bond, initial: latest.initial, capBaseline: latest.capBaseline, observations: latest.observations,
          high: latest.high, milestones: latest.milestones, maxObservationGapSeconds: latest.maxObservationGapSeconds,
          lastAttemptAt: latest.lastAttemptAt, refreshError: latest.refreshError } : row;
      }));
    } catch (cause) {
      if (!controller.signal.aborted && mounted.current) setError(message(cause, 'Runner refresh failed. Saved observations are preserved.'));
    } finally {
      if (request.current === controller) { request.current = null; if (mounted.current) setRefreshing(false); }
    }
  }, [persist]);

  const checkRisk = useCallback(async (id: string) => {
    const record = current.current.find(row => row.id === id);
    if (!record || document.hidden || riskRequests.current.has(id) || blocked.current) return;
    if (Date.now() - (riskAttempts.current.get(id) ?? 0) < 10_000) { setNotice('Wait a few seconds before checking this runner again.'); return; }
    const controller = new AbortController();
    riskAttempts.current.set(id, Date.now()); riskRequests.current.set(id, controller);
    setChecking(previous => new Set(previous).add(id));
    try {
      const risk = await loadSetupRisk('solana', record.bond, controller.signal);
      if (!controller.signal.aborted && mounted.current) persist(current.current.map(row => row.id === id ?
        { ...row, risk: retainRiskFindings(row.risk, risk) } : row));
    } catch {
      if (!controller.signal.aborted && mounted.current) persist(current.current.map(row => row.id === id ? {
        ...row, risk: retainRiskFindings(row.risk, { checkedAt: Math.floor(Date.now() / 1000), checks: [
          { title: 'Risk source unavailable', detail: 'Current risk data could not be checked. Earlier adverse findings remain visible.', level: 'unknown' },
        ] }),
      } : row));
    } finally {
      if (riskRequests.current.get(id) === controller) {
        riskRequests.current.delete(id);
        if (mounted.current) setChecking(previous => { const next = new Set(previous); next.delete(id); return next; });
      }
    }
  }, [persist]);

  const importRecords = useCallback((input: string, replaceUnreadable = false) => {
    try {
      const imported = restoreRunnerRecords(input, Math.floor(Date.now() / 1000));
      const existing = new Set(current.current.map(row => row.id));
      const added = imported.filter(row => !existing.has(row.id));
      cancelMarketRefresh();
      if (!persist([...current.current, ...added], replaceUnreadable)) return false;
      setNotice(`Imported ${added.length} runner${added.length === 1 ? '' : 's'}. Existing entries were kept.`);
      return true;
    } catch (cause) { setError(`${message(cause, 'This watchlist file is invalid.')} No saved entries were changed.`); return false; }
  }, [persist, cancelMarketRefresh]);

  return { records, ready, error, notice, refreshing, paused, setPaused, checking, readError, addRunner, removeRunner,
    updateRunner, refresh, cancelPending, checkRisk, importRecords, setError,
    canExport: rawSaved.current !== null || records.length > 0,
    hasRunner: (mint: string, pool?: string) => records.some(row => row.bond.mint === mint && row.bond.pool === pool),
    exportJson: () => blocked.current && rawSaved.current !== null ? rawSaved.current : JSON.stringify(current.current, null, 2) };
}

export type RunnerWatchStore = ReturnType<typeof useRunnerWatch>;

function ObservationChart({ record, name }: { record: RunnerRecord; name: string }) {
  const rows = record.observations.filter(row => row.market.marketCap !== null && row.market.marketCap >= 0);
  if (rows.length < 2) return <p className={styles.waiting}>A second market-cap observation will start this chart.</p>;
  const first = rows[0].observedAt, last = rows.at(-1)!.observedAt;
  const values = rows.map(row => row.market.marketCap!);
  const min = Math.min(...values), max = Math.max(...values), range = max - min || Math.max(max * .02, 1);
  const points = rows.map(row => `${8 + (row.observedAt - first) / Math.max(last - first, 1) * 404},${84 - (row.market.marketCap! - min) / range * 66}`).join(' ');
  return <figure className={styles.chart}>
    <figcaption><span>Sampled market cap</span><span>{rows.length} observations</span></figcaption>
    <svg viewBox="0 0 420 104" role="img" aria-label={`${name}: ${rows.length} recent reported market-cap observations`}>
      <line x1="8" y1="86" x2="412" y2="86" className={styles.chartBase}/>
      <polyline fill="none" points={points} className={styles.chartLine}/>
      <text x="8" y="101">{new Date(first * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</text>
      <text x="412" y="101" textAnchor="end">{new Date(last * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</text>
    </svg>
  </figure>;
}

function RunnerCard({ record, store, copyAddress, now }: { record: RunnerRecord; store: RunnerWatchStore; copyAddress: (address: string) => Promise<void>; now: number }) {
  const summary = runnerSummary(record, Math.max(now, Math.floor(Date.now() / 1000)));
  const name = record.bond.name || record.bond.symbol || record.bond.mint.slice(0, 8);
  const market = summary.latest?.market;
  const [thesis, setThesis] = useState(record.thesis);
  const [cap, setCap] = useState(record.reviewBelowMarketCap?.toString() ?? '');
  const [liquidity, setLiquidity] = useState(record.reviewBelowLiquidity?.toString() ?? '');
  const [saved, setSaved] = useState(false);
  useEffect(() => { setThesis(record.thesis); setCap(record.reviewBelowMarketCap?.toString() ?? ''); setLiquidity(record.reviewBelowLiquidity?.toString() ?? ''); }, [record.thesis, record.reviewBelowMarketCap, record.reviewBelowLiquidity]);
  function save(event: FormEvent) {
    event.preventDefault();
    setSaved(store.updateRunner(record.id, { thesis, reviewBelowMarketCap: cap.trim() ? Number(cap) : null, reviewBelowLiquidity: liquidity.trim() ? Number(liquidity) : null }));
  }
  return <article className={styles.card} aria-label={`${name} runner watch`}>
    <header className={styles.cardHeader}>
      <div className={styles.identity}><TokenIcon url={record.bond.icon} mint={record.bond.mint} label={name} size={40}/><div><h3>{name}</h3><small>{record.bond.symbol ? record.bond.symbol + ' · ' : ''}Solana · Tracked {time(record.addedAt)}</small></div></div>
      <button type="button" className={styles.iconButton} onClick={() => store.removeRunner(record.id)} aria-label={`Remove ${name} from Runner watch`} title="Remove runner"><Trash2 size={16}/></button>
    </header>
    <div className={styles.reading}><span data-state={record.refreshError ? 'error' : summary.fresh ? 'fresh' : 'stale'}>{record.refreshError ? 'Refresh incomplete' : summary.fresh ? 'Recent observation' : summary.latest ? 'Saved observation' : 'Awaiting first quote'}</span>
      <small>{summary.latest ? `${summary.latest.source} · ${time(summary.latest.observedAt)}` : 'Open this watch to check the selected pool.'}</small></div>
    {record.refreshError && <p className={styles.warning}>{record.refreshError} Previous observations are retained.</p>}
    <div className={styles.capHero}><div><span>Reported market cap</span><strong>{money(market?.marketCap)}</strong><small>FDV {money(market?.fdv)} · separate valuation</small></div><div className={styles.capChange}><strong data-negative={(summary.capChangePct ?? 0) < 0} data-available={summary.capChangePct !== null}>{change(summary.capChangePct)}</strong><small>Market-cap change since first cap quote</small></div></div>
    <div className={styles.milestones} aria-label="Observed market-cap milestones">{summary.milestones.map(milestone => <div key={milestone.target} data-observed={milestone.observedAt !== null}><span>{milestone.observedAt !== null ? '✓ ' : ''}{money(milestone.target)}</span><small>{milestone.observedAt !== null ? `Observed ${time(milestone.observedAt)}` : 'Not observed'}</small></div>)}</div>
    <dl className={styles.metrics}>
      <div><dt>First observed cap</dt><dd>{money(summary.capBaseline?.market.marketCap)}</dd>{summary.capBaseline && <small>{time(summary.capBaseline.observedAt)} · {summary.capBaseline.source}</small>}</div>
      <div><dt>Observed high</dt><dd>{money(summary.high?.market.marketCap)}</dd></div>
      <div><dt>Pullback from observed high</dt><dd>{summary.drawdownPct === null ? 'Unavailable' : `${Math.abs(summary.drawdownPct).toFixed(1)}%`}</dd></div>
      <div><dt>Liquidity</dt><dd>{money(market?.liquidity)}</dd><small>{change(summary.liquidityChangePct)} since first observation</small></div>
      <div><dt>5m volume</dt><dd>{money(market?.volume)}</dd><small>{change(summary.volumeChangePct)} since first observation</small></div>
      <div><dt>5m buy-count share</dt><dd>{summary.buySharePct === null ? 'Unavailable' : `${summary.buySharePct.toFixed(1)}%`}</dd><small>Trades, not unique buyers</small></div>
    </dl>
    <ObservationChart record={record} name={name}/>
    <p className={styles.coverage}>{summary.hasGap ? 'There are gaps between observations. ' : ''}Highs and milestones cover saved observations only. Activity while this watch is closed is not recorded. Changes are not position returns.</p>
    {summary.reviewConditions.length > 0 && <div className={styles.review} role="status"><strong>Your review level was met</strong><ul>{summary.reviewConditions.map(condition => <li key={condition}>{condition}</li>)}</ul><small>Review flag only. No order is placed.</small></div>}
    <ProjectCheck bond={record.bond} network="solana" fresh={summary.fresh && !record.refreshError} risk={record.risk} checking={store.checking.has(record.id)} onCheckRisk={() => void store.checkRisk(record.id)}/>
    <details className={styles.plan}>
      <summary>My research note and review levels{record.thesis ? ' · note saved' : ''}</summary>
      <form onSubmit={save}>
        <label>Why am I watching this project?<textarea maxLength={1000} rows={3} value={thesis} onChange={event => { setThesis(event.target.value); setSaved(false); }} placeholder="The evidence I want to see develop…"/></label>
        <div className={styles.planInputs}><label>Review below market cap ($)<input type="number" min="0" step="any" inputMode="decimal" value={cap} onChange={event => { setCap(event.target.value); setSaved(false); }} placeholder="Optional"/></label><label>Review below liquidity ($)<input type="number" min="0" step="any" inputMode="decimal" value={liquidity} onChange={event => { setLiquidity(event.target.value); setSaved(false); }} placeholder="Optional"/></label></div>
        <p>These levels flag a fresh observation for review while this watch is open. They do not place trades or send background notifications.</p>
        <div className={styles.planSave}><button type="submit">Save research note</button>{saved && <small role="status">Saved on this device</small>}</div>
      </form>
    </details>
    <footer className={styles.actions}>
      <PoolChartButton className={styles.action} target={{ network: 'solana', mint: record.bond.mint, pool: record.bond.pool, name, icon: record.bond.icon, restrictBuying: true }}>Open chart<ArrowUpRight size={14}/></PoolChartButton>
      <LookupLink kind="token" address={record.bond.mint} className={styles.action}>Investigate<ArrowUpRight size={14}/></LookupLink>
      <button type="button" className={styles.action} onClick={() => void copyAddress(record.bond.mint)} aria-label={`Copy contract address for ${name}`}><Copy size={14}/>Copy CA</button>
    </footer>
  </article>;
}

export function TokenWatchlist({copyAddress}: {copyAddress: (address:string) => Promise<void>}) {
  const store = useRunnerWatch();
  return <RunnerWatch store={store} copyAddress={copyAddress}/>;
}

export default function RunnerWatch({ store, copyAddress }: { store: RunnerWatchStore; copyAddress: (address: string) => Promise<void> }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const fileInput = useRef<HTMLInputElement>(null);
  const [order,setOrder]=useState<'added'|'cap'|'liquidity'|'volume'|'name'>('added');
  const ordered=sortKnown(store.records,(record:RunnerRecord)=>{
    if(order==='added')return record.addedAt;
    if(order==='name')return record.bond.symbol||record.bond.name;
    const market=runnerSummary(record,now).latest?.market;
    return order==='cap'?market?.marketCap:market?.[order];
  },order==='name'?'asc':'desc');
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => { if (timer) clearInterval(timer); timer = undefined; store.cancelPending(); };
    const tick = () => { if (document.hidden) return; setNow(Math.floor(Date.now() / 1000)); if (!store.paused) void store.refresh(); };
    const visibility = () => { stop(); if (!document.hidden) { tick(); timer = setInterval(tick, 30_000); } };
    if (store.ready) visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => { stop(); document.removeEventListener('visibilitychange', visibility); };
  }, [store.ready, store.paused, store.refresh, store.cancelPending]);

  function download() {
    const url = URL.createObjectURL(new Blob([store.exportJson()], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url;
    link.download = `Proof-of-Touch-Runner-Watch-${new Date().toISOString().slice(0, 10)}${store.readError ? '-recovery' : ''}.json`;
    document.body.appendChild(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 2_000_000) { store.setError('Choose a watchlist JSON file smaller than 2 MB. No saved entries were changed.'); return; }
    try {
      const content = await file.text();
      // Validate before asking to replace any unreadable saved data.
      restoreRunnerRecords(content, Math.floor(Date.now() / 1000));
      const replace = store.readError && window.confirm('The saved watchlist could not be read. Replace the unreadable data with this validated import? Download a recovery copy first if you need to preserve the original.');
      if (store.readError && !replace) return;
      store.cancelPending(); store.importRecords(content, replace);
    } catch (cause) { store.setError(`${message(cause, 'This watchlist file could not be read.')} No saved entries were changed.`); }
  }
  return <section className={styles.workspace} aria-labelledby="runner-watch-title">
    <header className={styles.header}><div><h1 id="runner-watch-title">Token watchlist <span>{store.records.length}/{MAX_RUNNERS}</span></h1><p>Saved Solana pools and their observed market changes.</p></div>
      <div className={styles.toolbar}><button type="button" onClick={() => { setNow(Math.floor(Date.now() / 1000)); void store.refresh(); }} disabled={!store.ready || !store.records.length || store.refreshing || store.readError}><RefreshCw size={15} className={store.refreshing ? 'spin' : ''}/>{store.refreshing ? 'Checking…' : 'Refresh'}</button><button type="button" aria-pressed={store.paused} onClick={() => store.setPaused(!store.paused)}>{store.paused ? <Play size={15}/> : <Pause size={15}/>} {store.paused ? 'Resume updates' : 'Pause updates'}</button></div>
    </header>
    <div className={styles.storage}><p><span className={styles.liveDot} data-paused={store.paused}/>{store.paused ? 'Automatic updates paused.' : 'Checks about every 30 seconds while this watch is visible.'} Saved on this device; no monitoring while closed.</p><div><button type="button" onClick={download} disabled={!store.ready || !store.canExport}><Download size={14}/>{store.readError ? 'Download recovery copy' : 'Export JSON'}</button><button type="button" onClick={() => fileInput.current?.click()} disabled={!store.ready}><Upload size={14}/>Import JSON</button><input ref={fileInput} type="file" accept="application/json,.json" className={styles.fileInput} tabIndex={-1} aria-label="Import runner watchlist JSON" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void importFile(file); }}/></div></div>
    {store.error && <p className={styles.error} role="alert">{store.error}</p>}
    {store.notice && <p className={styles.notice} role="status">{store.notice}</p>}
    {!store.ready ? <p role="status">Loading saved runners…</p> : !store.records.length ? <div className={styles.empty}><Bookmark size={28}/><h3>Keep the tokens you want to follow.</h3><p>Open the Token scanner and select Watch on a Solana token. Your first fresh observation becomes the baseline.</p><a className="outline-button" href="/?view=market">Open market scanner</a><small>Up to {MAX_RUNNERS} selected pools. A $1M market-cap milestone records an observation, not a prediction.</small></div> : <><label className={styles.listSort}>Sort watchlist <select value={order} onChange={event=>setOrder(event.target.value as typeof order)}>
      <option value="added">Recently added</option><option value="cap">Highest observed market cap</option><option value="liquidity">Highest observed liquidity</option><option value="volume">Highest observed 5m volume</option><option value="name">Token name A–Z</option>
    </select></label><div className={styles.list}>{ordered.map(record => <RunnerCard key={record.id} record={record} store={store} copyAddress={copyAddress} now={now}/>)}</div></>}
  </section>;
}
