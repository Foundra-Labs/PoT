'use client';

import { quoteStillOpen } from '@/lib/proof/pricing.mjs';

/** Compact entry point. The pricing desk owns all approval and recovery states. */
export function PricingPay({ order }: { order: { id: string; memo: string; expires: number; status?: string } }) {
  const open = quoteStillOpen(order);
  return <section className="pot-pricing-pay" aria-label="Payment">
    <p>Memo <code>{order.memo}</code></p>
    {open ? <a href={'/pricing?order=' + encodeURIComponent(order.id)}>Review payment</a>
      : <p role="status">The quote expired. The payment link is closed. Reopen checkout to check your order.</p>}
    {!open && <button type="button" disabled>Review payment</button>}
  </section>;
}
