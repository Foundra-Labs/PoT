import type { GrokEvidenceSummary, XEvidenceRow, XEvidenceTable } from '@/lib/proof/x-evidence';
import { guardTableSummary, utcStamp } from '@/lib/proof/x-evidence';
import { assessClaim } from '@/lib/proof/cited-claim.mjs';
import { ClaimLine } from './cited-claim';
import styles from './x-evidence-table.module.css';

const MATCH = { 'exact-mint': 'Exact mint', both: 'Both', 'cashtag-only': 'Cashtag only' } as const;
const safePost = (url: string) => /^https:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/\d{13,20}$/.test(url);
const safeMint = (mint: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint);
const safeSignature = (signature: string) => /^[1-9A-HJ-NP-Za-km-z]{80,88}$/.test(signature);

export default function XEvidenceTable({ table, summary, summaryPending, onAnalyze }: {
  table: XEvidenceTable;
  summary?: GrokEvidenceSummary | null;
  summaryPending?: boolean;
  onAnalyze?: (id: string) => void;
}) {
  const cited = summary?.status === 'available' ? summary.citations.filter(url => table.rows.some(row => row.url === url) && safePost(url)) : [];
  const guarded = summary?.status === 'available' ? guardTableSummary(summary.summary, table.rows) : null;
  const attention = table.coverage.rateLimited || table.coverage.tickerRateLimited || table.coverage.providerError || table.coverage.tickerError;
  return <section className={styles.wrap} aria-label="X post evidence">
    <h3>X post evidence</h3>
    <p className={attention ? styles.alert : styles.coverage} role={attention ? 'alert' : 'status'}>{table.coverage.statement}</p>
    {!table.rows.length && <p>{table.coverage.xStatus === 'unconfigured' ? 'Connect X API access to load posts here. The search links above still open on X.' : 'No posts in this bounded sample.'}</p>}
    {table.exactRows.length > 0 && <EvidenceTable caption="Exact mint matches" rows={table.exactRows} onAnalyze={onAnalyze}/>}
    {table.cashtagRows.length > 0 && <div className={styles.cashtag}>
      <h4>Cashtag only</h4>
      <p>These posts do not contain this mint. They stay separate from exact-mint rows.</p>
      {table.coverage.otherMints.length > 0 && <>
        <p>Other Solana mints returned for this ticker. A cashtag-only post may refer to one of them.</p>
        <ul>{table.coverage.otherMints.filter(safeMint).map(mint => <li key={mint}><a href={'https://solscan.io/token/' + mint} target="_blank" rel="noreferrer">{mint}</a></li>)}</ul>
      </>}
      <EvidenceTable caption="Cashtag-only posts" rows={table.cashtagRows} onAnalyze={onAnalyze}/>
    </div>}
    {summaryPending && <p role="status">Writing a summary from the rows in this table…</p>}
    {summary?.status === 'unconfigured' && <p className={styles.note}>Grok is not connected. The table stands without a model summary.</p>}
    {summary?.status === 'skipped' && <p className={styles.note}>{summary.reason}</p>}
    {summary?.status === 'unavailable' && <p className={styles.alert} role="alert">Grok summary unavailable. {summary.error} The table is unchanged.</p>}
    {summary?.status === 'available' && guarded && <div>
      <h4>Summary from the rows above</h4>
      <p>{guarded.text}</p>
      {guarded.removed.length > 0 && <p className={styles.note}>Unverified. Claims without a post or transaction citation were removed.</p>}
      {cited.length > 0 && <ul>{cited.map(url => <li key={url}><a href={url} target="_blank" rel="noreferrer">Cited post</a></li>)}</ul>}
      <p className={styles.note}>This summary cites only posts in the table and is limited to the coverage statement. Ownership, control, coordination, and intent stay Unverified.</p>
    </div>}
  </section>;
}

function EvidenceTable({ caption, rows, onAnalyze }: { caption: string; rows: XEvidenceRow[]; onAnalyze?: (id: string) => void }) {
  return <div className={styles.scroll}><table className={styles.table}>
    <caption className={styles.note}>{caption}</caption>
    <thead><tr>
      <th scope="col">Post</th><th scope="col">Author</th><th scope="col">UTC</th><th scope="col">Match</th><th scope="col">Establishes</th><th scope="col">On-chain link</th>
    </tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>
      <td data-label="Post">{safePost(row.url) ? <a href={row.url} target="_blank" rel="noreferrer">Open post</a> : 'Post link unavailable'}</td>
      <td data-label="Author">{row.handle ? '@' + row.handle : 'unknown'}</td>
      <td data-label="UTC"><time dateTime={row.createdAt}>{utcStamp(row.createdAt) ?? 'unknown'}</time></td>
      <td data-label="Match">{MATCH[row.matchType]}{row.collision && <strong className={styles.flag}>{row.collision.flag}</strong>}</td>
      <td data-label="Establishes"><ClaimLine claim={assessClaim({
        kind: 'social', subject: 'post', text: row.establishes.text, requestedStatus: row.establishes.status,
        citations: [{ postUrl: row.url, signature: row.link.state === 'linked' ? row.link.signature : null, at: row.createdAt }],
      })} /></td>
      <td data-label="On-chain link">{row.link.state === 'unverified' || !row.link.signature || !safeSignature(row.link.signature)
        ? <span className={styles.unverified}>unverified · no on-chain link</span>
        : <span className={styles.actions}><a href={'https://solscan.io/tx/' + row.link.signature} target="_blank" rel="noreferrer" title={row.link.signature} aria-label={'Solana transaction ' + row.link.signature}>{row.link.signature.slice(0, 4)}…{row.link.signature.slice(-4)}</a><span className={styles.muted}>{row.link.text}</span></span>}
        {onAnalyze && <div className={styles.actions}><button type="button" onClick={() => onAnalyze(row.id)}>Compare timing</button></div>}
      </td>
    </tr>)}</tbody>
  </table></div>;
}
