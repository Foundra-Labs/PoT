import { cookies } from 'next/headers';
import { env } from 'cloudflare:workers';
import PublicProofShell from '@/components/public-proof-shell';
import { PricingCopy } from '@/components/pricing-copy';
import { PricingDesk } from '@/components/pricing-desk';
import './pricing.css';
import { session } from '@/lib/proof/access';
import { accountFromSession } from '@/lib/proof/accounts';
import { pricingDocument } from '@/lib/proof/pricing-page.mjs';
import { loadPricingOrder, loadPricingReceipt, pricingPayLink, pricingRails, readSolPriceUsd } from '@/lib/proof/pricing.mjs';
import { getStore } from '@/lib/proof/runtime';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import { xBotEnabled } from '@/lib/proof/x-reply-bot.mjs';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Pricing | Proof of Touch',
  robots: { index: false, follow: false },
};

export default async function PricingPage({ searchParams }: { searchParams: Promise<{ order?: string | string[] }> }) {
  const rails = pricingRails(env);
  const solPrice = rails.rails.includes('SOL') ? await readSolPriceUsd(fetch, env) : null;
  const query = await searchParams;
  const requested = Array.isArray(query.order) ? query.order[0] : query.order;
  let saved = null;
  try {
    const jar = await cookies();
    const token = jar.get('pot_session')?.value || '';
    if (token) {
      const signed = await session(new Request(transactionOrigin(env) + '/pricing', { headers: { cookie: 'pot_session=' + token } }));
      const accountId = (await accountFromSession(signed))?.id;
      if (accountId) {
        const order = await loadPricingOrder(getStore(), requested);
        const receipt = await loadPricingReceipt(getStore(), accountId, requested);
        if (receipt) {
          saved = { id: requested, plan: receipt.plan, usd: receipt.usd, asset: receipt.asset, expires: 0, receipt };
        } else if (order?.accountId === accountId) {
          saved = { ...order, payUrl: pricingPayLink(order) };
        }
      }
    }
  } catch { saved = null; }
  const html = pricingDocument({
    bot: xBotEnabled(env), rails: rails.rails, receiving: rails.receiving, solPrice, order: saved,
    resume: !saved && typeof requested === 'string' && /^[0-9a-f-]{36}$/i.test(requested),
  });
  return <PublicProofShell badge="Pricing" currentPath="/pricing">
    <div className="pv" dangerouslySetInnerHTML={{ __html: html }} />
    <PricingDesk />
    <PricingCopy />
  </PublicProofShell>;
}
