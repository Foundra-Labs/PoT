'use client';
import { useEffect, useState } from 'react';

type Reason = { severity: string; text: string; account: string | null; signature: string | null; slot: number | null; href: string | null };
type Verdict = { level: string; summary: string; reasons: Reason[]; thirdParty: string; coinGecko?: { title: string; note: string; attribution: string | null; lines: { label: string; text: string }[] } | null };

const labels: Record<string, string> = { avoid: 'Avoid', caution: 'Caution', failed: 'Unverified' };
const order = ['avoid', 'caution', 'failed'];

function ReasonLine({ row }: { row: Reason }) {
  return <li>
    <span>{row.text}</span>
    {row.slot != null && <small>slot {row.slot}</small>}
    {row.href && <a className="health-cite" href={row.href} target="_blank" rel="noreferrer">{row.signature ? 'Tx' : 'Account'}</a>}
  </li>;
}

export default function TokenHealth({ mint }: { mint: string }) {
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [problem, setProblem] = useState('');
  const [offer, setOffer] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setVerdict(null); setProblem(''); setOffer(''); setOpen(false);
    fetch('/api/token-health?mint=' + encodeURIComponent(mint), { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const data = await response.json().catch(() => null) as Verdict & { error?: string; href?: string } | null;
        window.dispatchEvent(new Event('pot-promo'));
        if (!response.ok || !data?.level) {
          setOffer(typeof data?.href === 'string' ? data.href : '');
          throw new Error(data?.error || 'On-chain health could not be read.');
        }
        setVerdict(data);
      })
      .catch(error => { if (!controller.signal.aborted) setProblem(error.message || 'On-chain health could not be read.'); });
    return () => controller.abort();
  }, [mint]);
  const reasons = verdict?.reasons || [];
  const flagged = reasons.filter(row => row.severity !== 'info');
  const passed = reasons.filter(row => row.severity === 'info');
  const visible = open ? flagged : flagged.slice(0, 3);
  const groups = order.map(severity => ({ severity, label: labels[severity], rows: visible.filter(row => row.severity === severity) })).filter(group => group.rows.length);
  return <section className={'health-hero' + (verdict ? ' health-' + verdict.level.toLowerCase().replace(/\s+/g, '-') : '')} aria-labelledby="token-health-title">
    <p className="health-badge" id="token-health-title">{verdict?.level || 'Checking'}</p>
    <p className="health-summary">{verdict?.summary || problem || 'Reading the mint account…'}{offer ? <> <a href={offer}>See pricing</a></> : null}</p>
    {groups.map(group => <section key={group.severity} className={'health-group health-group-' + group.severity}>
      <h3 className={'health-severity health-severity-' + group.severity}>{group.label}</h3>
      <ol className="health-reasons">{group.rows.map(row => <ReasonLine key={row.severity + row.text} row={row} />)}</ol>
    </section>)}
    {passed.length > 0 && <p className="health-passed">{passed.length} check{passed.length === 1 ? '' : 's'} passed</p>}
    {flagged.length > 3 && <button type="button" className="health-more" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Show the top checks' : 'Show all ' + reasons.length + ' checks'}</button>}
    {verdict?.thirdParty ? <p className="third-party-screen">{verdict.thirdParty}</p> : null}
    {(verdict?.coinGecko?.lines?.length ?? 0) > 0 && verdict?.coinGecko && <section className="coingecko-panel" aria-label="CoinGecko">
      <h2>{verdict.coinGecko.title}</h2>
      {verdict.coinGecko.note ? <p>{verdict.coinGecko.note}</p> : null}
      <ul>{verdict.coinGecko.lines.map(line => <li key={line.label}><strong>{line.label}.</strong> {line.text}</li>)}</ul>
      {verdict.coinGecko.attribution && <p className="source-attribution">{verdict.coinGecko.attribution}</p>}
    </section>}
  </section>;
}
