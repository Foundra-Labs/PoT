'use client';
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { STYLE_LENSES, traderStyles } from '@/lib/proof/trader-styles.mjs';
import styles from './trader-styles.module.css';

const short = (address: string) => address.slice(0, 6) + '…' + address.slice(-5);
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const duration = (minutes: number | null) => minutes == null ? 'Unresolved' : minutes < 60 ? Math.round(minutes) + 'm' : minutes < 1440 ? (minutes / 60).toFixed(1) + 'h' : (minutes / 1440).toFixed(1) + 'd';
type Profile = ReturnType<typeof traderStyles>[number];

function StyleSummary({ profile }: { profile: Profile }) {
  return <>
    <div className={styles.metrics}>
      <span>Observed trades<strong>{profile.trades}</strong></span><span>Tokens<strong>{profile.tokens}</strong></span>
      <span>Buy → first sale<strong>{duration(profile.medianExitMinutes)}</strong></span>
    </div>
    <div className={styles.bars}>{STYLE_LENSES.map(lens => {
      const score = (profile.scores as Record<string, number | null>)[lens.id];
      return <div key={lens.id}><span>{lens.name}</span><meter min='0' max='100' value={score ?? 0} aria-label={lens.name + ' observed token share'}/><strong>{score == null ? '—' : score + '%'}</strong></div>;
    })}</div>
    <small className={styles.note}>Percentages describe eligible sampled tokens. At least 3 tokens are required per measure.</small>
  </>;
}

export function WalletStyle({ report }: { report: any }) {
  const profile = useMemo(() => traderStyles([report])[0], [report]);
  if (!profile || report.example) return null;
  return <section className='term-panel' aria-label='Wallet trading style'>
    <div className='term-panel-title'><div><span className='term-kicker'>TRADING STYLE · OBSERVED SAMPLE</span><h3>{profile.primary}</h3></div><a className='outline-button' href='/?view=styles'>Compare traders<ArrowUpRight size={14}/></a></div>
    <StyleSummary profile={profile}/><p className={styles.note}>{profile.confidence} · Partial history. Quote flow is not realized profit or evidence of intent.</p>
  </section>;
}

