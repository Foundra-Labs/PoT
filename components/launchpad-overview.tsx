'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Layers3, RefreshCw } from 'lucide-react';
import TokenIcon from './token-icon';
import s from './launchpad-overview.module.css';

interface Launch {
  network: string;
  mint: string;
  launchpad: string;
  name?: string;
  symbol?: string;
  url?: string;
  iconUrl?: string;
}
interface Source {
  name: string;
  network: string;
  status: 'ok' | 'unavailable';
}
interface Feed {
  rows: Launch[];
  sources: Source[];
  checkedAt: string;
}

function sourceKey(network: string, name: string) {
  return network + ':' + name;
}

export default function LaunchpadOverview() {
  const panel = useRef<HTMLElement>(null);
  const [feed, setFeed] = useState<Feed>();
  const [selection, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let near = false;
    let started = false;
    const controller = new AbortController();
    async function load() {
      if (!near || started || document.visibilityState === 'hidden') return;
      started = true;
      setBusy(true);
      try {
        const response = await fetch('/api/launchpad-feed', { signal: controller.signal });
        if (!response.ok) throw new Error();
        const result = await response.json() as Feed;
        if (!Array.isArray(result.rows) || !Array.isArray(result.sources)) throw new Error();
        if (!controller.signal.aborted) {
          setFeed(result);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      near = entry.isIntersecting;
      void load();
    }, { rootMargin: '120px' });
    if (observer && panel.current) observer.observe(panel.current);
    else { near = true; void load(); }
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', load);
    };
  }, [refresh]);

  const sources = feed?.sources ?? [];
  const pads = new Map<string, Source>();
  for (const source of sources) {
    if (source.name !== 'Jupiter launches') pads.set(sourceKey(source.network, source.name), source);
  }
  for (const row of feed?.rows || []) {
    pads.set(sourceKey(row.network, row.launchpad), { network: row.network, name: row.launchpad, status: 'ok' });
  }
  const choices = [...pads.values()];
  const active = choices.find(source => sourceKey(source.network, source.name) === selection);
  const unavailable = sources.filter(source => source.status === 'unavailable');
  const filtered = (feed?.rows ?? []).filter(row => !selection || sourceKey(row.network, row.launchpad) === selection);
  const checkedAt = feed && new Date(feed.checkedAt);
  const [limit, setLimit] = useState(6);

  return <section id="launchpads" ref={panel} aria-labelledby="launchpad-title" className={s.panel}>
    <header className={s.header}><div><div className={s.eyebrow}><Layers3 size={14}/>Launch discovery</div>
      <h2 id="launchpad-title">Across the launchpads</h2></div>
      <button type="button" className={s.refresh} onClick={() => setRefresh(value => value + 1)} disabled={busy}><RefreshCw size={14}/> Refresh</button>
    </header>
    {sources.length > 0 && <div className={s.filters} role="group" aria-label="Filter by launchpad">
      <button type="button" aria-pressed={!selection} onClick={() => { select(''); setLimit(6); }}>All pads</button>
      {choices.map(source => {
        const key = sourceKey(source.network, source.name);
        return <button type="button" key={key} title={source.network + ' · ' + source.status} aria-pressed={selection === key}
          onClick={() => { select(key); setLimit(6); }}>{source.name}</button>;
      })}
    </div>}
    {filtered.length > 0 ? <ul className={s.list}>{filtered.slice(0, limit).map(row => {
      const name = row.name || row.symbol || row.mint.slice(0, 8);
      const content = <><TokenIcon url={row.iconUrl} label={name} size={32}/>
        <span className={s.identity}><strong>{name}</strong><small>{row.symbol ? '$' + row.symbol.replace(/^\$/, '') + ' · ' : ''}{row.network}</small></span>
        <span className={s.pad}>{row.launchpad}</span></>;
      return <li key={sourceKey(row.network, row.launchpad) + ':' + row.mint}>{row.url && /^https:\/\//i.test(row.url) ?
        <a href={row.url} target="_blank" rel="noreferrer">{content}<ArrowUpRight size={14}/></a> : <div>{content}</div>}</li>;
    })}</ul> : <p role="status" className={s.empty}>{failed ? 'Launch feed unavailable. Refresh to retry.' : !feed ? 'Loading launch feeds…' : active?.status === 'unavailable' ? active.name + ' is unavailable.' : !active && sources.length > 0 && unavailable.length === sources.length ? 'Launch sources are currently unavailable.' : 'No launches returned for this view.'}</p>}
    {filtered.length > limit && <button className={s.more} type="button" onClick={() => setLimit(value => value + 6)}>Show more launches</button>}
    {feed && <div className={s.status} role="status">
      {failed && <span>Refresh failed. Showing the last response.</span>}
      {checkedAt && Number.isFinite(checkedAt.valueOf()) && <span>Checked <time dateTime={feed.checkedAt}>{checkedAt.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</time></span>}
      {unavailable.length > 0 && <span>Unavailable · {unavailable.map(source => source.name).join(', ')}</span>}
    </div>}
  </section>;
}
