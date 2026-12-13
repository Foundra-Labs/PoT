'use client';

import { useEffect, useState } from 'react';
import LaunchFunding from './launch-funding';
import { buyerOutcomes } from '@/lib/proof/evidence-visuals.mjs';
import { creatorHoldingLine, launchEvidenceSettled, launchIsRecent, launchStatusLine } from '@/lib/proof/scanner-summary.mjs';
import styles from './mint-quick-check.module.css';

type Transaction = { signature: string; slot: number; time?: string | null };
type Buyer = { wallet: string; buy: Transaction; laterSale: Transaction | null; laterDecrease: Transaction | null };
type FlowBucket = { units: string | null; measured: number; events: number };
type Flow = { decimals: number; opening: FlowBucket; sales: FlowBucket; other: FlowBucket };
type Receipt = {
  kind: 'receipt'; mint: string; id?: string; creator?: string | null; checkedAt: string; createdAt: string; launch: Transaction;
  openingSlots: number; throughSlot: number; transactionsRead: number; moreTransactions: boolean;
  count: number; openingBuys: number; laterSales: number; laterDecreases: number; buyers: Buyer[]; tokenFlow?: Flow | null;
};
const account = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

function isFlow(value: unknown): value is Flow {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<Flow>;
  return count(data.decimals) && data.decimals <= 18 && [data.opening, data.sales, data.other].every(row =>
    row && count(row.measured) && count(row.events) && row.measured <= row.events &&
    (row.units === null || (typeof row.units === 'string' && /^\d{1,32}$/.test(row.units))));
}

