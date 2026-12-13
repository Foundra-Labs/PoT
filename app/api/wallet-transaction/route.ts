import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { accountFromSession } from '@/lib/proof/accounts';
import { receivingWallet } from '@/lib/proof/chain-plan.mjs';
import { loadPricingOrder, loadPricingReceipt, quoteStillOpen } from '@/lib/proof/pricing.mjs';
import { enforceRequestRate, rateSaltMode, readJsonBody } from '@/lib/proof/request-security.mjs';
import { configuredRpc } from '@/lib/proof/rpc-config';
import { readRpc } from '@/lib/proof/rpc-transport.mjs';
import { getStore } from '@/lib/proof/runtime';
import { outstanding } from '@/lib/proof/scan-checkout';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import { handleWalletTransaction, WalletRequestError } from '@/lib/proof/wallet-transaction-server.mjs';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

async function paymentOrder(input: Record<string, unknown>, store: ReturnType<typeof getStore>, accountId: string, wallet: string) {
  const recipient = receivingWallet(env);
  const unavailable = () => new WalletRequestError('Checkout changed or expired. Check your payment status before continuing.', 409);
  if (!recipient) throw unavailable();
  if (input.kind === 'pricing') {
    const order = await loadPricingOrder(store, input.id);
    if (await loadPricingReceipt(store, accountId, input.id)) {
      throw new WalletRequestError('This order has already been paid. Check your receipt.', 409, false);
    }
    if (!order || order.accountId !== accountId || order.receiving !== recipient || !order.wallet ||
        (wallet && order.wallet !== wallet) || !quoteStillOpen(order)) throw unavailable();
    return order;
  }
  if (!wallet) throw new WalletRequestError('Sign in with your paying wallet.', 401);
  const orders = await outstanding(accountId, wallet);
  const scan = orders.find(row => row.reference === input.reference);
  if (!scan || scan.wallet !== wallet || scan.account !== accountId || scan.treasury !== recipient ||
      !['single', 'monthly'].includes(scan.plan)) throw unavailable();
  return { ...scan, receiving: scan.treasury, asset: 'SOL' };
}

export async function POST(request: Request) {
  const origin = transactionOrigin(env);
  if (request.headers.get('origin') !== origin || new URL(request.url).origin !== origin) {
    return json({ error: 'Wallet transactions are unavailable here.', notSubmitted: true }, 403);
  }
  let input;
  try { input = await readJsonBody(request, 3072); }
  catch { return json({ error: 'Invalid wallet request.', notSubmitted: true }, 400); }
  if (!['simulate', 'submit'].includes(input.action) || !['pricing', 'scan', 'revoke'].includes(input.kind)) {
    return json({ error: 'Invalid wallet request.', notSubmitted: true }, 400);
  }
  if (input.kind === 'scan' && env.POT_DEMO === '1') {
    return json({ error: 'Scan purchases are unavailable here.', notSubmitted: true }, 403);
  }
  try {
    const store = getStore();
    // Match /api/pricing's policy for existing signed-in buyers. Public
    // revocations and private scan checkouts always require a rate salt.
    if (input.kind !== 'pricing' || rateSaltMode(env) === 'configured') {
      try { await enforceRequestRate(store, request, 'wallet-transaction', 20, env); }
      catch (error) {
        if ((error as { status?: number })?.status !== 429) throw error;
        return json({ error: 'Too many wallet requests. Try again in a minute.', notSubmitted: true }, 429);
      }
    }
    // Keep signed bytes on one endpoint. Never use public fallback rotation or
    // retry a send after a lost response.
    const endpoints = [await configuredRpc() || 'https://api.mainnet-beta.solana.com'];
    const signal = AbortSignal.timeout(15_000);
    const rpc = (method: string, params: unknown[]) => readRpc(method, params, { endpoints, signal, timeoutMs: 5000, maxAttempts: 1 });
    if (input.kind === 'revoke') return json(await handleWalletTransaction(input, null, store, rpc));
    const signed = await session(request);
    const account = await accountFromSession(signed);
    if (!account) throw new WalletRequestError('Sign in to the account that opened this checkout.', 401);
    // Coordinate submit with scan cancellation, settlement and repricing.
    const owner = crypto.randomUUID(), lease = 'chain-scan:' + account.id;
    const submitting = input.action === 'submit';
    if (submitting && !await store.acquire(lease, owner, 45)) {
      throw new WalletRequestError('A checkout update is in progress. Check your payment status.', 409, false);
    }
    try {
      const order = await paymentOrder(input, store, account.id, signed.address || '');
      return json(await handleWalletTransaction(input, order, store, rpc));
    } finally {
      if (submitting) await store.release(lease, owner);
    }
  } catch (error) {
    if (error instanceof WalletRequestError) {
      return json({ error: error.message, ...(error.notSubmitted ? { notSubmitted: true } : {}) }, error.status);
    }
    return json({ error: input.action === 'submit'
      ? 'Submission could not be confirmed. Check wallet activity before trying again.'
      : 'Could not check this transaction on Solana. No request was sent to your wallet.' }, 503);
  }
}
