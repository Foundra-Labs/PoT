'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Clock3, Copy, Download, Eye, FileSearch, HelpCircle, RefreshCw, X } from 'lucide-react';
import { setupNetworks } from '@/lib/proof/newly-bonded';
import type { ScannerToken } from '@/lib/proof/token-scanner';
import type { TokenBrief } from '@/lib/proof/token-brief';
import { marketWindowBuyerCoverage } from '@/lib/proof/buyer-coverage.mjs';
import { savedAgo, updatedAgo } from '@/lib/proof/refresh-age.mjs';
import BuyerCoverageNote from './buyer-coverage-note';
import PoolChartButton from './pool-chart';
import TokenIcon from './token-icon';
import styles from './token-brief.module.css';

type Target = Pick<ScannerToken, 'network' | 'mint' | 'pool'>;
type BriefCheck = TokenBrief['checks'][number];
type HistoricalConcern = Pick<BriefCheck, 'title' | 'detail' | 'source' | 'url'> & { lastObservedAt: number };
type SavedBrief = { brief: TokenBrief; previous?: TokenBrief; concernHistory: HistoricalConcern[] };
const STORAGE = 'pot-token-briefs-v1';
const MAX_SAVED = 12;
const MAX_CONCERNS = 32;
const MAX_AGE = 90 * 86400;
const statusLabels = { complete: 'Sources returned', partial: 'Some sources returned', unavailable: 'Sources unavailable' };
const levelLabels = { concern: 'Concern', watch: 'Review', unknown: 'Unverified', observed: 'Reported' };
const checkIdentity = (check: Pick<BriefCheck, 'source' | 'title'>) => `${check.source || ''}:${check.title}`;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 });
const priceFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumSignificantDigits: 5 });
const money = (value: number | null | undefined) => value == null ? null : dollars.format(value);
const pct = (value: number | null) => value === null ? null : `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
const timestamp = (seconds: number) => new Date(seconds * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 2000): value is string => typeof value === 'string' && value.length <= max;
const numberOrNull = (value: unknown, signed = false) => value === null || typeof value === 'number' && Number.isFinite(value) && (signed || value >= 0);
const validTime = (value: unknown, now: number) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now + 30;
const targetKey = (target: Target) => `${target.network}:${target.network === 'solana' ? target.mint : target.mint.toLowerCase()}:${target.network === 'solana' ? target.pool : target.pool.toLowerCase()}`;
const sameTarget = (value: unknown, target: Target) => object(value) && value.network === target.network && text(value.mint, 128) && text(value.pool, 128) && targetKey(value as Target) === targetKey(target);
const safeUrl = (value: unknown) => {
  if (!text(value, 2048)) return undefined;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
};

/** Local receipts are untrusted input and must still describe this exact token and pool. */
function validateBrief(value: unknown, target: Target, now: number): TokenBrief | undefined {
  if (!object(value) || value.version !== 'token-brief-v1' || !sameTarget(value.target, target) ||
      !validTime(value.fetchedAt, now) || now - (value.fetchedAt as number) > MAX_AGE ||
      typeof value.cacheExpiresAt !== 'number' || !Number.isSafeInteger(value.cacheExpiresAt) || value.cacheExpiresAt < (value.fetchedAt as number) ||
      value.cacheExpiresAt > (value.fetchedAt as number) + 86400 || typeof value.cached !== 'boolean' ||
      !['complete', 'partial', 'unavailable'].includes(String(value.status)) ||
      !object(value.billing) || value.billing.mode !== 'preview' || value.billing.creditsCharged !== 0 ||
      !object(value.coverage) || !Number.isSafeInteger(value.coverage.available) || !Number.isSafeInteger(value.coverage.total) ||
      (value.coverage.available as number) < 0 || (value.coverage.total as number) > 100 || (value.coverage.available as number) > (value.coverage.total as number) ||
      !Array.isArray(value.checks) || value.checks.length > 80 || !Array.isArray(value.sources) || value.sources.length > 30 ||
      !Array.isArray(value.limitations) || value.limitations.length > 30 || !value.limitations.every(item => text(item))) return;
  if (!value.checks.every(check => object(check) && text(check.id, 200) && text(check.title, 300) && text(check.detail, 6000) &&
      ['concern', 'watch', 'unknown', 'observed'].includes(String(check.level)) &&
      (check.source === undefined || text(check.source, 200)) && (check.url === undefined || text(check.url, 2048)))) return;
  if (!value.sources.every(source => object(source) && text(source.id, 200) && text(source.label, 200) && text(source.detail, 6000) &&
      ['ok', 'partial', 'unavailable', 'unsupported'].includes(String(source.status)) && text(source.url, 2048) &&
      validTime(source.checkedAt, now) && (source.checkedAt as number) <= (value.fetchedAt as number) + 30 &&
      (source.attempts === undefined || Array.isArray(source.attempts) && source.attempts.length <= 2 && source.attempts.every(attempt =>
        object(attempt) && ['GeckoTerminal', 'DEX Screener'].includes(String(attempt.provider)) &&
        ['ok', 'partial', 'unavailable'].includes(String(attempt.status)) && text(attempt.detail, 6000) &&
        !!safeUrl(attempt.url) && validTime(attempt.checkedAt, now) && (attempt.checkedAt as number) <= (source.checkedAt as number))))) return;
  if (value.poolReadings !== undefined) {
    if (!Array.isArray(value.poolReadings) || value.poolReadings.length > 2 ||
        !value.poolReadings.every(r => object(r) && ['GeckoTerminal','DEX Screener'].includes(String(r.provider)) &&
          validTime(r.checkedAt, now) && (r.checkedAt as number) <= (value.fetchedAt as number) &&
          [r.priceUsd,r.liquidity].every(v => numberOrNull(v)) && object(r.volume) && object(r.txns) &&
          ['m5','h1','h24'].every(w => {
            const counts = (r.txns as Record<string, unknown>)[w];
            return numberOrNull((r.volume as Record<string, unknown>)[w]) && object(counts) &&
              [counts.buys,counts.sells].every(v => v === null || typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
          })) ||
        new Set(value.poolReadings.map(r => r.provider)).size !== value.poolReadings.length) return;
  }
  const market = value.market;
  if (market !== null) {
    if (!object(market) || !sameTarget(market, target) || !validTime(market.checkedAt, now) ||
        ![market.priceUsd, market.marketCap, market.fdv, market.liquidity, market.createdAt].every(item => numberOrNull(item)) ||
        !object(market.volume) || !object(market.change) || !object(market.txns) ||
        !['m5', 'h1', 'h24'].every(window => numberOrNull((market.volume as Record<string, unknown>)[window]) && numberOrNull((market.change as Record<string, unknown>)[window], true)) ||
        !['m5', 'h1'].every(window => {
          const counts = (market.txns as Record<string, unknown>)[window];
          return object(counts) && [counts.buys, counts.sells].every(count => count === null || typeof count === 'number' && Number.isSafeInteger(count) && count >= 0);
        }) || !Array.isArray(market.sources) || market.sources.length > 20 || !market.sources.every(source => text(source, 150)) ||
        !safeUrl(market.sourceUrl) || ![market.name, market.symbol, market.dex].every(item => item === undefined || text(item, 200))) return;
  }
  return value as unknown as TokenBrief;
}

function readSaved(target: Target): SavedBrief | undefined {
  try {
    const raw = localStorage.getItem(STORAGE);
    if (!raw || raw.length > 2_000_000) return;
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries) || entries.length > MAX_SAVED) return;
    const now = Math.floor(Date.now() / 1000);
    for (const entry of entries) {
      if (!object(entry)) continue;
      const brief = validateBrief(entry.brief, target, now);
      if (!brief || brief.status === 'unavailable' || brief.coverage.available === 0) continue;
      const previous = validateBrief(entry.previous, target, now);
      const prior = previous && previous.fetchedAt < brief.fetchedAt ? previous : undefined;
      const history = Array.isArray(entry.concernHistory) ? entry.concernHistory.slice(0, MAX_CONCERNS).filter((item): item is HistoricalConcern => object(item) && text(item.title, 300) && text(item.detail, 6000) &&
        (item.source === undefined || text(item.source, 200)) && (item.url === undefined || text(item.url, 2048)) && validTime(item.lastObservedAt, now) && (item.lastObservedAt as number) <= brief.fetchedAt) : [];
      return { brief, previous: prior, concernHistory: retainConcerns(history, prior, brief) };
    }
  } catch {}
}

/** Concern history is separate from current evidence; a missing result never clears it. */
function retainConcerns(history: HistoricalConcern[], ...briefs: (TokenBrief | undefined)[]): HistoricalConcern[] {
  const retained = new Map(history.map(item => [checkIdentity(item), item]));
  for (const brief of briefs) {
    if (!brief) continue;
    for (const check of brief.checks) {
      if (check.level !== 'concern') continue;
      const key = checkIdentity(check), existing = retained.get(key);
      if (!existing || existing.lastObservedAt <= brief.fetchedAt) retained.set(key, {
        title: check.title, detail: check.detail, source: check.source, url: check.url, lastObservedAt: brief.fetchedAt,
      });
    }
  }
  return [...retained.values()].sort((a, b) => b.lastObservedAt - a.lastObservedAt).slice(0, MAX_CONCERNS);
}

function saveBrief(entry: SavedBrief): boolean {
  try {
    const raw = localStorage.getItem(STORAGE);
    const existing: unknown = raw && raw.length < 2_000_000 ? JSON.parse(raw) : [];
    const kept = Array.isArray(existing) ? existing.filter(item => object(item) && object(item.brief) && !sameTarget(item.brief.target, entry.brief.target)).slice(0, MAX_SAVED - 1) : [];
    const serialized = JSON.stringify([entry, ...kept]);
    if (serialized.length > 2_000_000) localStorage.setItem(STORAGE, JSON.stringify([entry]));
    else localStorage.setItem(STORAGE, serialized);
    return true;
  } catch { return false; }
}

function CheckList({ checks, title, description }: { checks: BriefCheck[]; title: string; description: string }) {
  if (!checks.length) return null;
  return <section className={styles.checkSection}>
    <div className={styles.sectionHeading}><h3>{title}</h3><span>{checks.length}</span></div>
    <p className={styles.sectionNote}>{description}</p>
    <ul className={styles.checks}>{checks.map((check, index) => {
      const url = safeUrl(check.url);
      return <li key={`${check.id}:${index}`} data-level={check.level}>
        <div className={styles.checkHeading}>{check.level === 'concern' || check.level === 'watch' ? <AlertTriangle size={15}/> : check.level === 'unknown' ? <HelpCircle size={15}/> : <Eye size={15}/>}<h4>{check.title}</h4><span>{levelLabels[check.level]}</span></div>
        <p>{check.detail}</p>
        {check.source && <small>{url ? <a href={url} target="_blank" rel="noreferrer">{check.source}<ArrowUpRight size={11}/></a> : check.source}</small>}
      </li>;
    })}</ul>
  </section>;
}

function Changes({ brief, previous }: { brief: TokenBrief; previous?: TokenBrief }) {
  if (!previous || previous.fetchedAt >= brief.fetchedAt || !sameTarget(previous.target, brief.target)) return null;
  const before = previous.market, after = brief.market;
  const comparable = !!before && !!after && before.sourceUrl === after.sourceUrl && [...before.sources].sort().join('|') === [...after.sources].sort().join('|');
  const newConcerns = brief.checks.filter(check => check.level === 'concern' && !previous.checks.some(old => checkIdentity(old) === checkIdentity(check) && old.level === 'concern'));
  const unresolved = brief.checks.filter(check => check.level === 'unknown');
  const changes = comparable ? (['priceUsd', 'liquidity'] as const).flatMap(key => {
    const old = before[key], current = after[key];
    if (old === null || current === null) return [];
    const format = key === 'priceUsd' ? (value: number) => priceFormat.format(value) : (value: number) => dollars.format(value);
    return [{ key, label: key === 'priceUsd' ? 'Price' : 'Liquidity', before: format(old), after: format(current), delta: old > 0 ? pct((current - old) / old * 100) : undefined }];
  }) : [];
  return <section className={styles.changes}>
    <div className={styles.sectionHeading}><h3>Since your last brief</h3><Clock3 size={14}/></div>
    <p className={styles.sectionNote}>{timestamp(previous.fetchedAt)} → {timestamp(brief.fetchedAt)}</p>
    {changes.length ? <dl className={styles.changeGrid}>{changes.map(change => <div key={change.key}><dt>{change.label}</dt><dd><span>{change.before} → {change.after}</span>{change.delta && <strong>{change.delta}</strong>}</dd></div>)}</dl> : <p className={styles.sectionNote}>No comparable price or liquidity pair returned from the same market source.</p>}
    {newConcerns.length > 0 && <p><strong>Newly reported concerns:</strong> {newConcerns.map(check => check.title).join('; ')}.</p>}
    {unresolved.length > 0 && <p>Not read: {unresolved.slice(0, 3).map(check => check.title).join(', ')}{unresolved.length > 3 ? `, and ${unresolved.length - 3} more` : ''}.</p>}
    <small>Changes compare retrieved snapshots. Missing checks or unavailable providers do not clear earlier concerns.</small>
  </section>;
}

function EarlierConcerns({ brief, history }: { brief: TokenBrief; history: HistoricalConcern[] }) {
  const earlier = history.filter(item => !brief.checks.some(check => check.level === 'concern' && checkIdentity(check) === checkIdentity(item)));
  if (!earlier.length) return null;
  return <section className={styles.history}>
    <div className={styles.sectionHeading}><h3>Earlier concerns to recheck</h3><span>{earlier.length}</span></div>
    <p className={styles.sectionNote}>Historical findings, not confirmed resolved. Missing or unavailable current checks do not clear these concerns.</p>
    <ul>{earlier.map(item => {
      const url = safeUrl(item.url);
      return <li key={checkIdentity(item)}><details><summary><strong>{item.title}</strong><span>Resolution unconfirmed</span></summary><p>{item.detail}</p>{item.source && <small>{url ? <a href={url} target="_blank" rel="noreferrer">{item.source}<ArrowUpRight size={11}/></a> : item.source}</small>}</details><time dateTime={new Date(item.lastObservedAt * 1000).toISOString()}>Last reported in the receipt retrieved {timestamp(item.lastObservedAt)}</time></li>;
    })}</ul>
  </section>;
}

export default function TokenBriefDialog({ token, onClose, copyAddress }: {
  token: ScannerToken; onClose: () => void; copyAddress: (address: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const latest = useRef<SavedBrief | undefined>(undefined);
  const titleId = useId();
  const descriptionId = useId();
  const [report, setReport] = useState<SavedBrief>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [localSaved, setLocalSaved] = useState(true);
  const [poolWindow, setPoolWindow] = useState<'m5' | 'h1' | 'h24'>('h1');
  const [feedback, setFeedback] = useState('');
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const name = token.symbol || token.name || `${token.mint.slice(0, 5)}…${token.mint.slice(-4)}`;
  const brief = !error && report && now - report.brief.fetchedAt <= 120 ? report.brief : undefined;
  const market = brief?.market && now - brief.market.checkedAt <= 120 ? brief.market : null;
  const groups = useMemo(() => ({
    attention: brief?.checks.filter(check => check.level === 'concern' || check.level === 'watch') || [],
    reported: brief?.checks.filter(check => check.level === 'observed') || [],
    unknown: brief?.checks.filter(check => check.level === 'unknown') || [],
  }), [brief]);

  async function refresh() {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    setLoading(true); setReport(undefined); setError(''); setFeedback('');
    try {
      const params = new URLSearchParams({ network: token.network, mint: token.mint, pool: token.pool });
      const response = await fetch(`/api/token-brief?${params.toString()}`, { signal, cache: 'no-store', credentials: 'same-origin' });
      const raw = await response.text();
      if (raw.length > 1_000_000) throw new Error('The source response was too large to use. Try again.');
      let payload: unknown;
      try { payload = JSON.parse(raw); } catch { throw new Error('The evidence service did not return a readable brief. Try again.'); }
      if (!response.ok) throw new Error(object(payload) && text(payload.error, 500) ? payload.error : 'The evidence service is temporarily unavailable.');
      const next = validateBrief(payload, token, Math.floor(Date.now() / 1000));
      if (!next) throw new Error('The returned brief could not be verified for this exact token and pool.');
      const retrievedNow = Math.floor(Date.now() / 1000);
      setNow(retrievedNow);
      if (retrievedNow - next.fetchedAt > 120) throw new Error('The service returned an out-of-date brief. Refresh for current evidence.');
      if (signal.aborted || request.current !== controller) return;
      if (next.status === 'unavailable' || next.coverage.available === 0) {
        setError(`No usable source groups returned at ${timestamp(next.fetchedAt)}. Current evidence is unavailable.`);
        return;
      }
      const prior = latest.current;
      if (prior && next.fetchedAt < prior.brief.fetchedAt) {
        setError('The service returned an older snapshot. Refresh for current evidence.');
        return;
      }
      const saved: SavedBrief = { brief: next, previous: prior && next.fetchedAt > prior.brief.fetchedAt ? prior.brief : prior?.previous,
        concernHistory: retainConcerns(prior?.concernHistory || [], prior?.brief, next) };
      setReport(saved);
      latest.current = saved; setLocalSaved(saveBrief(saved));
    } catch (cause) {
      if (!controller.signal.aborted && request.current === controller) setError(signal.aborted ? 'The evidence request timed out. Try again.' : cause instanceof Error ? cause.message : 'Unable to retrieve token evidence.');
    } finally {
      if (request.current === controller) { request.current = null; if (!controller.signal.aborted) setLoading(false); }
    }
  }

  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    if (node && !node.open) node.showModal();
    document.body.style.overflow = 'hidden';
    const saved = readSaved(token);
    // Previous receipts support explicit historical comparisons only. Opening
    // Inspect always requests a current exact-token check.
    if (saved) latest.current = saved;
    void refresh();
    const clock = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => {
      window.clearInterval(clock);
      request.current?.abort(); request.current = null;
      node?.close(); document.body.style.overflow = overflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  async function copy(value: string, label: string) {
    try { await copyAddress(value); setFeedback(`${label} copied.`); }
    catch { setFeedback(`Could not copy ${label.toLowerCase()}. Select the address below to copy it.`); }
  }
  function exportReceipt() {
    if (!brief) return;
    const buyerCoverage = marketWindowBuyerCoverage(brief.market, 'h24', brief.status);
    const payload = { product: 'Proof of Touch', exportedAt: Math.floor(Date.now() / 1000), note: 'A source-backed research snapshot, not a buy score or contract clearance. Timestamps describe retrieval unless a source explicitly states otherwise. concernHistory is historical evidence retained separately from the current brief; lastObservedAt refers to the receipt retrieval time. buyerCoverage records the unique-buyer sample size, window, and partial flag when a count is present.', buyerCoverage, brief, previous: report?.previous, concernHistory: report?.concernHistory };
    const file = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a'); link.href = url;
    link.download = `proof-of-touch-${token.network}-${token.mint.slice(0, 10)}-${brief.fetchedAt}.json`;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback('Evidence receipt exported as JSON.');
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
  }}>
    <header className={styles.header}>
      <div className={styles.titleRow}><TokenIcon url={token.icon} mint={token.mint} network={token.network} label={name} size={42}/><div className={styles.title}><span>TOKEN BRIEF</span><h2 id={titleId}>{name}</h2><p>{token.name && token.name !== name ? `${token.name} · ` : ''}{setupNetworks[token.network]}</p></div><button type="button" className={styles.close} onClick={onClose} aria-label="Close token brief" autoFocus><X size={20}/></button></div>
      <div className={styles.headerMeta}><p id={descriptionId}>The evidence behind this token, with the gaps left visible.</p><span className={styles.free}>Preview · 0 credits</span></div>
    </header>
    <div className={styles.body}>
      {loading && <p className={styles.progress} role="status"><RefreshCw size={14} className="spin"/>Retrieving market data and supported risk sources…</p>}
      {error && <div className={styles.error} role="status"><AlertTriangle size={16}/><p>{error}</p></div>}
      {!brief && !loading && <div className={styles.empty}><FileSearch size={28}/><h3>{report && !error ? 'This brief needs a refresh.' : 'Evidence could not be retrieved.'}</h3><p>Request current evidence for this exact token and pool.</p><button type="button" onClick={() => void refresh()}><RefreshCw size={14}/>Try again</button></div>}
      {brief && <>
        <div className={styles.receiptStatus} data-partial={brief.status !== 'complete'}>
          <div><span className={styles.statusLabel}>{statusLabels[brief.status]}</span><strong>{brief.coverage.available}<span> / {brief.coverage.total}</span></strong><small>usable source groups</small></div>
          <div className={styles.retrieved}><span><Clock3 size={13}/>{brief.cached ? savedAgo(brief.fetchedAt * 1000) : updatedAgo(brief.fetchedAt * 1000)}</span><time dateTime={new Date(brief.fetchedAt * 1000).toISOString()}>{timestamp(brief.fetchedAt)}</time></div>
        </div>
        <Changes brief={brief} previous={report?.previous}/>
        <EarlierConcerns brief={brief} history={report?.concernHistory || []}/>
        <section className={styles.market}>
          <div className={styles.sectionHeading}><h3>Selected pool</h3><PoolChartButton target={{ network: token.network, mint: token.mint, pool: token.pool, name, icon: token.icon, restrictBuying: true }}>Open chart<ArrowUpRight size={12}/></PoolChartButton></div>
          {market ? <><BuyerCoverageNote className={styles.marketNote} coverage={marketWindowBuyerCoverage(market, 'h24', brief.status)} /><dl className={styles.metrics}>
            {market.priceUsd !== null && <div><dt>Price</dt><dd>{priceFormat.format(market.priceUsd)}</dd></div>}
            {money(market.marketCap) && <div><dt>Market cap</dt><dd>{money(market.marketCap)}</dd></div>}{money(market.fdv) && <div><dt>FDV</dt><dd>{money(market.fdv)}</dd></div>}{money(market.liquidity) && <div><dt>Liquidity</dt><dd>{money(market.liquidity)}</dd></div>}
            {money(market.volume.m5) && <div><dt>5m volume</dt><dd>{money(market.volume.m5)}</dd></div>}{(pct(market.change.m5) || pct(market.change.h1)) && <div><dt>5m / 1h price</dt><dd>{pct(market.change.m5)}{pct(market.change.m5) && pct(market.change.h1) ? ' / ' : ''}{pct(market.change.h1)}</dd></div>}
          </dl><p className={styles.marketNote}>Market data retrieved {timestamp(market.checkedAt)}. {market.sources.join(' · ')}. Market cap and FDV are separate.</p></> : <p className={styles.sectionNote}>Market data was unavailable for this exact pool. No substitute pool is shown.</p>}
          {brief.poolReadings && brief.poolReadings.length > 0 && <div className={styles.comparison}>
            <header><h4>Same pool across sources</h4><select aria-label="Market comparison window" value={poolWindow} onChange={e => setPoolWindow(e.target.value as typeof poolWindow)}>
              <option value="m5">5 minutes</option><option value="h1">1 hour</option><option value="h24">24 hours</option></select></header>
            <p>{brief.poolReadings.length === 1 ? 'Only one source returned a matching pool.' : 'Each source counts trades on its own update cycle.'}</p>
            <div tabIndex={0} role="region" aria-label="Pool readings by provider"><table><thead><tr><th>Source / retrieved</th><th>Price</th><th>Liquidity</th><th>Volume</th><th>Buys / sells</th></tr></thead>
              <tbody>{brief.poolReadings.map(r => <tr key={r.provider}><th scope="row">{r.provider === 'GeckoTerminal' ? <a href="https://www.coingecko.com/" target="_blank" rel="noreferrer">GeckoTerminal by CoinGecko</a> : r.provider}<small>{timestamp(r.checkedAt)}</small></th>
                <td>{r.priceUsd === null ? null : priceFormat.format(r.priceUsd)}</td><td>{money(r.liquidity)}</td><td>{money(r.volume[poolWindow])}</td>
                <td>{r.txns[poolWindow]?.buys != null && r.txns[poolWindow]?.sells != null ? `${r.txns[poolWindow].buys.toLocaleString()} / ${r.txns[poolWindow].sells.toLocaleString()}` : null}</td></tr>)}</tbody></table></div>
          </div>}
        </section>
        <div className={styles.findings}>
          <CheckList checks={groups.attention} title="What to investigate" description="Reported concerns and conditions that deserve a closer look."/>
          <CheckList checks={groups.reported} title="Reported observations" description="Facts returned by the sources. These do not establish that a token is safe."/>
          <CheckList checks={groups.unknown} title="Not read" description="These checks did not return a result."/>
        </div>
        {!brief.checks.length && <p className={styles.sectionNote}>No supported checks returned findings. Source coverage is shown below.</p>}
        <section className={styles.sources}>
          <div className={styles.sectionHeading}><h3>Sources &amp; retrieval times</h3><span>{brief.sources.length}</span></div>
          <p className={styles.sectionNote}>These times record retrieval, not when each provider last updated its underlying data.</p>
          <ul>{brief.sources.map((source, index) => {
            const url = safeUrl(source.url);
            return <li key={`${source.id}:${index}`}><div><strong>{url ? <a href={url} target="_blank" rel="noreferrer">{source.label}<ArrowUpRight size={11}/></a> : source.label}</strong><span data-status={source.status}>{source.status === 'ok' ? 'Returned' : source.status === 'partial' ? 'Partial' : source.status === 'unsupported' ? 'Unsupported' : 'Unavailable'}</span></div><p>{source.detail}</p><time dateTime={new Date(source.checkedAt * 1000).toISOString()}>Retrieved {timestamp(source.checkedAt)}</time>
              {source.attempts && source.attempts.length > 1 && <details className={styles.sourceHistory}><summary>Retrieval history</summary>{source.attempts.map((attempt, attemptIndex) => {
                const attemptUrl = safeUrl(attempt.url);
                return <div key={`${attempt.provider}:${attemptIndex}`}><strong>{attemptUrl ? <a href={attemptUrl} target="_blank" rel="noreferrer">{attempt.provider}<ArrowUpRight size={11}/></a> : attempt.provider}</strong><span>{attempt.status === 'ok' ? 'Returned' : attempt.status === 'partial' ? 'Partial' : 'Unavailable'}</span><p>{attempt.detail}</p><time dateTime={new Date(attempt.checkedAt * 1000).toISOString()}>{timestamp(attempt.checkedAt)}</time></div>;
              })}</details>}
            </li>;
          })}</ul>
        </section>
        <section className={styles.identifiers}>
          <div className={styles.sectionHeading}><h3>Exact identifiers</h3></div>
          <dl><div><dt>Token contract</dt><dd><code>{token.mint}</code><button type="button" onClick={() => void copy(token.mint, 'Token contract')} aria-label="Copy token contract"><Copy size={13}/></button></dd></div><div><dt>Selected pool</dt><dd><code>{token.pool}</code><button type="button" onClick={() => void copy(token.pool, 'Pool address')} aria-label="Copy pool address"><Copy size={13}/></button></dd></div></dl>
        </section>
        {brief.limitations.length > 0 && <details className={styles.limitations}><summary>Coverage limits <span>{brief.limitations.length}</span></summary><ul>{brief.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details>}
        {!localSaved && <p className={styles.sectionNote}>This device could not save the receipt. Export it to keep a copy.</p>}
      </>}
    </div>
    <footer className={styles.footer}><div><span className={styles.footerNote}>Preview · no credits charged</span><span className={styles.feedback} role="status">{feedback || (brief && localSaved && brief.status !== 'unavailable' ? 'Receipt saved on this device.' : 'Requests run only when you inspect or refresh.')}</span></div><div className={styles.footerActions}><button type="button" disabled={!brief} onClick={exportReceipt}><Download size={14}/>Export receipt</button><button type="button" className={styles.refreshButton} disabled={loading} onClick={() => void refresh()}><RefreshCw size={14} className={loading ? 'spin' : ''}/>{loading ? 'Checking…' : 'Refresh'}</button></div></footer>
  </dialog>;
}
