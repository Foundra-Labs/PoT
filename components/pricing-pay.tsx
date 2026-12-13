'use client';

import { useState } from 'react';
import { buildPricingTransaction } from '@/lib/proof/pricing-payment.mjs';
import { quoteStillOpen } from '@/lib/proof/pricing.mjs';
import { scanWalletChoices } from '@/lib/proof/scan-wallet-payment.mjs';

type PayOrder = {
  id: string;
  asset: string;
  wallet: string;
  receiving: string;
  reference: string;
  memo: string;
  payUrl: string;
  expires: number;
  lamports?: number;
  usdcAmount?: string;
  usdcAccount?: string;
};

const expiredStep = 'The quote expired. Start again for a new quote.';

/** Asks the connected Solana wallet to sign and send the saved transfer, then posts the signature. */
export function PricingPay({ order }: { order: PayOrder }) {
  const open = quoteStillOpen(order);
  const [status, setStatus] = useState(open ? 'waiting' : 'failed');
  const [step, setStep] = useState(open ? 'Approve the payment in your wallet.' : expiredStep);
  async function pay() {
    if (!quoteStillOpen(order)) {
      setStatus('failed');
      setStep(expiredStep);
      return;
    }
    setStatus('waiting');
    setStep('Approve the payment in your wallet.');
    const choices = scanWalletChoices(window, order.wallet);
    const provider = choices[0]?.provider;
    if (!provider) {
      setStep('Connect the paying wallet in this browser, or open the payment link.');
      return;
    }
    const prepared = await fetch('/api/pricing', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'blockhash', id: order.id }),
    });
    const block = await prepared.json() as { blockhash?: string; step?: string; error?: string };
    if (!prepared.ok || typeof block.blockhash !== 'string') {
      setStatus('failed');
      setStep(block.step || block.error || 'Could not prepare the payment.');
      return;
    }
    let signature = '';
    try {
      const sent = await provider.signAndSendTransaction(buildPricingTransaction(order, block.blockhash));
      signature = typeof sent === 'string' ? sent : sent?.signature || '';
    } catch {
      setStatus('failed');
      setStep('The wallet did not send the payment.');
      return;
    }
    setStatus('confirming');
    setStep('Wait for Solana to finalize the transaction, then check again.');
    const confirmed = await fetch('/api/pricing', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'confirm', id: order.id, signature }),
    });
    const result = await confirmed.json() as { status?: string; step?: string };
    setStatus(result.status || 'failed');
    setStep(result.step || 'Start a new payment. This one did not match the order.');
  }
  return <section className="pot-pricing-pay" aria-label="Payment">
    <p role="status">{status}. {step}</p>
    <p>Memo <code>{order.memo}</code></p>
    {quoteStillOpen(order) && order.payUrl
      ? <p><a href={order.payUrl}>Open the payment link</a></p>
      : <p>The payment link is closed.</p>}
    <button type="button" disabled={!quoteStillOpen(order)} onClick={() => void pay()}>Approve in your wallet</button>
  </section>;
}
