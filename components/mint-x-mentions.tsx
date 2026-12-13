'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { sparkline } from '@/lib/proof/feed-chart.mjs';
import { mentionSummary, rankMintPosts } from '@/lib/proof/mint-x-mentions.mjs';
import { demoCapacityMessage } from '@/lib/proof/scanner-summary.mjs';
import styles from './mint-quick-check.module.css';

const claimIds = new Set(['lp-burned', 'mint-revoked', 'dev-held', 'no-team']);
export type MentionClaim = { id: string; label: string };
export type Mentions = {
  kind: 'mentions'; mint: string; checkedAt: string; from: string; to: string; partial: boolean;
  matches: { id: string; createdAt: string; excerpt?: string; metrics?: { likes: number; reposts: number }; claims?: MentionClaim[]; tx?: string; author?: { followers: number; joinedAt: string; name?: string; handle?: string } }[];
};
const metric = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const dateLabel = (value: string) => new Date(value).toLocaleString([], {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function isMentions(value: unknown, mint: string): value is Mentions {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<Mentions>;
  return result.kind === 'mentions' && result.mint === mint && typeof result.partial === 'boolean' &&
    date(result.checkedAt) && date(result.from) && date(result.to) &&
    Array.isArray(result.matches) && result.matches.length <= 10 && result.matches.every(row => row &&
      typeof row.id === 'string' && /^[1-9][0-9]{12,19}$/.test(row.id) && date(row.createdAt) &&
      (row.excerpt === undefined || (typeof row.excerpt === 'string' && row.excerpt.length > 0 && row.excerpt.length <= 280)) &&
      (row.metrics === undefined || (row.metrics && metric(row.metrics.likes) && metric(row.metrics.reposts))) &&
      (row.tx === undefined || /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.tx)) &&
      (row.claims === undefined || (Array.isArray(row.claims) && row.claims.length <= 4 && row.claims.every(claim =>
        claim && claimIds.has(claim.id) && typeof claim.label === 'string' && claim.label.length > 0 && claim.label.length < 40))));
}

function MentionChart({ matches, mint }: { matches: Mentions['matches']; mint: string }) {
  const summary = mentionSummary(matches);
  const line = sparkline(summary.volume.map(row => row.count));
  const source = 'https://x.com/search?q=' + encodeURIComponent('"' + mint + '"') + '&src=typed_query&f=live';
  const young = summary.lowFollower;
  return <div className={styles.chipRow}>
    {line ? <svg viewBox={'0 0 ' + line.width + ' ' + line.height} role="img" aria-label="Mentions by hour" className={styles.spark}><polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={line.points} /></svg> : null}
    <span>{matches.length} posts</span>
    {summary.ranked[0] ? <span><a href={summary.ranked[0].href} target="_blank" rel="noopener noreferrer">{summary.ranked[0].engagement} likes and reposts</a>{summary.ranked[0].followers !== null ? ' · ' + summary.ranked[0].followers + ' followers' : ''}</span> : null}
    {young ? <span>{young.count} of {young.sample} are new or small accounts. <a href={source} target="_blank" rel="noopener noreferrer">X search</a></span> : null}
  </div>;
}

function ageOf(iso: string) {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 3600) return Math.max(1, Math.floor(seconds / 60)) + 'm';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h';
  return Math.floor(seconds / 86400) + 'd';
}

