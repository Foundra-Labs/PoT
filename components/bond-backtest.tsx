'use client';

import { useState } from 'react';
import persistenceRows from '@/lib/proof/bond-persistence.json';
import { persistencePeriods, persistenceResult, type PersistenceRow } from '@/lib/proof/bond-persistence';
import archive from '@/lib/proof/bond-backtest.json';
import { evaluate, fitResearchScreen, previousScreen, rateInterval, scoredEntry, validationStart, type HistoricalRow, type Screen } from '@/lib/proof/bond-backtest';
import LookupLink from './lookup-link';
import styles from './newly-bonded.module.css';
import base from './bond-replay.module.css';

const setups = (archive.rows as HistoricalRow[]).flatMap(scoredEntry);
const fitted = fitResearchScreen(setups);
const persistence = persistencePeriods.map(period => ({ ...period, ...persistenceResult(persistenceRows as PersistenceRow[], period.start, period.end) }));
const initial: Screen = previousScreen;
const pct = (v: number | null) => v === null ? '—' : (v * 100).toFixed(1) + '%';
const periods = ['Jun 23 – Jul 5', 'Jul 7 – Jul 12'];
const inputs = [
  { key: 'score', label: 'Minimum score', values: [0,40,50,60,70,80,90] },
  { key: 'liquidity', label: 'Minimum liquidity', values: [10000,15000,25000,40000,50000,75000,100000] },
  { key: 'marketCap', label: 'Minimum entry market cap', values: [0,100000,150000,250000] },
  { key: 'buyShare', label: 'Minimum 5m buy share', values: [0,45,50,55,60,65,70] },
] as const;

