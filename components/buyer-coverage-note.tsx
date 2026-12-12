type CoverageNote = { statement?: string; partial: boolean; complete: boolean } | null | undefined;

/** One short counting note. The long coverage statement stays off the page. */
export default function BuyerCoverageNote({
  coverage,
  status = 'ready',
  className,
  unavailable,
}: {
  coverage?: CoverageNote;
  status?: 'loading' | 'ready' | 'failed' | 'empty';
  className?: string;
  unavailable?: string;
}) {
  if (!coverage && status === 'loading') return <p className={className} role="status">Checking buyer counts…</p>;
  if (!coverage && (status === 'failed' || unavailable)) {
    return <p className={className} role="alert">{unavailable || 'Buyer counts did not load.'}</p>;
  }
  if (!coverage) return null;
  return <details className={className} data-partial={String(coverage.partial)} data-complete={String(coverage.complete)}>
    <summary>How this is counted</summary>
    <p>{coverage.complete ? 'Each buying wallet is counted once.' : 'Counts are from this sample, not every buyer.'}</p>
  </details>;
}
