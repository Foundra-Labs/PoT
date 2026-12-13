'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CheckCircle2, CircleAlert, LoaderCircle, Wallet, X } from 'lucide-react';
import { SystemInstruction, SystemProgram, type Transaction } from '@solana/web3.js';
import { decodeTransferCheckedInstruction } from '@solana/spl-token';
import { connectedRevoke } from '@/lib/proof/wallet.mjs';
import { USDC_MINT, usdcAccountFor } from '@/lib/proof/pricing.mjs';
import { providerAddress } from '@/lib/proof/wallet-session-client.mjs';
import { simulateWalletTransaction, submitWalletTransaction } from '@/lib/proof/wallet-transaction.mjs';
import styles from './wallet-review.module.css';

type Intent = { kind: 'pricing'; id: string } | { kind: 'scan'; reference: string } |
  { kind: 'revoke'; wallet: string; account: string; delegate: string };
type Simulation = Awaited<ReturnType<typeof simulateWalletTransaction>>;
type Request = {
  intent: Intent;
  provider: unknown;
  transaction: Transaction;
  stillCurrent: () => boolean;
  onApprove: (simulated: string, submit: (signed: string) => Promise<string>) => Promise<string>;
};
type Details = { payer: string; amount?: string; recipient?: string; tokenAccount?: string };
const invalid = 'This request could not be verified. Close it and start a new review.';
const cancelled = () => Object.assign(Error('Review cancelled. Nothing was submitted.'), { code: 4001 });
const stale = 'This review expired or the wallet changed. Close it and start a new review.';

function units(raw: bigint | number, decimals = 9) {
  const digits = String(raw).padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return digits.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}

// Display the transfer encoded in the message itself. The server separately
// compares the entire message against the saved order or current delegation.
function describe({ transaction, intent }: Request): Details {
  const payer = transaction.feePayer?.toBase58();
  if (!payer) throw Error(invalid);
  if (intent.kind === 'revoke') {
    if (!connectedRevoke(transaction, intent.wallet, intent.account)) throw Error(invalid);
    return { payer };
  }
  const steps = transaction.instructions;
  const transfer = steps[steps.length - 1];
  if (steps.length === 2 && transfer.programId.equals(SystemProgram.programId)) {
    const { fromPubkey, toPubkey, lamports } = SystemInstruction.decodeTransfer(transfer);
    if (fromPubkey.toBase58() !== payer || lamports <= 0) throw Error(invalid);
    return { payer, recipient: toPubkey.toBase58(), amount: units(lamports) + ' SOL' };
  }
  if (intent.kind === 'pricing' && steps.length === 3) {
    const { keys, data } = decodeTransferCheckedInstruction(transfer);
    const recipient = steps[0].keys[2].pubkey.toBase58();
    const tokenAccount = keys.destination.pubkey.toBase58();
    if (keys.owner.pubkey.toBase58() !== payer || keys.mint.pubkey.toBase58() !== USDC_MINT ||
        tokenAccount !== usdcAccountFor(recipient) || data.decimals !== 6 || data.amount <= 0) throw Error(invalid);
    return { payer, recipient, tokenAccount, amount: units(data.amount, 6) + ' USDC' };
  }
  throw Error(invalid);
}

function Address({ name, value }: { name: string; value: string }) {
  return <div><dt>{name}</dt><dd><code>{value}</code></dd></div>;
}

type Review = { copy?: boolean; intent: Intent; details: Details; simulate?: () => Promise<Simulation>;
  current: () => boolean; close: (reason?: Error) => void; approve: (simulation?: Simulation) => void };

