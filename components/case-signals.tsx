'use client';
import MintPostResults from './mint-post-results';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Clock3, Loader2, Search, X } from 'lucide-react';
import LookupLink, { type OpenLookup } from './lookup-link';
import { ACTIONS, POST_WINDOWS, activityFilter, activityPatterns, comparePost, transferFilter } from '@/lib/proof/case-signals.mjs';
import { tokenPostQueries, type XSearchPost } from '@/lib/proof/x-search';
import type { TokenPostSearch } from '@/lib/proof/social-live';
import { buildXEvidence, observedMintEvents, xEvidenceReceipt, type GrokEvidenceSummary, type XEvidenceTable as XEvidenceModel } from '@/lib/proof/x-evidence';
import XEvidenceTable from './x-evidence-table';
import { ClaimLine } from './cited-claim';
import { presentPattern } from '@/lib/proof/cited-claim.mjs';

export type CaseFilters = { enabled: string[]; ignored: string[]; mint: string };
const display = (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 3, notation: Math.abs(value) >= 100000 ? 'compact' : 'standard' }).format(value);
const date = (value: string | number) => new Date(value).toLocaleString();
const short = (value: string) => value.length > 14 ? value.slice(0, 5) + '…' + value.slice(-4) : value;
const activityLabel: Record<string, string> = { buy: 'Buys', sell: 'Sells', receive: 'Transfers in', send: 'Transfers out' };
const windowLabel = (minutes: number) => minutes < 60 ? minutes + ' min' : minutes === 1440 ? '24 hours' : minutes / 60 + ' hour' + (minutes === 60 ? '' : 's');

type SharedProps = { report: any; filters: CaseFilters; posts: any[]; name: (wallet: string) => string; token: (mint: string) => string; ignore: (signature: string) => void; onLookup: OpenLookup };
export function CaseFiltersPanel({ filters, assets, token, update, total, visible }: { filters: CaseFilters; assets: string[]; token: (mint: string) => string; update: (filters: CaseFilters) => void; total: number; visible: number }) {
  const [open, setOpen] = useState(false);
  const count = ACTIONS.length - filters.enabled.length + filters.ignored.length + Number(filters.mint !== 'all');
  return <section className='case-filters'>
    <div className='case-filter-head'><button className='outline-button' aria-expanded={open} onClick={() => setOpen(!open)}>Activity filters{count ? ' · ' + count + ' active' : ''}</button><small>{visible} of {total} position events shown</small>{count > 0 && <button className='term-text' onClick={() => update({ enabled: [...ACTIONS], ignored: [], mint: 'all' })}>Reset</button>}</div>
    {open && <div className='case-filter-body'>
      <div className='case-chips' aria-label='Visible activity types'>{ACTIONS.map(side => <button key={side} className={filters.enabled.includes(side) ? 'active' : ''} aria-pressed={filters.enabled.includes(side)} onClick={() => update({ ...filters, enabled: filters.enabled.includes(side) ? filters.enabled.filter(value => value !== side) : [...filters.enabled, side] })}>{activityLabel[side]}</button>)}</div>
      {assets.length > 0 && <label>Token<select value={filters.mint} onChange={e => update({ ...filters, mint: e.target.value })}><option value='all'>All observed tokens</option>{assets.map(mint => <option key={mint} value={mint}>{token(mint)}</option>)}</select></label>}
      {filters.ignored.length > 0 && <details><summary>{filters.ignored.length} ignored transaction receipts</summary><div className='case-chips'>{filters.ignored.map(signature => <button key={signature} onClick={() => update({ ...filters, ignored: filters.ignored.filter(value => value !== signature) })}>Restore {short(signature)} <X size={12}/></button>)}</div></details>}
      <p className='term-muted'>The same filters drive the brief, positions, patterns, X comparisons, and funds map.</p>
    </div>}
  </section>;
}

