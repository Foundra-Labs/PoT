import { notFound, redirect } from 'next/navigation';
import PublicProofShell from '@/components/public-proof-shell';
import ReceiptMint from '@/components/receipt-mint';
import { getStore } from '@/lib/proof/runtime';
import { readVerdictSnapshot, checkSummary } from '@/lib/proof/verdict-receipt.mjs';
import { readReceiptComparison, snapshotFromReceipt, validReceiptComparisonQuery } from '@/lib/proof/receipt-comparison.mjs';
import './compare.css';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Compare dated receipts | Proof of Touch',
  robots: { index: false, follow: false },
};

type Comparison = NonNullable<Awaited<ReturnType<typeof readReceiptComparison>>>;
type Finding = Comparison['changes'][number]['before'];

function FindingDetails({ finding }: { finding: Finding }) {
  if (!finding) return <p>Missing from this receipt</p>;
  const href = typeof finding.href === 'string' && finding.href.startsWith('https://') && !finding.thirdParty
    ? finding.href
    : null;
  return <div>
    <p>{finding.title}</p>
    <small>{[finding.label, finding.source, finding.asOf].filter(Boolean).join(' · ')}</small>
    {href ? <p><a className="pot-link" href={href} target="_blank" rel="noopener noreferrer">View proof</a></p> : null}
  </div>;
}

export default async function CompareReceiptsPage({ params, searchParams }: {
  params: Promise<{ mint: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { mint } = await params;
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    for (const part of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(name, part);
  }
  if (!validReceiptComparisonQuery(mint, query)) notFound();
  const before = query.get('before')!;
  const input = query.get('after');
  const after = snapshotFromReceipt(mint, input);
  const path = '/receipt/' + mint;
  const comparisonPath = path + '/compare';
  const store = getStore();
  const comparison = after ? await readReceiptComparison(store, mint, before, after) : null;
  const original = comparison ? null : await readVerdictSnapshot(store, mint, before);
  if (!comparison && !original) notFound();
  if (comparison && after !== input) redirect(comparisonPath + '?before=' + before + '&after=' + after);
  const error = input === null ? null : after === before ? 'Choose a different dated receipt.'
    : !after ? 'Enter a dated receipt link or snapshot ID for this mint.'
    : !comparison ? 'This saved receipt could not be verified for this mint.' : null;
  return <PublicProofShell badge="Receipt comparison"><article className="pot-card pot-card--raised pot-receipt-compare">
    <h1>Compare dated receipts</h1>
    <ReceiptMint mint={mint} />
    <form action={comparisonPath} method="get" className="pot-receipt-compare__form">
      <input type="hidden" name="before" value={before} />
      <label htmlFor="receipt-comparison-after">Second dated receipt link or snapshot ID</label>
      <input id="receipt-comparison-after" name="after" defaultValue={comparison ? after ?? '' : ''}
        required maxLength={512} autoComplete="off" spellCheck={false} />
      <button className="pot-btn pot-btn--brand" type="submit">Compare</button>
    </form>
    {error ? <p role="alert">{error}</p> : null}
    {!comparison ? <p><a className="pot-link" href={path + '?snapshot=' + before}>Open the first dated receipt</a></p> : <>
      <div className="pot-receipt-compare__pair">{comparison.receipts.map(({ id, model }, index) => <section key={id}>
        <h2>{index === 0 ? 'First observation' : 'Second observation'}</h2>
        <p><time dateTime={model.observedAt}>{model.observedAt.slice(0, 19).replace('T', ' ')} UTC</time></p>
        <p><span className="pot-pill" data-tone={model.tone}>{model.label}</span></p>
        <p>{checkSummary(model.checks) || 'No individual checks recorded'}</p>
        {model.marketUnread ? <p>Market coverage partial</p> : null}
        <p><a className="pot-link" href={path + '?snapshot=' + id}>Open dated receipt</a></p>
      </section>)}</div>
      <h2>Findings and coverage</h2>
      {comparison.changes.length ? <ul>{comparison.changes.map(change => <li key={change.id}>
        <h3>{change.name}</h3>
        <p>{change.kind}</p>
        <div className="pot-receipt-compare__pair">
          <section><h4>First observation</h4><FindingDetails finding={change.before} /></section>
          <section><h4>Second observation</h4><FindingDetails finding={change.after} /></section>
        </div>
      </li>)}</ul> : <p>No changes in the recorded checks.</p>}
    </>}
  </article></PublicProofShell>;
}