export default function TraderStyles() {
  const [profiles, setProfiles] = useState<Profile[]>([]), [lens, setLens] = useState('volume');
  const [leaders,setLeaders]=useState<{name:string;address:string;sourceUrl:string}[]>([]),[leaderStamp,setLeaderStamp]=useState('');
  const [kolOnly,setKolOnly]=useState(false), [coverage,setCoverage]=useState('');
  const [query, setQuery] = useState(''), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0), [checkedAt, setCheckedAt] = useState('');
  useEffect(() => {
    let active = true;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 18000);
    setLoading(true); setError('');
    void fetch('/api/trader-styles', { signal: controller.signal, cache: 'no-store' }).then(async response => {
      const data = await response.json() as { profiles?: Profile[]; checkedAt?: string; leaders:typeof leaders; leaderTime:string; leaderStatus:string; marketUnavailable:boolean; pools:number; requested:number; trades:number; stale:boolean; error?: string };
      if (!response.ok || !Array.isArray(data.profiles)) throw new Error(data.error || 'Rankings are unavailable.');
      if (active) { setLeaders(data.leaders||[]);setLeaderStamp(data.leaderTime?(data.leaderStatus==='available'?'Updated ':'Cached ')+new Date(data.leaderTime).toLocaleString():'');setCoverage(data.marketUnavailable?'Trending-pool trade feed unavailable.':(data.stale?'Saved snapshot · ':'')+data.trades+' trades sampled across '+data.pools+' of '+data.requested+' trending Solana pools'); setProfiles(data.profiles); setCheckedAt(data.checkedAt || ''); }
    }).catch(error => { if (active) setError(controller.signal.aborted ? 'Loading timed out. Refresh to try again.' : error.message); })
      .finally(() => { clearTimeout(timer); if (active) setLoading(false); });
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [attempt]);
  const rows = profiles.filter(profile => (!kolOnly || profile.identity) && (profile.identity?.name + ' ' + profile.address).toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => lens==='volume' ? ((b as any).volume-(a as any).volume) : ((b.scores as any)[lens] ?? -1) - ((a.scores as any)[lens] ?? -1) || b.trades - a.trades);
  return <section className='workspace-stack'>
    <header className='workspace-heading'><div><h1>Trader styles</h1><p>Discover active wallets in trending Solana pools. Rank by sampled dollar volume or compare trading styles.</p></div><button className='outline-button' disabled={loading} onClick={() => setAttempt(value => value + 1)}><RefreshCw size={15} className={loading ? 'spin' : ''}/>Refresh</button></header>
    {leaders.length>0&&<details className="workspace-panel workspace-block"><summary>Current Kolscan leaderboard · {leaders.length} wallets</summary><small>{leaderStamp} · Provider order</small>{leaders.map(l=><div className={styles.receipt} key={l.address}><a href={'/?case=wallet&address='+l.address}>{l.name} ↗</a><code>{short(l.address)}</code><a href={l.sourceUrl} target="_blank" rel="noreferrer">Source</a></div>)}</details>}
    <div className={styles.lenses} role='group' aria-label='Rank traders by style'>{[{id:'volume',name:'Trading volume'},...STYLE_LENSES].map(option => <button key={option.id} aria-pressed={lens === option.id} onClick={() => setLens(option.id)}>{option.name}</button>)}</div>
    <p className={styles.note}>{STYLE_LENSES.find(option => option.id === lens)?.detail} {coverage} {checkedAt && '· '+new Date(checkedAt).toLocaleString()}</p>
    <label><input type="checkbox" checked={kolOnly} onChange={e=>setKolOnly(e.target.checked)}/> Published KOL / trader names only</label>
    <input className={styles.search} aria-label='Filter trader styles' placeholder='Filter by trader name or wallet' value={query} onChange={event => setQuery(event.target.value)}/>
    {error && <p className='workspace-error' role='alert'>{error}</p>}
    {loading && !profiles.length && <p role='status'>Sampling trending pools…</p>}
    {!loading && !rows.length && <div className='workspace-panel workspace-empty'><h2>No matching trader observations</h2><p>Try clearing the filters or refreshing for a newer pool sample.</p><a className='outline-button' href='/?view=terminal'>Find a trader<ArrowUpRight size={14}/></a></div>}
    <div className={styles.cards}>{rows.map((profile, index) => <article key={profile.address} className='workspace-panel workspace-block'>
      <header className={styles.head}><div><small>{lens==='volume' ? '$'+number.format(Math.round((profile as any).volume))+' sampled volume' : (profile.scores as any)[lens] == null ? 'Unranked · needs more observations' : '#' + (index + 1) + ' in this sample'}</small><h2>{profile.identity?.name || short(profile.address)}</h2><code>{short(profile.address)}</code></div><span className={styles.badge}>{profile.primary}</span></header>
      <StyleSummary profile={profile}/>
      <details className={styles.evidence}><summary>Evidence &amp; coverage · {profile.confidence}</summary>
        <p>{profile.freshBalances} fresh token balances · Snapshot {new Date(profile.at).toLocaleString()}.</p>
        {profile.identity && <a href={profile.identity.sourceUrl} target='_top' rel='noreferrer'>Name listed by {profile.identity.source}<ArrowUpRight size={13}/></a>}
        {Object.entries(profile.quotes).map(([unit, flow]: any) => (flow.spent || flow.received) && <p key={unit}>{unit}: {number.format(flow.spent)} spent · {number.format(flow.received)} received. Sample flow, not profit.</p>)}
        {profile.receipts.map((receipt: any) => <div className={styles.receipt} key={receipt.mint}><code>{short(receipt.mint)}</code><span>{duration(receipt.minutes)} buy → sale</span><a href={'https://solscan.io/tx/' + receipt.entry} target='_top' rel='noreferrer'>Buy receipt</a><a href={'https://solscan.io/tx/' + receipt.exit} target='_top' rel='noreferrer'>Sell receipt</a></div>)}
      </details>
      <a className='outline-button' href={'/?case=wallet&address=' + profile.address}>Investigate wallet<ArrowUpRight size={14}/></a>
    </article>)}</div>
    <details className='workspace-panel workspace-block'><summary>How the labels work</summary><p>Only decoded, observed buys and sells enter the measures. Transfers are not sales. Repeated snapshots are deduplicated. Wallets stay separate even when a public listing gives them the same name.</p><p>Fast exits measure an observed buy to its next sampled sale, not a complete holding period. Longer holds require an entry from zero and a balance read within 24 hours. Full transaction history, realized profit, promotion and intent remain unverified.</p>{checkedAt && <small>Checked {new Date(checkedAt).toLocaleString()}</small>}</details>
  </section>;
}