async function call(body: any) {
  const result = await fetch('/api/terminal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data: any = await result.json();
  if (!result.ok) throw Error(data.error || 'The post lookup failed.');
  return data;
}

export function XPostAnalytics({ report, filters, posts, name, token, ignore, onLookup, updatePosts, initialReceipt = null, onEvidence }: SharedProps & { updatePosts: (posts: any[]) => void; initialReceipt?: ReturnType<typeof xEvidenceReceipt> | null; onEvidence?: (receipt: ReturnType<typeof xEvidenceReceipt> | null) => void }) {
  const [url, setUrl] = useState(''), [selected, setSelected] = useState('');
  const [minutes, setMinutes] = useState(60), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const [search, setSearch] = useState<TokenPostSearch>();
  const [evidence, setEvidence] = useState<XEvidenceModel | null>(initialReceipt?.table ?? null);
  const [summary, setSummary] = useState<GrokEvidenceSummary | null>(initialReceipt?.summary ?? null);
  const [summaryPending, setSummaryPending] = useState(false);
  const queries = report.kind === 'token' && !report.example ? tokenPostQueries(report.address, report.metadata?.[report.address]?.symbol) : null;
  const current = posts.find(row => row.post.id === selected) || posts[0];
  const post = current?.post;
  const scan = current?.scan?.minutes === minutes ? current.scan : null;
  const inputEvents = scan?.events || report.events || [];
  const events = activityFilter(inputEvents, filters);
  const transfers = transferFilter(scan?.transfers || report.flow?.transfers || [], report.address, filters, inputEvents);
  const comparison = post ? comparePost(post, minutes, events, transfers, report.address) : null;
  const profile = report.identities?.[report.address]?.socialUrl;
  const matchesProfile = post?.handle && profile?.split('/').at(-1)?.toLowerCase() === post.handle.toLowerCase();
  const metrics = post?.metrics || {};
  useEffect(() => { setSelected(''); setError(''); setUrl(''); setSearch(undefined); }, [report.address]);

  function track(post: any) {
    const existing = posts.find(row => row.post.id === post.id);
    updatePosts([{ ...existing, post: { ...existing?.post, ...post } }, ...posts.filter(row => row.post.id !== post.id)].slice(0, 6));
    setSelected(post.id);
  }
  async function discover() {
    if (!queries || !report.ticket || busy) return;
    setError(''); setBusy('Searching recent X posts');
    try {
      const result = await call({ action: 'x-search', ticket: report.ticket });
      const table: XEvidenceModel | null = result.evidence ?? (result.search ? buildXEvidence({
        mint: report.address, search: result.search, cashtag: queries.cashtag,
        collisions: queries.cashtag ? null : undefined, observed: observedMintEvents(report),
      }) : null);
      setSearch(result.search);
      setEvidence(table);
      if (!table) { onEvidence?.(null); return; }
      if (result.grokConfigured && table.rows.length) {
        setSummary(null); setSummaryPending(true); onEvidence?.(xEvidenceReceipt(table, null));
        try {
          const follow = await call({ action: 'x-evidence-summary', ticket: report.ticket });
          const next = follow.evidence ?? table;
          const written = follow.summary ?? { status: 'unavailable', error: 'Grok summary unavailable.' };
          setEvidence(next); setSummary(written); onEvidence?.(xEvidenceReceipt(next, written));
        } catch (cause: any) {
          const failed = { status: 'unavailable' as const, error: cause.message || 'Grok summary unavailable.' };
          setSummary(failed); onEvidence?.(xEvidenceReceipt(table, failed));
        } finally { setSummaryPending(false); }
      } else {
        const written = result.grokConfigured ? { status: 'skipped' as const, reason: 'No posts were retrieved to summarize.' } : { status: 'unconfigured' as const };
        setSummary(written); onEvidence?.(xEvidenceReceipt(table, written));
      }
    } catch (error: any) { setError(error.message); }
    finally { setBusy(''); }
  }
  async function add() {
    if (!url.trim() || busy || !report.ticket) return;
    setError(''); setBusy('Reading public X post');
    try {
      const { post } = await call({ action: 'x-post', ticket: report.ticket, url });
      track(post); setUrl('');
    } catch (error: any) { setError(error.message); }
    finally { setBusy(''); }
  }
  async function read() {
    if (!post || busy || !report.ticket) return;
    setError(''); setBusy('Reading finalized activity around the post');
    try {
      const result = await call({ action: 'x-scan', ticket: report.ticket, url: post.url, minutes });
      updatePosts(posts.map(row => row.post.id === post.id ? {
        post: result.post?.source === 'post-id' && row.post.source !== 'post-id' ? row.post : { ...row.post, ...result.post },
        scan: result.scan,
      } : row));
    } catch (error: any) { setError(error.message); }
    finally { setBusy(''); }
  }

  return <div className='signal-section'>
    <section className='term-panel'><span className='term-kicker'>POST AND TRADE TIMING</span><h3>X post analytics</h3><p>Compare a public post with buys, sells, and wallet movements on either side of its timestamp.</p>
      {queries && <div className='signal-discovery'>
        <div className='signal-search-actions'>
          <button className='primary-button' type='button' disabled={!report.ticket || !!busy || search?.status === 'unconfigured'} onClick={discover}><Search size={15}/>Find token posts</button>
          <a className='outline-button' href={xSearchLink('"' + report.address + '"')} target='_blank' rel='noreferrer'>Contract address on X <ArrowUpRight size={14}/></a>
          {queries.cashtag && <a className='outline-button' href={xSearchLink(queries.cashtag)} target='_blank' rel='noreferrer'>{queries.cashtag} on X <ArrowUpRight size={14}/></a>}
        </div>
        <p className='term-muted'>Exact mint is searched first, then the cashtag. Each query asks for at most 10 recent posts. Cashtag-only posts can refer to another token with the same ticker.</p>
        {search && !evidence && <div aria-live='polite'>
          {search.status === 'unconfigured' && <p className='term-muted'>Connect X API access to load posts here. You can open the searches on X and paste a post link below.</p>}
          {search.status === 'unavailable' && <p className='term-muted'>X recent search is unavailable. Use the searches on X or try again shortly.</p>}
          {search.status === 'partial' && <p className='term-muted'>X returned partial coverage.</p>}
          {(search.status === 'available' || search.status === 'partial') && <p className='term-muted'>{search.posts.length ? 'Recent X search results.' : 'No matches in the returned sample.'}{search.capped && ' More results may exist.'}</p>}
        </div>}
        {evidence && <XEvidenceTable table={evidence} summary={summary} summaryPending={summaryPending} onAnalyze={search ? id => { const post = search.posts.find(row => row.id === id); if (post) track(post); } : undefined}/>}
        {search && !evidence && <MintPostResults posts={search.posts} render={items=><div className='signal-search-results'>{items.map(result => <article key={result.id}>
          <div className='signal-search-actions'><PostMatch post={result}/><span className='term-muted'>{result.handle ? '@' + result.handle + ' · ' : ''}{date(result.createdAt)}</span></div>
          <p>{result.excerpt}</p>
          <div className='signal-search-actions'>
            <button className='outline-button' type='button' disabled={!!busy} onClick={() => track(result)}>Analyze post</button>
            <a href={result.url} target='_blank' rel='noreferrer'>Open on X <ArrowUpRight size={14}/></a>
          </div>
        </article>)}</div>}/>}
      </div>}
      <form className='signal-form' onSubmit={e => { e.preventDefault(); void add(); }}><input type='url' aria-label='Public X post link' placeholder='https://x.com/name/status/…' value={url} onChange={e => setUrl(e.target.value)} autoCapitalize='none' spellCheck={false}/><button className='primary-button' disabled={!report.ticket || !url.trim() || !!busy}><Search size={15}/>Add post</button></form>
      {!report.ticket && <p className='term-muted'>Open a live case to retrieve X posts and search their transaction windows.</p>}
      {error && <p className='term-alert' role='alert'>{error}</p>}{busy && <p className='term-progress' role='status'><Loader2 className='spin' size={16}/>{busy}…</p>}
    </section>
    {post && comparison && <>
      <section className='term-panel signal-post'><div className='term-panel-title'><div><span className='term-kicker'>POST SOURCE</span><h3>{post.author || 'Post time anchor'}</h3>{post.handle && <span>@{post.handle}</span>}</div><a href={post.url} target='_blank' rel='noreferrer'>Open on X<ArrowUpRight size={14}/></a></div>
        {posts.length > 1 && <label>Tracked post<select value={post.id} onChange={e => setSelected(e.target.value)}>{posts.map(row => <option key={row.post.id} value={row.post.id}>{row.post.handle ? '@' + row.post.handle : 'Post'} · {date(row.post.createdAt)}</option>)}</select></label>}
        <p>{date(post.createdAt)} · {post.source === 'x-api' ? 'X API' : post.source === 'x-oembed' ? 'Public X embed' : 'Timestamp from post ID'}</p>
        {matchesProfile && <span className='term-tag observed'>Matches the case’s public directory handle</span>}
        {post.source === 'post-id' && <p className='term-muted'>X did not return content or author metadata. This link supplies a time anchor.</p>}
        {post.excerpt && <blockquote>{post.excerpt}</blockquote>}
        {post.match ? <PostMatch post={post}/> : report.kind === 'token' && post.excerpt?.includes(report.address) && <span className='term-tag observed'>Exact mint appears in the excerpt</span>}
        <div className='signal-metrics'>{[['Likes', 'like_count'], ['Replies', 'reply_count'], ['Reposts', 'retweet_count'], ['Quotes', 'quote_count'], ['Views', 'impression_count']].map(([label, key]) => <div key={key}><strong>{metrics[key] == null ? '—' : display(metrics[key])}</strong><span>{label}</span></div>)}</div>
        <p className='term-muted'>{Object.keys(metrics).length ? 'Public engagement captured ' + date(post.fetchedAt) + '.' : 'Public engagement counters were unavailable from this source.'}</p>
        <button className='term-text' disabled={!!busy} onClick={() => updatePosts(posts.filter(row => row.post.id !== post.id))}>Remove from case<X size={13}/></button>
      </section>
      <section className='term-panel'><div className='term-panel-title'><div><span className='term-kicker'>OBSERVED ACTIVITY</span><h3>Before and after</h3></div><button className='outline-button' disabled={!!busy || !report.ticket} onClick={read}><Clock3 size={15}/>Scan around post</button></div>
        <div className='signal-controls'><label>Each side<select value={minutes} onChange={e => setMinutes(Number(e.target.value))}>{POST_WINDOWS.map(value => <option key={value} value={value}>{windowLabel(value)}</option>)}</select></label><span className='term-tag'>{scan ? 'Targeted finalized scan' : 'Saved case sample'}</span></div>
        <PostTimeline comparison={comparison}/>
        <div className='signal-window-grid'>{(['before', 'after'] as const).map(side => {
          const value = comparison[side], scope = scan?.coverage?.[side];
          const available = !scan || scope?.source !== 'unavailable';
          const sol = report.kind === 'wallet' && (scope ? scope.solAvailable : !!report.flow);
          const signatures = [...new Set([...value.events, ...value.transfers].map((row: any) => row.signature))];
          return <article key={side}><h4>{side === 'before' ? 'Before the post' : 'After the post'}</h4><p>{available ? value.entries + ' buys · ' + value.exits + ' sells · ' + value.wallets + ' trading wallets' : 'Window unavailable'}</p>{sol && <p><span className='term-green'>+{display(value.solIn)} SOL in</span> <span className='term-red'>−{display(value.solOut)} SOL out</span></p>}<p className='term-muted'>{scope ? scope.decoded + ' transactions decoded' + (scope.capped ? ' · sample cap or partial reads' : '') + (scope.open ? ' · window still open' : '') : 'Existing case records in this time range'}{value.inferred ? ' · ' + value.inferred + ' inferred trades' : ''}</p>
            {signatures.length > 0 && <details><summary>{signatures.length} transaction receipts</summary><div className='signal-receipts'>{signatures.slice(0, 12).map(signature => {
              const event = value.events.find((row: any) => row.signature === signature);
              return <div key={signature}><span>{event ? <><LookupLink kind='wallet' address={event.wallet} onOpen={onLookup}>{name(event.wallet)}</LookupLink> · <LookupLink kind='token' address={event.mint} onOpen={onLookup}>{token(event.mint)}</LookupLink></> : 'Wallet transfer'}</span><a href={'https://solscan.io/tx/' + signature} target='_blank' rel='noreferrer'>{short(signature)}<ArrowUpRight size={12}/></a><button className='term-text' onClick={() => ignore(signature)}>Ignore</button></div>;
            })}</div></details>}
          </article>;
        })}</div>
        {!scan && comparison.sameSecond.events.length + comparison.sameSecond.transfers.length > 0 && <p className='term-muted'>Same-second records are displayed at the post marker and excluded from the before/after counts.</p>}
        <p className='term-muted'>Counts describe the returned sample. Timing is evidence of sequence. Motive and coordination require additional evidence.</p>
      </section>
    </>}
  </div>;
}

function xSearchLink(query: string) {
  return 'https://x.com/search?' + new URLSearchParams({ q: query, f: 'live' }).toString();
}

function PostMatch({ post }: { post: XSearchPost }) {
  return <span className={'term-tag ' + (post.match === 'address' ? 'observed' : 'inferred')}>
    {post.match === 'address' ? (post.cashtagMatch ? 'Exact CA + cashtag' : 'Exact CA') : 'Cashtag only'}
  </span>;
}

function PostTimeline({ comparison }: { comparison: any }) {
  const points = [comparison.before, comparison.sameSecond, comparison.after].flatMap(bucket => [...bucket.events, ...bucket.transfers.map((row: any) => ({ ...row, side: 'transfer' }))]);
  const x = (time: string) => Math.min(564, Math.max(36, 300 + (Date.parse(time) - comparison.anchor) / (comparison.minutes * 60000) * 264));
  return <svg viewBox='0 0 600 116' className='signal-timeline' role='img' aria-label='Sampled buys, sells, and transfers around the X post timestamp'>
    {[27, 51, 75].map(y => <line key={y} x1='36' x2='564' y1={y} y2={y} stroke='#324a3d'/>)}<line x1='300' x2='300' y1='11' y2='87' stroke='#c4f563' strokeDasharray='4 3'/>
    {points.map((row, i) => <circle key={row.id + ':' + i} cx={x(row.time)} cy={row.side === 'buy' ? 27 : row.side === 'sell' ? 51 : 75} r='3.5' fill={row.side === 'buy' ? '#c4f563' : row.side === 'sell' ? '#f49aa1' : '#9bbbc4'}><title>{activityLabel[row.side] || 'Transfer'} · {date(row.time)}</title></circle>)}
    <text x='36' y='105' fill='#a8bbae' fontSize='12'>Earlier</text><text x='300' y='105' fill='#c4f563' fontSize='12' textAnchor='middle'>X post</text><text x='564' y='105' fill='#a8bbae' fontSize='12' textAnchor='end'>Later</text>
  </svg>;
}

export function ActivityPatternPanel({ report, filters, posts, name, token, ignore, onLookup }: SharedProps) {
  const [minutes, setMinutes] = useState(15), [scope, setScope] = useState('all');
  const waves = activityPatterns(activityFilter(report.events || [], filters), { minutes, posts: posts.map(row => row.post), cohorts: report.cohorts, funding: report.funding?.groups || [], positions: report.positions });
  const visible = waves.filter(row => scope === 'all' || row.postContext === scope);
  return <section className='term-panel signal-section'><div className='term-panel-title'><div><span className='term-kicker'>ACCUMULATION & DISTRIBUTION</span><h3>Repeated buying and selling</h3></div><span className='term-tag'>{visible.length} patterns</span></div>
    <p>Compare one token at a time. Each pattern requires at least three transactions, and at least two dominant-side trades in different slots. The dominant side accounts for two-thirds of the observed token quantity.</p>
    <div className='signal-controls'><label>Activity window<select value={minutes} onChange={e => setMinutes(Number(e.target.value))}>{[15, 60, 360].map(value => <option key={value} value={value}>{windowLabel(value)}</option>)}</select></label>{posts.length > 0 && <label>Post context<select value={scope} onChange={e => setScope(e.target.value)}><option value='all'>All patterns</option><option value='outside'>Outside tracked posts</option><option value='near'>Near tracked posts</option></select></label>}</div>
    <div className='signal-pattern-grid'>{visible.slice(0, 24).map(wave => {
      const view = presentPattern(wave);
      return <article key={wave.id}><div className='term-panel-title'><span className={'term-tag ' + view.trade.status}>{view.trade.label}</span><span className='term-muted'><LookupLink kind='token' address={wave.mint} onOpen={onLookup}>{token(wave.mint)}</LookupLink></span></div>
      <ClaimLine claim={view.trade}/><ClaimLine claim={view.intent}/>
      <h4>{wave.wallets.length === 1 ? 'Repeated activity by one wallet' : wave.wallets.length + ' wallets on the dominant side'}</h4><p>{date(wave.from)} → {date(wave.to)} · {wave.signatures.length} transactions · {wave.slots} slots</p>
      <div className='signal-bias-bar' role='img' aria-label={Math.round(wave.buyShare * 100) + ' percent of observed token quantity was bought'}><span style={{ width: wave.buyShare * 100 + '%' }}/><i/></div>
      <div className='signal-bias-labels'><span className='term-green'>{display(wave.bought)} bought</span><span className='term-red'>{display(wave.sold)} sold</span></div>
      <p>{wave.postContext === 'near' ? 'Near a tracked post' : wave.postContext === 'outside' ? 'Outside tracked post windows' : 'No posts tracked for this case'} · {wave.sameSlot} same-slot cohorts · {wave.sharedSenders} shared sender groups</p>
      {wave.holdingsRead > 0 && <p className='term-muted'>Current balance: {display(wave.holding)} units across {wave.holdingsRead} of {wave.wallets.length} dominant-side wallets read.</p>}
      <details><summary>Wallets and evidence {wave.inferred ? '· ' + wave.inferred + ' inferred trades' : ''}</summary><div className='lookup-participants'>{wave.wallets.slice(0, 12).map(wallet => <LookupLink key={wallet} kind='wallet' address={wallet} onOpen={onLookup}>{name(wallet)}</LookupLink>)}</div><div className='signal-receipts'>{wave.signatures.slice(0, 12).map(signature => <div key={signature}>{report.example ? <span>Fictional receipt</span> : <a href={'https://solscan.io/tx/' + signature} target='_blank' rel='noreferrer'>{short(signature)}<ArrowUpRight size={12}/></a>}<button className='term-text' onClick={() => ignore(signature)}>Ignore</button></div>)}</div></details>
    </article>;
    })}</div>
    {!visible.length && <p className='term-muted'>No pattern meets this rule in the filtered sample. Try a longer window or restore activity types.</p>}
    <p className='term-muted'>These are buying and selling patterns in the sampled records. Wallet relationships and intent remain separate questions.</p>
  </section>;
}