function ReviewDialog({ copy, intent, details, simulate, current, close, approve }: Review) {
  const ref = useRef<HTMLDialogElement>(null);
  const [simulation, setSimulation] = useState<Simulation>();
  const [failure, setFailure] = useState<Error>();
  const revoke = intent.kind === 'revoke';
  const ready = !failure && (!simulate || Boolean(simulation));

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const check = () => { if (!current()) setFailure(previous => previous || Error(stale)); };
    const timer = window.setInterval(check, 1000);
    let active = true;
    if (simulate) simulate().then(result => {
      if (active) { check(); setSimulation(result); }
    }, error => {
      if (active) setFailure(error instanceof Error ? error : Error(invalid));
    });
    return () => { active = false; window.clearInterval(timer); dialog.close(); };
  }, [simulate, current]);

  const dismiss = () => close(failure || cancelled());
  return <dialog ref={ref} aria-labelledby="wallet-review-title" aria-describedby="wallet-review-note"
    className={styles.review} onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header>
      <div><Wallet size={19} aria-hidden="true"/>Solana mainnet</div>
      <button type="button" aria-label="Close review" onClick={dismiss}><X size={20} aria-hidden="true"/></button>
    </header>
    <h2 id="wallet-review-title">{revoke ? 'Remove token approval?' : 'Review payment'}</h2>
    {revoke ? <p>This removes the delegate’s permission to move tokens from this account. You pay the network fee.</p>
      : <p className={styles.amount}>{details.amount}<small>One-time payment to Proof of Touch</small></p>}
    <dl>
      <Address name={revoke ? 'Owner wallet' : 'From'} value={details.payer}/>
      {revoke ? <>
        <Address name="Token account" value={intent.account}/>
        <Address name="Delegate to remove" value={intent.delegate}/>
      </> : <Address name="Recipient wallet" value={details.recipient!}/>}
      {details.tokenAccount && <Address name="Recipient USDC account" value={details.tokenAccount}/>}
      <div className={styles.cost}><dt>Network fee</dt><dd>{simulation ? units(simulation.feeLamports) + ' SOL' : simulate ? '—' : 'Shown in wallet'}</dd></div>
      {!!simulation?.potentialRentLamports && <div className={styles.cost}><dt>Account creation, if needed</dt><dd>{units(simulation.potentialRentLamports)} SOL</dd></div>}
    </dl>
    <div className={styles.status} role="status" data-error={!!failure}>
      {failure ? <><CircleAlert aria-hidden="true"/>{failure.message}</>
        : !simulate ? 'Your wallet builds and checks this Solana Pay request.'
        : simulation ? <><CheckCircle2 aria-hidden="true"/>Transaction simulation passed</>
        : <><LoaderCircle className={styles.spin} aria-hidden="true"/>Checking transaction…</>}
    </div>
    <p id="wallet-review-note">{revoke
      ? 'Cancel if your wallet shows a transfer, a new spending approval or a warning.'
      : 'Cancel if your wallet shows a different amount or recipient, asks for spending permission, or displays a warning.'}</p>
    <footer>
      <button type="button" onClick={dismiss}>{failure ? 'Close' : 'Cancel'}</button>
      {!failure && <button type="button" disabled={!ready} className={styles.primary}
        onClick={() => { if (ready) approve(simulation); }}>{simulate ? 'Continue to wallet' : copy ? 'Copy Solana Pay request' : 'Open Solana Pay'}</button>}
    </footer>
  </dialog>;
}

// A native modal keeps focus and Escape inside the topmost review, including
// when it opens over checkout. Invoke the provider during the approval click.
function openReview<T>(review: Omit<Review, 'close' | 'approve'>, approve: (result?: Simulation) => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    if (document.getElementById('wallet-review-root') || !review.current()) return reject(Error(stale));
    const host = document.createElement('div');
    host.id = 'wallet-review-root';
    document.body.appendChild(host);
    const root = createRoot(host);
    let closed = false;
    function finish(reason?: Error, result?: Simulation) {
      if (closed) return;
      closed = true;
      window.removeEventListener('pagehide', leave);
      root.unmount();
      host.remove();
      if (reason) return reject(reason);
      try {
        if (!review.current() || (review.simulate && !result)) throw Error(stale);
        resolve(approve(result));
      } catch (error) { reject(error); }
    }
    const leave = () => finish(cancelled());
    window.addEventListener('pagehide', leave);
    root.render(<ReviewDialog {...review} close={finish} approve={result => finish(undefined, result)}/>);
  });
}

export async function reviewWalletTransaction(request: Request) {
  const { transaction, intent, provider, stillCurrent, onApprove } = request;
  let details: Details;
  try { details = describe(request); } catch { throw Error(invalid); }
  const expires = Date.now() + 45_000;
  return openReview({
    details, intent, simulate: () => simulateWalletTransaction(transaction, intent),
    current: () => Date.now() < expires && providerAddress(provider) === details.payer && stillCurrent(),
  }, result => onApprove(result!.transaction, signed => submitWalletTransaction(signed, intent)));
}

// A Solana Pay URL has no unsigned message yet. Only the external wallet
// can simulate it. Explicitly identify the handoff before opening the app.
export function reviewSolanaPay(id: string, details: Details, current: () => boolean, open: () => void | Promise<void>, mode?: 'copy') {
  return openReview({ intent: { kind: 'pricing', id }, details, current, copy: mode === 'copy' }, async () => open());
}
