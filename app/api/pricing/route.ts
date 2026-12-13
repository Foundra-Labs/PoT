import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { existingAccountForWallet, existingAccountForX } from '@/lib/proof/accounts';
import { isSignature } from '@/lib/proof/scan-payment.mjs';
import { enforceRequestRate, rateSaltMode } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import { walletAddress } from '@/lib/proof/wallet.mjs';
import { rpc } from '@/lib/proof/wallet-live';
import { xCredentials } from '@/lib/proof/x-auth.mjs';
import {
  buildPricingOrder, grantPricingOrder, invoicePayer, loadPricingOrder, loadPricingReceipt, matchingSolQuote, matchesUsdcInvoice, pricingMemo, pricingPayUrl, pricingPlan, pricingRails,
  pricingStatus, quoteCoversPayment, quoteStillOpen, readSolPriceUsd, requotePricingOrder, savePricingOrder, xMoneyLive,
} from '@/lib/proof/pricing.mjs';

export const dynamic = 'force-dynamic';

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

function html(status: number, title: string, body: string) {
  return new Response('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + '</title></head><body><h1>' + title + '</h1>' + body + '</body></html>', {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

async function readBody(request: Request) {
  const type = request.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    const body = await request.json();
    return body && typeof body === 'object' ? body as Record<string, unknown> : {};
  }
  const form = await request.formData();
  return Object.fromEntries(form.entries()) as Record<string, string>;
}

function payerAddress(value: unknown) {
  if (typeof value !== 'string') return '';
  try { return walletAddress(value); } catch { return ''; }
}

async function buyer(request: Request, hinted: unknown) {
  const signed = await session(request);
  if (!signed) return null;
  if (signed.kind === 'wallet') {
    if (typeof signed.accountId !== 'string' || !signed.address) return null;
    const account = await existingAccountForWallet(signed.address).catch(() => null);
    if (!account || account.id !== signed.accountId) return null;
    return { accountId: account.id, payer: signed.address };
  }
  if (signed.kind === 'x') {
    if (typeof signed.accountId !== 'string') return null;
    let payer = '';
    try {
      const account = await existingAccountForX(signed.xUserId);
      payer = account?.primaryWallet || account?.wallets?.[0] || '';
    } catch { payer = ''; }
    if (!payer) payer = payerAddress(hinted);
    return { accountId: signed.accountId, payer };
  }
  if (!signed.address) return null;
  const account = await existingAccountForWallet(signed.address).catch(() => null);
  if (!account?.id) return null;
  return { accountId: account.id, payer: signed.address };
}

async function finalizedTransaction(signature: string) {
  return rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
}

function payView(order: { id: string; plan: string; usd: number; asset: string; expires: number; reference: string; lamports?: number; solPriceUsd?: number; usdcAmount?: string }) {
  const view = {
    id: order.id, plan: order.plan, usd: order.usd, asset: order.asset, expires: order.expires,
    reference: order.reference, memo: pricingMemo(order.reference), payUrl: pricingPayUrl(order),
    ...pricingStatus('waiting'),
  };
  if (order.asset === 'SOL') return { ...view, lamports: order.lamports, solPriceUsd: order.solPriceUsd, quote: 'Quote held for 10 minutes' };
  return { ...view, usdcAmount: order.usdcAmount };
}

export async function POST(request: Request) {
  const origin = transactionOrigin(env);
  if (request.headers.get('origin') !== origin) return html(403, 'Forbidden', '<p>Forbidden</p>');
  // The salt keys the per-IP bucket. When it is absent, skipping the limit still leaves sign-in and the order checks in place.
  // When it is set, a full bucket is 429 and a broken store is 503 so a payment is not counted as unlimited.
  if (rateSaltMode(env) === 'configured') {
    try {
      await enforceRequestRate(getStore(), request, 'pricing', 20, Date.now(), 60_000, env);
    } catch (error) {
      const status = (error as { status?: number }).status === 429 ? 429 : 503;
      return json({ error: status === 429 ? 'Too many payment requests. Wait a minute.' : 'Payments are unavailable.' }, status);
    }
  }
  let body: Record<string, unknown>;
  try { body = await readBody(request); } catch { return json({ error: 'Bad request' }, 400); }
  const wantsJson = (request.headers.get('content-type') || '').includes('application/json') || request.headers.get('accept') === 'application/json';
  const who = await buyer(request, body.payer);
  if (!who) {
    const x = Boolean(xCredentials(env));
    if (wantsJson) return json({ signIn: true, x }, 401);
    return html(401, 'Sign in to pay', '<p>Sign in to pay. The pass or credits are added to that account.</p>'
      + (x ? '<p><a href="/api/auth/x">Sign in with X</a></p>' : '')
      + '<p><a href="/account">Sign in to pay</a></p>');
  }
  const rails = pricingRails(env);
  const action = body.action === 'confirm' || body.action === 'requote' || body.action === 'blockhash' ? body.action : 'order';
  if (action === 'order') {
    const plan = pricingPlan(typeof body.plan === 'string' ? body.plan : '');
    const rail = body.rail === 'USDC' || body.rail === 'X_MONEY' ? body.rail : 'SOL';
    if (!plan) return json({ error: 'Unknown plan' }, 400);
    if (rail === 'X_MONEY') {
      if (!xMoneyLive(env)) return json({ error: 'Not available' }, 404);
      return json({ ...pricingStatus('waiting'), step: 'X Money is not taking payments yet.' });
    }
    if (!rails.rails.includes(rail)) return json({ error: 'That payment rail is unavailable.' }, 400);
    if (rail !== 'USDC' && !who.payer) return json({ error: 'Connect a wallet to pay.' }, 400);
    const priceUsd = rail === 'SOL' ? await readSolPriceUsd(fetch, env) : 1;
    if (rail === 'SOL' && !priceUsd) return json({ error: 'SOL price is unavailable.' }, 503);
    const order = buildPricingOrder({
      accountId: who.accountId, plan: plan.id, rail, priceUsd: priceUsd || 1, receiving: rails.receiving, payer: who.payer,
    });
    if (!order) return json({ error: 'Could not open this order.' }, 400);
    await savePricingOrder(getStore(), order);
    const view = payView(order);
    if (!wantsJson) return new Response(null, { status: 303, headers: { Location: origin + '/pricing?order=' + order.id, 'Cache-Control': 'no-store' } });
    return json(view);
  }
  const store = getStore();
  const orderId = typeof body.order === 'string' ? body.order : typeof body.id === 'string' ? body.id : '';
  const order = await loadPricingOrder(store, orderId);
  if (order && order.accountId !== who.accountId) return json({ error: 'Unknown order' }, 404);
  const paid = await loadPricingReceipt(store, who.accountId, orderId);
  if (paid) return json({ ...pricingStatus('finalized'), receipt: paid }, action === 'confirm' ? 200 : 409);
  if (!order) return json({ error: 'Unknown order' }, 404);
  const now = Date.now();
  if (action === 'blockhash') {
    if (!quoteStillOpen(order, now)) return json({ ...pricingStatus('failed'), step: 'The quote expired. Start again for a new quote.' }, 409);
    const latest = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const blockhash = latest?.value?.blockhash;
    if (typeof blockhash !== 'string') return json({ error: 'Could not prepare the payment.' }, 503);
    return json({ blockhash });
  }
  if (action === 'requote') {
    const owner = crypto.randomUUID();
    const lease = 'chain-scan:' + order.accountId;
    if (!await store.acquire(lease, owner, 60)) return json({ ...pricingStatus('confirming') }, 409);
    try {
      const current = await loadPricingOrder(store, order.id);
      const receipt = await loadPricingReceipt(store, who.accountId, orderId);
      if (receipt) return json({ ...pricingStatus('finalized'), receipt }, 409);
      if (!current || current.status === 'finalized') {
        return json({ ...pricingStatus('finalized'), step: 'This order is already paid.' }, 409);
      }
      if (current.expires > now) return json({ ...payView(current), error: 'The quote is still held.' }, 409);
      const priceUsd = await readSolPriceUsd(fetch, env);
      const next = priceUsd ? requotePricingOrder(current, priceUsd, now) : null;
      if (!next) return json({ ...pricingStatus('failed'), step: 'The quote expired. Start again for a new quote.' });
      await savePricingOrder(store, next);
      return json(payView(next));
    } finally {
      await store.release(lease, owner);
    }
  }
  const supplied = typeof body.signature === 'string' ? body.signature : '';
  if (supplied && !isSignature(supplied)) return json(pricingStatus('failed'));
  const owner = crypto.randomUUID();
  const lease = 'chain-scan:' + order.accountId;
  if (!await store.acquire(lease, owner, 60)) return json({ ...pricingStatus('confirming') }, 409);
  try {
    const receipt = await loadPricingReceipt(store, who.accountId, orderId);
    if (receipt) return json({ ...pricingStatus('finalized'), receipt });
    const paidAmount = (candidate: { blockTime?: number }, candidateSignature: string) => {
      if (order.asset === 'USDC') {
        return quoteCoversPayment(order, candidate.blockTime) && matchesUsdcInvoice(candidate, candidateSignature, order, { finalized: true })
          ? order.usdcAmount : null;
      }
      return matchingSolQuote(order, candidate, candidateSignature)?.lamports ?? null;
    };
    let signature = supplied;
    let tx = null;
    if (signature) tx = await finalizedTransaction(signature);
    else {
      const references = [order.reference];
      if (typeof order.previous?.reference === 'string' && order.previous.reference !== order.reference) references.push(order.previous.reference);
      for (const reference of references) {
        const listed = await rpc('getSignaturesForAddress', [reference, { commitment: 'finalized', limit: 5 }]);
        const rows = Array.isArray(listed) ? listed : [];
        for (const row of rows) {
          if (!row || row.err || !isSignature(row.signature)) continue;
          const candidate = await finalizedTransaction(row.signature);
          if (!candidate || !paidAmount(candidate, row.signature)) continue;
          signature = row.signature;
          tx = candidate;
          break;
        }
        if (tx) break;
      }
    }
    if (!tx || !signature) return json(pricingStatus('confirming'));
    const amount = paidAmount(tx, signature);
    if (!amount) return json({ ...pricingStatus('failed'), step: 'This payment did not match a quote that was still open. Start again.' });
    const granted = await grantPricingOrder(store, order, signature, owner, now, invoicePayer(tx, order), amount);
    if (!granted) return json(pricingStatus('failed'));
    return json({ ...pricingStatus('finalized'), receipt: granted });
  } catch {
    return json(pricingStatus('confirming'), 503);
  } finally {
    await store.release(lease, owner);
  }
}