export default function Backtest() {
  const [rule, setRule] = useState(initial);
  const [later, setLater] = useState(false);
  const [group, setGroup] = useState('removed-hit');
  const [limit, setLimit] = useState(10);
  const sample = setups.filter(e => (e.at >= validationStart) === later);
  const { baseline, candidate, kept } = evaluate(sample, rule);
  const prior = evaluate(sample, previousScreen).candidate;
  const interval = (r: typeof prior) => {
    const bounds = rateInterval(r.hits, r.misses);
    return bounds ? pct(bounds.low) + '–' + pct(bounds.high) : '—';
  };
  const keptMints = new Set(kept.map(e => e.mint));
  const [decision,outcome] = group.split('-');
  const audit = sample.filter(e => keptMints.has(e.mint) === (decision === 'kept') && e.outcome === outcome);
  return <section className={styles.compare} aria-label="Backtest setup filters">
    <header><h2>Runner filter backtest</h2><span>Solana · PumpSwap</span></header>
    <p>Which early setups went on to touch $1M market cap? Compare the live ranking’s entry rules with a stricter screen at minute five.</p>
    <div className={styles.tabs} aria-label="Research presets">
      <button onClick={() => {setRule(previousScreen);setLimit(10);}}>Original screen</button>
      <button onClick={() => {setRule(fitted);setLimit(10);}}>Load stricter research rule</button>
    </div>
    <div className={styles.btInputs}>{inputs.map(i => <label key={i.key}>{i.label}<select value={rule[i.key] ?? 0} onChange={e => {
      setRule({ ...rule, [i.key]: Number(e.target.value) }); setLater(false); setLimit(10);
    }}>{i.values.map(v => <option key={v} value={v}>{(i.key === 'liquidity' || i.key === 'marketCap') ? '$'+v.toLocaleString() : i.key === 'buyShare' ? v+'%' : v}</option>)}</select></label>)}</div>
    <div className={styles.tabs} aria-label="Evaluation period">
      <button aria-pressed={!later} onClick={() => {setLater(false);setLimit(10);}}>Explore earlier launches</button>
      <button aria-pressed={later} onClick={() => {setLater(true);setLimit(10);}}>Test on later launches</button>
    </div>
    <p>{periods[Number(later)]}, 2026 UTC · {sample.length} baseline setups</p>
    <div className={styles.compareScroll}><table><thead><tr><th>Outcome</th><th>Baseline</th><th>Original screen</th><th>Your filter</th></tr></thead>
      <tbody>{[
        ['Qualified setups',sample.length,prior.hits+prior.misses+prior.unknown,kept.length],['Reached $1M',baseline.hits,prior.hits,candidate.hits],
        ['No $1M observed',baseline.misses,prior.misses,candidate.misses],['Incomplete follow-up',baseline.unknown,prior.unknown,candidate.unknown],
        ['Hit rate¹',pct(baseline.rate),pct(prior.rate),pct(candidate.rate)],
        ['95% hit-rate interval',interval(baseline),interval(prior),interval(candidate)],
      ].map(([title,a,b,c]) => <tr key={title}><th scope="row">{title}</th><td>{a}</td><td>{b}</td><td>{c}</td></tr>)}</tbody></table></div>
    <p role="status"><strong>{baseline.misses-candidate.misses} observed misses filtered out · {baseline.hits-candidate.hits} runners filtered out</strong></p>
    <p>¹ Hits divided by hits plus observed misses. A token can gain value and still miss this target. This measures target detection, not trade profit.</p>
    <details className={base.method}><summary>Inspect individual outcomes</summary>
      <label>Show <select value={group} onChange={e => {setGroup(e.target.value);setLimit(10);}}>
        {['removed','kept'].flatMap(d => ['hit','miss','unknown'].map(o => <option key={d+o} value={d+'-'+o}>{d==='kept'?'Kept':'Filtered out'} · {o==='hit'?'reached $1M':o==='miss'?'no $1M observed':'incomplete'}</option>))}
      </select></label>
      {!audit.length && <p>No matching launches.</p>}
      {audit.slice(0,limit).map(e => <p key={e.mint}><LookupLink kind="token" address={e.mint}>{e.mint.slice(0,7)}…{e.mint.slice(-5)}</LookupLink> · Score {e.score} · Liquidity ${Math.round(e.liquidity).toLocaleString()} · Buys {e.buyShare.toFixed(1)}%</p>)}
      {audit.length>limit && <button onClick={() => setLimit(limit+20)}>Show more ({audit.length-limit} remaining)</button>}
    </details>
    <section className={base.method} id="buying-persistence"><h3>Does buying persist into minute ten?</h3>
      <p>Fixed experiment on the original 60-score, $25K-liquidity screen. Buys must outnumber sells in both five-minute windows, with at least ten trades in each. Counts can include repeat wallets.</p>
      <div className={styles.compareScroll}><table><thead><tr><th>Decision sample</th><th>Screen</th><th>Hits / classified</th><th>Hit rate</th><th>Incomplete</th></tr></thead>
      <tbody>{persistence.flatMap(p => (['original','sustained'] as const).map(arm => {
        const r = p[arm], n = r.hit + r.miss;
        return <tr key={p.label+arm}><th scope="row">{p.label}</th><td>{arm === 'original' ? 'Original' : 'Sustained buying'}</td>
          <td>{r.hit} / {n}</td><td>{pct(n ? r.hit/n : null)}</td><td>{r.unknown}</td></tr>;
      }))}</tbody></table></div>
      <p>Both groups start at the same second reading, 10–12 minutes after migration, and exclude prior observed $1M touches. Follow-up runs for 24 hours. The newer archive entries begin July 13, near the end of collection. Partial histories limit what they can establish.</p></section>
    <details className={base.method}><summary>How the stricter rule was selected</summary>
      <p>Only earlier launches select the preset. Among 36 combinations of score, liquidity and entry market cap, a rule must keep at least 80% of the original screen’s earlier runners and have 20 classified outcomes. The highest lower bound of the Wilson 95% interval wins. The original screen stays in place unless that bound improves.</p>
      <p>Intervals describe sampling uncertainty among classified launches. Shared market conditions, missing outcomes and testing multiple rules can add uncertainty. The later period has already been examined. A fresh period is needed before promoting a rule to live use.</p>
    </details>
    <details className={base.method}><summary>Data, eligibility and limitations</summary>
      <p>One entry per mint using the first complete matching pool snapshot 5–6 minutes after migration, with reported cap below $1M. The baseline applies the current score engine’s eligibility checks to that snapshot. Historical wallet, bundle and later risk flags are excluded.</p>
      <p>A hit requires a later reported market cap of at least $1M within 24 hours of entry. A miss requires readings into the final hour with no internal gap over one hour. Brief spikes can be missed. Incomplete paths without a recorded hit are shown separately. Missing entry data excludes a pool entirely.</p>
      <p>Samples around the July 3 collection outage are excluded. A gap before July 7 keeps earlier outcome windows separate from later entries. Repeatedly tuning to the later period turns it into exploratory data. Live ranking is unchanged.</p>
      <a href={'https://huggingface.co/datasets/Slinky21/Pumpfun_Memecoin_Corpus/tree/'+archive.source} target="_blank" rel="noreferrer">Historical data · Slink Dev’s PumpFun corpus</a>
    </details>
  </section>;
}
