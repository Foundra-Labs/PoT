import type { WalletTimelines } from '@/lib/proof/buyer-timeline';
import { assessClaim } from '@/lib/proof/cited-claim.mjs';
import { ClaimLine } from '@/components/cited-claim';
import { WalletLink } from './buyer-overlap';
import styles from './report.module.css';

const short = (text: string) => text.slice(0,6) + '…' + text.slice(-5);
const utc = (iso: string) => iso.replace('T',' ').replace(/\.\d{3}Z$/, ' UTC');
export const timelineAnchor = (wallet: string) => 'buyer-timeline-' + wallet;

function tradeClaim(text: string, citations: { signature?: string; at?: string | null }[]) {
  return assessClaim({ kind: 'trading', subject: 'trade', text, requestedStatus: 'observed', citations });
}

export default function WalletTimelinePanel({ history }: { history?: WalletTimelines }) {
  const repeats = history?.rows.filter(row => row.repeat).length ?? 0;
  const repeatClaim = history && history.rows.length > 0 && history.comparable ? tradeClaim(
    repeats + ' of ' + history.rows.length + ' receipt wallets bought this mint again in a later finalized sample.',
    history.rows.filter(row => row.repeat).flatMap(row => row.witnesses.map(signature => ({
      signature, at: row.events.find(event => event.signature === signature)?.utc,
    }))),
  ) : null;
  return <section id="wallet-timelines" className={styles.panel} aria-labelledby="repeat-buyers">
    <h2 id="repeat-buyers">Repeat buyers</h2>
    {!history ? <p>This report predates wallet timelines. Its original buyer receipts are preserved.</p> : <>
      {repeatClaim && <ClaimLine claim={repeatClaim}/>}
      <p className={styles.meta}>{history.samples} retained {history.samples === 1 ? 'sample' : 'samples'} · {history.distinctSlots} distinct finalized slots
        {history.from && history.to && <> · <time dateTime={history.from}>{utc(history.from)}</time> to <time dateTime={history.to}>{utc(history.to)}</time></>}
      </p>
      {!history.archiveAvailable ? <p>Earlier samples could not be loaded. Only the report sample is shown.</p>
        : !history.rows.length ? <p>This sample has no receipts to trace.</p>
        : !history.comparable ? <p>There is no earlier distinct window available for comparison.</p> : null}
      {history.rows.length > 0 && <p className={styles.meta}>Up to eight samples from the ten minutes ending at this report. Gaps between sampled slots have unknown activity. A repeat requires a distinct receipt in a later sample, beyond the earlier sample’s last slot.</p>}
      {history.rows.length > 0 && history.rows.slice().sort((a,b) => Number(b.repeat)-Number(a.repeat)).map(row => <details key={row.wallet} className={styles.match}>
        <summary>{short(row.wallet)} · {row.repeat ? 'Later receipt in a distinct sample' : row.events.length + (row.events.length === 1 ? ' receipt' : ' receipts')}</summary>
        <div id={timelineAnchor(row.wallet)} className={styles.timeline}>
          <WalletLink wallet={row.wallet}/>
          <small>Mint <a href={'https://solscan.io/token/' + history.mint} target="_blank" rel="noreferrer">{history.mint}</a></small>
          {row.from && row.to && <small>First observed {utc(row.from)} · Last observed {utc(row.to)}</small>}
          {row.events.length === 0 ? <p>No receipts for this wallet and mint in the covered slots.</p> :
            <ol aria-label="Transactions in slot order">{row.events.map(event => {
              const claim = tradeClaim(event.side === 'buy' ? 'Buy in a covered sample.' : 'Sell in a covered sample.', [{ signature: event.signature, at: event.utc }]);
              return <li key={event.side + event.signature}>
                <ClaimLine claim={claim}/>
                <small>slot {event.slot} · <time dateTime={event.utc}>{utc(event.utc)}</time>
                  {event.side === 'buy' && row.witnesses.includes(event.signature) && <> · {row.witnesses[0] === event.signature ? 'Earlier receipt' : 'Return receipt'}</>}
                  {' · Sample captured '}{utc(new Date(event.sample).toISOString())}</small>
              </li>;
            })}</ol>}
          {row.events.length < row.buys + row.sells && <small>Showing {row.events.length} of {row.buys + row.sells} transactions, including the receipts for any repeat.</small>}
        </div>
      </details>)}
    </>}
  </section>;
}
