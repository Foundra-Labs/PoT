import type { BuyerOverlap } from '@/lib/proof/buyer-overlap';
import { reviewLookupHref } from '@/lib/proof/lookup-links.mjs';
import { assessClaim } from '@/lib/proof/cited-claim.mjs';
import { ClaimLine } from '@/components/cited-claim';
import styles from './report.module.css';

const short = (address: string) => address.slice(0, 6) + '…' + address.slice(-5);
type Buy = { signature: string; slot: number; time?: string | number | null };
type Pair = { wallet: string; targetBuy: Buy; otherBuy: Buy };

export function WalletLink({ wallet, compact = false }: { wallet: string; compact?: boolean }) {
  return <a className={styles.address} href={reviewLookupHref({kind: 'wallet', address: wallet}) ?? undefined}
    title={wallet} aria-label={'Investigate wallet ' + wallet}>{compact ? short(wallet) : wallet}</a>;
}

function BuyReceipt({ label, buy }: { label: string; buy: Buy }) {
  return <a href={'https://solscan.io/tx/' + buy.signature} target="_blank" rel="noreferrer">
    {label} · slot {buy.slot}
  </a>;
}

function buyCitations(pairs: Pair[]) {
  return pairs.flatMap(pair => [
    { signature: pair.targetBuy.signature, at: pair.targetBuy.time },
    { signature: pair.otherBuy.signature, at: pair.otherBuy.time },
  ]);
}

export default function BuyerOverlapPanel({ overlap, slots }: { overlap?: BuyerOverlap; slots: number }) {
  const shared = overlap ? assessClaim({
    kind: 'trading', subject: 'trade',
    text: 'Wallets in this sample bought the report mint and another mint in the same finalized blocks.',
    requestedStatus: 'observed', citations: buyCitations(overlap.rows.flatMap(row => row.examples)),
  }) : null;
  return <section className={styles.panel} aria-labelledby="buyer-overlap">
    <h2 id="buyer-overlap">What else did these wallets buy?</h2>
    {!overlap ? <p>This saved report has no cross-token coverage.</p> : <>
      <p><strong>{overlap.matchedWallets} of {overlap.targetBuyers} sampled wallets</strong> also appear on
        {' '}{overlap.matchedMints} other {overlap.matchedMints === 1 ? 'mint' : 'mints'} in the {slots} sampled finalized {slots === 1 ? 'block' : 'blocks'}.</p>
      {shared && <ClaimLine claim={shared}/>}
      {overlap.rows.length > 0 && <>
        <p className={styles.meta}>Ranked by shared wallets. A match alone cannot establish common ownership or coordination.</p>
        {overlap.rows.map(row => {
          const rowClaim = assessClaim({
            kind: 'trading', subject: 'trade',
            text: 'Shared wallets bought this mint and the report mint in the sampled blocks.',
            requestedStatus: 'observed', citations: buyCitations(row.examples),
          });
          return <details key={row.mint} className={styles.match}>
            <summary>{row.name || row.symbol || short(row.mint)} <span>· {row.shared} shared {row.shared === 1 ? 'wallet' : 'wallets'}</span></summary>
            <a className={styles.address} href={reviewLookupHref({kind: 'token', address: row.mint}) ?? undefined}>{row.mint}</a>
            <p>{row.shared} of this token’s {row.buyers} sampled wallets also appear on the report mint.
              {' '}Showing {row.examples.length} of {row.shared} matching wallets.</p>
            <ClaimLine claim={rowClaim}/>
            <ul className={styles.pairs}>{row.examples.map(pair => <li key={pair.wallet}>
              <WalletLink wallet={pair.wallet} compact/>
              <BuyReceipt label="Report mint receipt" buy={pair.targetBuy}/>
              <BuyReceipt label="Other mint receipt" buy={pair.otherBuy}/>
            </li>)}</ul>
          </details>;
        })}
        {overlap.matchedMints > overlap.rows.length && <small>Showing the top {overlap.rows.length} of {overlap.matchedMints} matching mints.</small>}
      </>}
    </>}
  </section>;
}