export default function MintXMentions({ mint, onComplete }: { mint: string; onComplete?: (value: Mentions | null) => void }) {
  const [result, setResult] = useState<Mentions | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const search = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setProblem('');
    try {
      const response = await fetch('/api/mint-x-mentions?mint=' + encodeURIComponent(mint), {
        method: 'POST', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]), cache: 'no-store',
      });
      const value: unknown = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && isMentions(value, mint)) setResult(value);
      else if (response.status === 429) {
        const minutes = value && typeof value === 'object' && 'retryMinutes' in value ? value.retryMinutes : 1;
        setProblem(demoCapacityMessage(minutes));
      } else setProblem('X source unavailable');
    } catch {
      if (!controller.signal.aborted) setProblem('X source unavailable');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  }, [mint]);

  useEffect(() => { if (result || problem) onComplete?.(result); }, [result, problem, onComplete]);

  const leading = result?.matches.reduce<Mentions['matches'][number] | null>((best, post) => {
    const m = post.metrics;
    if (!m || m.likes + m.reposts === 0) return best;
    return best?.metrics && best.metrics.likes + best.metrics.reposts >= m.likes + m.reposts ? best : post;
  }, null);

  return <section className="pot-card" aria-label="X mentions">
    <h3>X mentions</h3>
    <p className={styles.meta}>Exact mint references only. A mention is not a verified trade or endorsement.</p>
    {!result && <button type="button" className={styles.marketButton} onClick={search} disabled={busy}>
      {busy ? 'Checking X…' : problem ? 'Try X again' : 'Check X mentions'}
    </button>}
    <div aria-live="polite">
      {problem && <p>{problem}</p>}
      {result && <>
        <p>{result.matches.length
          ? result.matches.length + (result.matches.length === 1 ? ' exact-mint mention found.' : ' exact-mint mentions found.')
          : 'No exact-mint mention was found in this response.'}</p>
        <p className={styles.meta}>Searched {dateLabel(result.from)} to {dateLabel(result.to)}.
          {result.partial && ' Limited sample; more posts may exist.'}</p>
        {result ? <MentionChart matches={result.matches} mint={mint} /> : null}
        {leading?.metrics && <p><strong>Most engaged in this sample: </strong>
          <a href={'https://x.com/i/web/status/' + leading.id} target="_blank" rel="noopener noreferrer">{leading.metrics.likes} likes · {leading.metrics.reposts} reposts ↗</a>
        </p>}
        {Boolean(result.matches.length) && <ul className="pot-list">{result.matches.map(post => <li key={post.id} className="pot-post">
          {post.excerpt ? <p style={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' }}>{post.excerpt}</p> : null}
          <p className={styles.meta}>{post.author?.name || 'Post'}{post.author?.handle ? ' @' + post.author.handle : ''}
            {post.author ? ' · ' + post.author.followers.toLocaleString('en-US') + ' followers' : ''}
            {' · '}<time dateTime={post.createdAt}>{ageOf(post.createdAt)}</time>
            {' · '}<a href={'https://x.com/i/web/status/' + post.id} target="_blank" rel="noopener noreferrer">View post</a>
          </p>
        </li>)}</ul>}
      </>}
    </div>
    <p className={styles.meta}><a href={'https://x.com/search?q=' + encodeURIComponent('"' + mint + '"') + '&f=live'}
      target="_blank" rel="noopener noreferrer">Search this mint directly on X ↗</a></p>
  </section>;
}

export function XSpotlight({ mint, onComplete }: { mint: string; onComplete?: (value: Mentions | null) => void }) {
  const [result, setResult] = useState<Mentions | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(true);
  const done = useRef('');
  const complete = useRef(onComplete);
  complete.current = onComplete;
  useEffect(() => {
    if (!mint || done.current === mint) return undefined;
    done.current = mint;
    const stop = new AbortController();
    setBusy(true);
    setProblem('');
    setResult(null);
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
    void (async () => {
      try {
        const cached = await fetch('/api/mint-x-mentions?mint=' + encodeURIComponent(mint), { cache: 'no-store', signal });
        const first: unknown = await cached.json();
        if (stop.signal.aborted) return;
        if (cached.ok && isMentions(first, mint)) {
          setResult(first);
          complete.current?.(first);
          return;
        }
        const response = await fetch('/api/mint-x-mentions?mint=' + encodeURIComponent(mint), { method: 'POST', cache: 'no-store', signal });
        const value: unknown = await response.json();
        if (stop.signal.aborted) return;
        if (response.ok && isMentions(value, mint)) {
          setResult(value);
          complete.current?.(value);
        } else {
          setProblem('X source unavailable');
          complete.current?.(null);
        }
      } catch {
        if (!stop.signal.aborted) {
          setProblem('X source unavailable');
          complete.current?.(null);
        }
      } finally {
        if (!stop.signal.aborted) setBusy(false);
      }
    })();
    return () => stop.abort();
  }, [mint]);
  const ranked = rankMintPosts(result?.matches || []);
  const lead = ranked[0];
  const search = 'https://x.com/search?q=' + encodeURIComponent('"' + mint + '"') + '&src=typed_query&f=live';
  const excerpt = lead?.excerpt ? lead.excerpt.slice(0, 280) : '';
  return <section className="pot-card pot-spotlight" data-x-spotlight="1" aria-label="X post spotlight">
    <h2 className="pot-card__title">X post spotlight</h2>
    <p className={styles.meta}>A mention is not an endorsement.</p>
    <div aria-live="polite">
      {busy ? <p className="pot-cell__note">Reading exact-mint posts</p> : null}
      {!busy && lead ? <>
        <p><b>{lead.author?.name || 'Post'}</b>{lead.author?.handle ? ' @' + lead.author.handle : ''}</p>
        {lead.author ? <p className={styles.meta}>{lead.author.followers.toLocaleString('en-US')} followers</p> : null}
        {excerpt ? <p>{excerpt}</p> : null}
        <p className={styles.meta}>
          {lead.metrics ? lead.metrics.likes.toLocaleString('en-US') + ' likes · ' + lead.metrics.reposts.toLocaleString('en-US') + ' reposts · ' : ''}
          <time dateTime={lead.createdAt}>{ageOf(lead.createdAt)}</time>
          {' · '}<a href={'https://x.com/i/web/status/' + lead.id} target="_blank" rel="noopener noreferrer">View post</a>
        </p>
      </> : null}
      {!busy && !lead ? <p>No exact-mint posts yet</p> : null}
      {problem && !busy ? <p>{problem}</p> : null}
    </div>
    <p className={styles.meta}><a href={search} target="_blank" rel="noopener noreferrer">Search X for this mint</a></p>
  </section>;
}
