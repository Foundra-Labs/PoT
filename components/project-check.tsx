'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, Loader2, RefreshCw, SearchCheck } from 'lucide-react';
import type { Bond, PoolSetup, SetupNetwork } from '@/lib/proof/newly-bonded';
import type { SetupRisk } from '@/lib/proof/setup-risk';
import { dexPaymentLabel, loadDexPayments, loadDexTokenDetails, type DexPayments, type DexTokenDetails } from '@/lib/proof/dex-token-details';
import { evidenceUrl, projectReview, type ProjectEvidence } from '@/lib/proof/project-check';
import styles from './project-check.module.css';

type Sources = { key: string; details: DexTokenDetails | null; payments: DexPayments | null };
function EvidenceRows({ rows }: { rows: ProjectEvidence[] }) {
  return <ul className={styles.evidence}>{rows.map((row, index) => <li key={row.title + index} data-level={row.level}>
    <div><strong>{row.title}</strong><span>{row.level === 'avoid' ? 'Material concern' : row.level === 'watch' ? 'Review' : row.level === 'unknown' ? 'Unknown' : 'Observed'}</span></div>
    <p>{row.detail}</p>
    {row.url && <a href={row.url} target='_blank' rel='noopener noreferrer'>{row.source || 'Source'}<ArrowUpRight size={12} aria-hidden='true'/></a>}
  </li>)}</ul>;
}

export default function ProjectCheck({ bond, network, fresh, risk, checking, onCheckRisk }: {
  bond: Bond | PoolSetup; network: SetupNetwork; fresh: boolean; risk?: SetupRisk; checking?: boolean; onCheckRisk?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Sources>();
  const key = network + ':' + bond.mint + ':' + attempt;
  const sources = result?.key === key ? result : undefined;
  const review = projectReview(bond, network, fresh, risk, Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (!open || sources) return;
    let active = true;
    void Promise.allSettled([
      loadDexTokenDetails(network, bond.mint, attempt > 0),
      loadDexPayments(network, bond.mint, attempt > 0),
    ]).then(([details, payments]) => {
      if (active) setResult({ key, details: details.status === 'fulfilled' ? details.value : null,
        payments: payments.status === 'fulfilled' ? payments.value : null });
    });
    return () => { active = false; };
  }, [open, sources, key, network, bond.mint, attempt]);

  const paymentLabel = sources ? dexPaymentLabel(sources.payments) : 'Loading promotion evidence…';
  const paid = sources?.payments?.orders.some(order => order.paidAt !== null) || (sources?.payments?.paidBoosts ?? 0) > 0 ||
    (sources?.details?.activeBoosts ?? 0) > 0;

  return <details className={styles.panel} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span className={styles.title}><SearchCheck size={17} aria-hidden='true'/>Project check</span>
      <span className={styles.verdict} data-critical={review.critical}>{review.concerns.length ? review.concerns.length + ' concern' + (review.concerns.length === 1 ? '' : 's') : 'Evidence to review'}</span>
      <ChevronDown size={15} aria-hidden='true'/>
    </summary>
    {open && <div className={styles.body}>
      <p className={styles.intro}>Check the activity, the control risks, and the story behind this token.</p>
      <div className={styles.counts} aria-label='Evidence summary'>
        <span><strong>{review.observed.length}</strong> observations</span>
        <span data-concern={review.concerns.length > 0}><strong>{review.concerns.length}</strong> concerns</span>
        <span><strong>{review.unknown}</strong> open checks</span>
      </div>
      <section><h3>Demand and liquidity</h3><EvidenceRows rows={review.marketEvidence}/></section>
      <section>
        <div className={styles.sectionHeader}><h3>Wallets and control</h3>
          {onCheckRisk && <button type='button' onClick={onCheckRisk} disabled={checking}>
            <RefreshCw size={13} className={checking ? 'spin' : ''} aria-hidden='true'/>{checking ? 'Checking…' : 'Check risk'}
          </button>}
        </div>
        {risk && <p className={styles.timestamp}>Risk source checked {new Date(risk.checkedAt * 1000).toLocaleString()}{review.riskFresh ? '' : ' · needs refresh'}</p>}
        <EvidenceRows rows={review.riskEvidence}/>
        <p className={styles.note}>A buying cluster or a later sale does not by itself establish common control or manipulation.</p>
      </section>
      <section>
        <div className={styles.sectionHeader}><h3>Promotion and project proof</h3>
          {sources && <button type='button' onClick={() => setAttempt(value => value + 1)}><RefreshCw size={13} aria-hidden='true'/>Reload sources</button>}
        </div>
        {!sources ? <p className={styles.loading} role='status'><Loader2 size={14} className='spin'/>Loading listed sources…</p> : <>
          <div className={styles.promotion} data-paid={!!paid}>
            <strong>{paymentLabel}</strong>
            {sources.details?.activeBoosts != null && <span>{sources.details.activeBoosts} active boosts reported</span>}
            <p>{paid ? 'Paid visibility is present. It does not verify organic demand, project quality, or fraud.' :
              sources.payments === null ? 'Promotion coverage is unavailable; this does not establish unpaid demand.' :
              'This is the returned order sample, not proof that all attention is organic.'}</p>
          </div>
          {sources.details?.about?.description && <div className={styles.claim}>
            <span>Listed description · unverified claim</span><p>{sources.details.about.description}</p>
          </div>}
          {sources.details?.about?.links.length ? <div className={styles.links}>
            {sources.details.about.links.flatMap(link => { const url = evidenceUrl(link.url); return url ? [
              <a key={url} href={url} target='_blank' rel='noopener noreferrer'>{link.label}<ArrowUpRight size={12} aria-hidden='true'/></a>
            ] : []; })}
          </div> : <p className={styles.note}>No matching project links were returned. That alone does not establish fraud or a lack of potential.</p>}
          {sources.details && <p className={styles.timestamp}>Listed sources checked {new Date(sources.details.checkedAt).toLocaleString()}</p>}
        </>}
        <ul className={styles.questions}>{review.questions.map(question => <li key={question}>{question}</li>)}</ul>
        <p className={styles.note}>Judge the claim being made: a meme/community token and a promised working product need different evidence. A high activity score cannot settle either case.</p>
      </section>
    </div>}
  </details>;
}
