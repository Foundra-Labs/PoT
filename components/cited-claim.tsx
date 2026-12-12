import { renderClaim } from '@/lib/proof/cited-claim.mjs';

type ClaimInput = Parameters<typeof renderClaim>[0];

/** Renders a claim only with its label and citations. Unverified claims do not repeat the assertion. */
export function ClaimLine({ claim, className }: { claim: ClaimInput; className?: string }) {
  const view = renderClaim(claim);
  const body = view.status === 'unverified' ? view.text.replace(/^Unverified\.\s*/, '') : view.text;
  return <p className={className} data-claim-status={view.status}>
    <strong>{view.label}</strong>
    {body ? ' ' : ''}
    {body ? <span>{body}</span> : null}
    {view.citations.map((citation: { signature?: string | null; postUrl?: string | null; href: string; label: string; at: string; iso?: string | null }) => <span key={(citation.signature || citation.postUrl || citation.href) + citation.at}>
      {' '}
      <a href={citation.href} target="_blank" rel="noreferrer">{citation.signature ? 'Transaction ' + citation.label : 'Post'}</a>
      {' '}
      <time dateTime={citation.iso || undefined}>{citation.at}</time>
    </span>)}
  </p>;
}