function renderUnits(units: string, decimals: number) {
  if (decimals === 0) return BigInt(units).toLocaleString('en-US');
  const padded = units.padStart(decimals + 1, '0');
  const whole = BigInt(padded.slice(0, -decimals)).toLocaleString('en-US');
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

function SampledTokenFlow({ flow }: { flow: Flow }) {
  const rows = [
    ['Net tokens in during opening buys', flow.opening],
    ['Net tokens out during later sales', flow.sales],
    ['Other net token decreases', flow.other],
  ] as const;
  return <details>
    <summary>Open sampled token flow</summary>
    <dl>{rows.map(([label, row]) => <div key={label}>
      <dt>{label}</dt>
      <dd>{row.units === null ? 'Not measured' : renderUnits(row.units, flow.decimals)}</dd>
      <small>{row.measured} of {row.events} events measured</small>
    </div>)}</dl>
    <p className={styles.meta}>Exact net wallet balance changes in the sampled transactions.
      Later decreases aren’t assigned to any specific purchase. This is not a supply percentage or a current holdings estimate.</p>
  </details>;
}

function isTx(value: unknown): value is Transaction {
  if (!value || typeof value !== 'object') return false;
  const tx = value as Partial<Transaction>;
  return typeof tx.signature === 'string' && signature.test(tx.signature) && count(tx.slot);
}

function isReceipt(value: unknown, mint: string): value is Receipt {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<Receipt>;
  return row.kind === 'receipt' && row.mint === mint && date(row.createdAt) && date(row.checkedAt) &&
    isTx(row.launch) && row.openingSlots === 25 && count(row.throughSlot) && count(row.transactionsRead) &&
    row.transactionsRead <= 24 && count(row.count) && count(row.openingBuys) &&
    count(row.laterSales) && count(row.laterDecreases) && typeof row.moreTransactions === 'boolean' &&
    Array.isArray(row.buyers) && row.buyers.length <= 8 && row.buyers.every(buyer => buyer &&
      typeof buyer.wallet === 'string' && account.test(buyer.wallet) && isTx(buyer.buy) &&
      (buyer.laterSale === null || isTx(buyer.laterSale)) && (buyer.laterDecrease === null || isTx(buyer.laterDecrease)));
}

function TxLink({ tx, label }: { tx: Transaction; label: string }) {
  return <a href={'https://solscan.io/tx/' + tx.signature} target="_blank" rel="noreferrer">{label} ↗</a>;
}

function LaunchResult({ result, allowFunding, fundingInBrief = false }: {
  result: Receipt; allowFunding: boolean; fundingInBrief?: boolean;
}) {
  const id = typeof result.id === 'string' && /^[0-9a-f]{64}$/.test(result.id) ? result.id : null;
  return <>

        <p className={styles.launchLead}>{result.count
          ? result.count + (result.count === 1 ? ' wallet made a verified opening buy' : ' wallets made verified opening buys') + ' in this sample.'
          : 'No opening buys were verified in this sample.'}</p>
        <dl>
          <div><dt>Decoded buys</dt><dd>{result.openingBuys}</dd></div>
          <div><dt>Buyers observed selling later</dt><dd>{result.laterSales}</dd></div>
          <div><dt>Other buyers with a later balance decrease</dt><dd>{result.laterDecreases}</dd></div>
        </dl>
        <p><TxLink tx={result.launch} label="Mint creation receipt" /> · Slot {result.launch.slot.toLocaleString('en-US')}</p>
        <p className={styles.meta}>First {result.openingSlots} slots for buys. Checked {result.transactionsRead} indexed transactions through slot {result.throughSlot.toLocaleString('en-US')}.
          {result.moreTransactions && ' More transactions were available than this sample read.'}{' '}
          This does not measure total supply, funding links or current holdings.</p>
        {isFlow(result.tokenFlow) && <SampledTokenFlow flow={result.tokenFlow} />}
        {result.buyers.length > 0 && <details><summary>Open buyer transaction receipts ({result.buyers.length}{result.count > result.buyers.length ? ' of ' + result.count : ''})</summary>
          <ul>{result.buyers.map((buyer, index) => <li key={buyer.wallet}>
            <a href={'https://solscan.io/account/' + buyer.wallet} target="_blank" rel="noreferrer"><code>{buyer.wallet.slice(0, 6)}…{buyer.wallet.slice(-5)}</code></a>
            {' · '}<TxLink tx={buyer.buy} label="Opening buy" />
            {buyer.laterSale ? <> · <TxLink tx={buyer.laterSale} label="Later sale" /></>
              : buyer.laterDecrease ? <> · <TxLink tx={buyer.laterDecrease} label="Later balance decrease" /></>
              : ' · No later sale or decrease in this sample'}
            {allowFunding && !fundingInBrief && <LaunchFunding key={buyer.buy.signature + ':' + buyer.wallet} mint={result.mint} wallet={buyer.wallet} buySignature={buyer.buy.signature} />}
            {fundingInBrief && <small>{index === 0 && id ? ' · Funding shown above' : ' · Funding not sampled'}</small>}
          </li>)}</ul>
        </details>}

    {allowFunding && id && <p><a href={'/launch-receipt?report=' + id}>Open shareable receipt ↗</a></p>}
  </>;
}

export function SavedLaunchReceipt({ id, input }: { id: string; input: unknown }) {
  const mint = input && typeof input === 'object' && 'mint' in input && typeof input.mint === 'string' ? input.mint : '';
  if (!/^[0-9a-f]{64}$/.test(id) || !account.test(mint) || !isReceipt(input, mint)) {
    return <p>This saved receipt could not be displayed.</p>;
  }
  return <section className={styles.launchReceipt} aria-labelledby="saved-launch-title">
    <span className={styles.eyebrow}>SAVED SOLANA OBSERVATION</span>
    <h1 id="saved-launch-title">Launch evidence receipt</h1>
    <p className={styles.meta}>Captured <time dateTime={input.checkedAt}>{new Date(input.checkedAt).toISOString()}</time>. Reopened without rescanning.</p>
    <p><a href={'https://solscan.io/token/' + mint} target="_blank" rel="noreferrer"><code style={{overflowWrap:'anywhere'}}>{mint}</code></a></p>
    <LaunchResult result={input} allowFunding={false} />
    <details>
      <summary>Verify the saved evidence</summary>
      <p>SHA-256: <code style={{overflowWrap:'anywhere'}}>{id}</code></p>
      <p>The digest checks that the downloaded evidence matches this saved report. Follow the Solana links to check the observations themselves.</p>
    </details>
    <p><a href={'/api/launch-receipt?report=' + id} download="proof-of-touch-launch-receipt.json">Download receipt JSON</a></p>
  </section>;
}

type BundleBuy = { wallet: string; signature: string; slot: number };
type Holding = { wallet: string; amount: string; decimals: number; slot: number; href: string; unavailable?: string };

function bundleBuys(value: Receipt): BundleBuy[] {
  const raw = (value as { earlyBundle?: { buys?: unknown } }).earlyBundle?.buys;
  if (!Array.isArray(raw)) return [];
  return raw.filter((row): row is BundleBuy => isTx(row) && account.test((row as { wallet?: string }).wallet || '')).map(row => ({
    wallet: (row as { wallet: string }).wallet, signature: row.signature, slot: row.slot,
  }));
}

function holdingOf(value: Receipt): Holding | null {
  const raw = (value as { creatorHolding?: Partial<Holding> }).creatorHolding;
  if (!raw || typeof raw.wallet !== 'string' || !account.test(raw.wallet)) return null;
  if (raw.unavailable === 'source unavailable') return { wallet: raw.wallet, amount: '0', decimals: 0, slot: 0, href: 'https://solscan.io/account/' + raw.wallet, unavailable: raw.unavailable };
  if (typeof raw.amount !== 'string' || !/^\d+$/.test(raw.amount) || !count(raw.decimals) || raw.decimals > 18 || !count(raw.slot) || typeof raw.href !== 'string') return null;
  return { wallet: raw.wallet, amount: raw.amount, decimals: raw.decimals, slot: raw.slot, href: raw.href };
}

export default function LiveLaunchReceipt({ mint, symbol = '', auto = false, compact = false, silent = false, onComplete, onAnchor, onSignal, onHolding, onReceipt }: {
  mint: string; symbol?: string; auto?: boolean; compact?: boolean; silent?: boolean; onComplete?: () => void; onAnchor?: (verified: boolean) => void;
  onSignal?: (row: { title: string; href: string; alert: boolean; launchWindow?: boolean; createdAt?: string } | null) => void;
  onHolding?: (row: { amountText: string; href: string; slot: number; unavailable?: string } | null) => void;
  onReceipt?: (row: Receipt | null) => void;
}) {
  const [requested, setRequested] = useState(auto);
  const [result, setResult] = useState<Receipt | null>(null);
  const [problem, setProblem] = useState('');
  const [native, setNative] = useState(false);
  const [references, setReferences] = useState<{ transactionsRead: number; exactMintTouches: number; rows: Transaction[] } | null>(null);

  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    async function run() {
      try {
        const response = await fetch('/api/live-launch-receipt?mint=' + encodeURIComponent(mint), {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]),
        });
        const data: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok && data && typeof data === 'object' && (data as { status?: string }).status === 'native') {
          setNative(true);
          setResult(null);
          setProblem('');
          return;
        }
        if (response.ok && isReceipt(data, mint)) setResult(data);
        else {
          const kind = data && typeof data === 'object' && 'kind' in data ? data.kind : '';
          if (response.ok && kind === 'no-anchor' && data && typeof data === 'object') {
            const read = data as { transactionsRead?: unknown; exactMintTouches?: unknown; references?: unknown };
            if (count(read.transactionsRead) && read.transactionsRead <= 24 && count(read.exactMintTouches) &&
              read.exactMintTouches <= read.transactionsRead && Array.isArray(read.references) &&
              read.references.length <= 3 && read.references.every(isTx)) {
              setReferences({ transactionsRead:read.transactionsRead, exactMintTouches:read.exactMintTouches, rows:read.references });
            }
          }
          const minutes = data && typeof data === 'object' && 'retryMinutes' in data ? Number(data.retryMinutes) : 1;
          setProblem(launchStatusLine(typeof kind === 'string' ? kind : '', response.status, minutes));
        }
      } catch {
        if (!controller.signal.aborted) setProblem(launchStatusLine('', 0, 1));
      }
    }
    void run();
    return () => controller.abort();
  }, [mint, requested]);

  const archiveId = result?.id && /^[0-9a-f]{64}$/.test(result.id) ? result.id : null;
  const automaticFunding = compact && Boolean(archiveId && result?.buyers.length);
  useEffect(() => {
    if (launchEvidenceSettled({ native, problem, result, silent, automaticFunding })) onComplete?.();
  }, [native, result, problem, silent, automaticFunding, onComplete]);

  useEffect(() => { if (result || problem) onAnchor?.(Boolean(result)); }, [result, problem, onAnchor]);
  useEffect(() => { onReceipt?.(result); }, [result, onReceipt]);
  const buys = result ? bundleBuys(result) : [];
  const holding = result ? holdingOf(result) : null;
  useEffect(() => {
    if (!onSignal) return;
    const rows = result ? bundleBuys(result) : [];
    if (result && launchIsRecent(result.createdAt) && rows.length >= 2) onSignal({ alert: true, launchWindow: true, createdAt: result.createdAt, title: rows.length + ' wallets other than the creation fee payer bought in the creation slot or the next 3 slots', href: 'https://solscan.io/tx/' + rows[0].signature });
    else onSignal(null);
  }, [result, onSignal]);
  useEffect(() => {
    if (!onHolding) return;
    if (!result || !launchIsRecent(result.createdAt)) { onHolding(null); return; }
    const row = holdingOf(result);
    if (!row) { onHolding(null); return; }
    if (row.unavailable) onHolding({ amountText: '', href: row.href, slot: row.slot, unavailable: row.unavailable });
    else onHolding({ amountText: renderUnits(row.amount, row.decimals), href: row.href, slot: row.slot });
  }, [result, onHolding]);
  const outcomes = result ? buyerOutcomes(result.count, result.laterSales, result.laterDecreases) : [];

  const recent = result ? launchIsRecent(result.createdAt) : false;
  if (native) return null;
  if (silent) return null;
  if (compact && problem === 'Launch source unavailable.' && !result) return null;
  const holdingLine = holding && !holding.unavailable ? creatorHoldingLine(renderUnits(holding.amount, holding.decimals), symbol) : null;
  if (compact && result && !recent) return <section className={styles.launchBrief} aria-labelledby="live-launch-title">
    <h3 id="live-launch-title">Launch</h3>
    <p>Launched {result.createdAt.slice(0, 10)}. <TxLink tx={result.launch} label="Creation receipt" /></p>
  </section>;

  if (compact) return <section className={styles.launchBrief} aria-labelledby="live-launch-title">
    <div className={styles.launchBriefHeader}>
      <h3 id="live-launch-title">Launch activity</h3>
      {archiveId ? <a href={'/launch-receipt?report=' + archiveId}>Share launch receipt ↗</a> :
        result && <TxLink tx={result.launch} label="Creation tx" />}
    </div>
    {!requested && <button type="button" className={styles.marketButton} onClick={() => setRequested(true)}>Check launch</button>}
    <div aria-live="polite">
      {requested && !result && !problem && <p className={styles.meta}>Reading finalized transactions…</p>}
      {problem && <p className={styles.meta}>{problem}</p>}
      {references && <div>
        <p className={styles.meta}>{references.exactMintTouches} of {references.transactionsRead} finalized transactions had this mint in their token balances. These are not labeled as trades.</p>
        {references.rows.map((tx, index) => <p key={tx.signature} className={styles.meta}><TxLink tx={tx} label={'Indexed transaction ' + (index + 1)} /></p>)}
      </div>}
      {result && <>
        <p className={styles.launchHeadline}>
          {result.count > 0 ? <><strong>{result.count}</strong> opening buyer{result.count === 1 ? '' : 's'} · <strong>{result.laterSales}</strong> later seller{result.laterSales === 1 ? '' : 's'} observed</> : 'No opening buys verified in this sample'}
        </p>
        {outcomes.length > 0 && <figure className={styles.outcomeChart}>
          <div className={styles.outcomeTrack} aria-hidden="true">
            {outcomes.filter(part => part.count > 0).map(part => <span key={part.key} data-kind={part.key} style={{ flexGrow:part.count }} />)}
          </div>
          <figcaption>{outcomes.map(part => <span key={part.key} data-kind={part.key}><b>{part.count}</b> {part.label}</span>)}</figcaption>
        </figure>}
        <p className={styles.meta}>{new Date(result.createdAt).toISOString().slice(0, 10)} launch · First {result.openingSlots} slots · {result.transactionsRead} indexed transactions{result.moreTransactions ? ' · Bounded sample' : ''}</p>
        {buys.length >= 2 && <p>{buys.length} wallets other than the creation fee payer bought in the creation slot or the next 3 slots. {buys.map(buy => <a key={buy.signature} href={'https://solscan.io/tx/' + buy.signature} target="_blank" rel="noreferrer">Tx ↗</a>)}</p>}
        {result && !(result as { creator?: string }).creator && <p className={styles.meta}>Early-block bundle: not verified. The creation transaction did not name a fee payer.</p>}
        {holding?.unavailable && <p>Creator wallet holding: source unavailable</p>}
        {holdingLine && holding && <p>{holdingLine}. <a href={holding.href} target="_blank" rel="noreferrer">Wallet ↗</a> <small>Finalized slot {holding.slot.toLocaleString('en-US')}</small></p>}
      </>}
    </div>
    {automaticFunding && result && <LaunchFunding
      mint={mint} wallet={result.buyers[0].wallet} buySignature={result.buyers[0].buy.signature}
      auto compact onComplete={onComplete} />}
    {result && <details className={styles.launchDrawer}>
      <summary>Launch receipts &amp; funding <small>Transactions and coverage</small></summary>
      <div className={styles.launchDetail}><LaunchResult result={result} allowFunding fundingInBrief /></div>
    </details>}
  </section>;

  return <section className={styles.launchReceipt} aria-labelledby="live-launch-title">
    <span className={styles.eyebrow}>FINALIZED SOLANA TRANSACTIONS</span>
    <h3 id="live-launch-title">What happened at launch?</h3>
    {!requested && <button type="button" className={styles.marketButton} onClick={() => setRequested(true)}>Read launch evidence</button>}
    <div aria-live="polite">
      {requested && !result && !problem && <p>Reading the opening transactions…</p>}
      {problem && <p>{problem}</p>}
      {result && <LaunchResult result={result} allowFunding />}
    </div>
  </section>;
}
