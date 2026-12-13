import { env } from 'cloudflare:workers';
import { getStore, settings } from '@/lib/proof/runtime';
import { accountIdForHealth, coverHealthCheck, refundHealthCredit } from '@/lib/proof/health-credit.mjs';
import { promoDay, promoDecision, promoEnabled, promoPayments, promoPerDay } from '@/lib/proof/promo-scans.mjs';
import { configuredRateSalt, enforceMarketAnalystDailyRate, enforceRequestRate, enforceWalletHealthDailyRate, enforceWalletRevokeDailyRate, enforceWalletRevokeStatusDailyRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';
import { session } from '@/lib/proof/access';
import { sha256 } from '@/lib/proof/store.mjs';
import { healthCheckWallet, validCardId, validWalletHealthQuery } from '@/lib/proof/wallet-health-query.mjs';
import { buildRevokeTransaction, cacheFresh, cardFresh, pageBriefing, purgeExpiredWalletRows, renderWalletPreviewCard, renderWalletShareCard, WALLET_HEALTH_TTL_MS, walletCardRecord } from '@/lib/proof/wallet-health.mjs';
import { loadWalletHealth, rateLimitedWalletBriefing } from '@/lib/proof/wallet-health-read.mjs';
import { readRevokeStatus } from '@/lib/proof/wallet-revoke-status.mjs';
import { coreBudgetOpen } from '@/lib/proof/gecko-transport.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (body: unknown, status = 200, extra?: Record<string, string>) => Response.json(body, { status, headers: extra ? { ...headers, ...extra } : headers });

function limited(error: { retryMinutes?: number; message?: string; href?: string | null }) {
  const retryMinutes = error.retryMinutes || 1;
  return json({ error: error.message || 'Too many requests. Wait a minute and try again.', href: error.href || undefined, retryMinutes }, 429, { 'Retry-After': String(retryMinutes * 60) });
}

function cardId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function cacheKey(address: string) {
  return 'wallet-health:v1:' + await sha256(configuredRateSalt(env) + '\nwallet-health\n' + address);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!validWalletHealthQuery(url.searchParams)) return json({ error: 'A Solana address is required.' }, 400);
  let store: ReturnType<typeof getStore>;
  try { store = getStore(); }
  catch { return json({ error: 'source unavailable' }, 503); }
  const address = url.searchParams.get('address') || '';
  if (url.searchParams.get('preview') === '1') return preview(store, request, address);
  try {
    await enforceRequestRate(store, request, 'wallet-health', 12, Date.now(), 60_000, env);
  } catch (error) {
    return (error as { status?: number }).status === 429 ? limited(error as { retryMinutes?: number }) : json({ error: 'source unavailable' }, 503);
  }
  const id = url.searchParams.get('id') || '';
  if (validCardId(id)) return card(store, request, id);
  if (url.searchParams.get('revoke') === '1') {
    return revoke(store, request, address, url.searchParams.get('account') || '', url.searchParams.get('signature'));
  }
  let key = '';
  try { key = await cacheKey(address); }
  catch { return json({ error: 'source unavailable' }, 503); }
  if (!coreBudgetOpen()) return json(pageBriefing(rateLimitedWalletBriefing()));
  const offset = Number(url.searchParams.get('offset') || '0');
  try {
    const now = Date.now();
    const saved = await store.getState(key);
    if (cacheFresh(saved, now)) {
      try {
        const mark = await store.getState('wallet-health:purge:v1');
        if (!mark || !Number.isFinite(mark.at) || now - mark.at >= 60_000) {
          await purgeExpiredWalletRows(store, now);
          await store.putState('wallet-health:purge:v1', { at: now });
        }
      } catch { /* A fresh hit can still be returned. */ }
      return json({ ...pageBriefing(saved.briefing, offset), cardId: saved.cardId || '' });
    }
    if (saved) {
      try { await store.run('DELETE FROM system_state WHERE key=?', key); } catch { /* The live read still replaces it. */ }
    }
  } catch { /* A cache miss still tries a live read. */ }
  try {
    await enforceRequestRate(store, request, 'wallet-health-day', ipDailyLimits['wallet-health-day'], Date.now(), 86_400_000, env);
  } catch (error) {
    return (error as { status?: number }).status === 429 ? limited(error as { retryMinutes?: number }) : json({ error: 'source unavailable' }, 503);
  }
  let spent = '';
  let spentAccount = '';
  if (promoEnabled(env)) {
    try {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const signed = await session(request).catch(() => null);
      const saved = await store.getState('promo-health:v1');
      const decision = await promoDecision(saved, { day: promoDay(), ip, wallet: healthCheckWallet(signed), perDay: promoPerDay(env), payments: promoPayments(env), env });
      if (decision.write) await store.putState('promo-health:v1', decision.state);
      else {
        spentAccount = await accountIdForHealth(store, signed);
        const covered = spentAccount ? await coverHealthCheck(store, spentAccount).catch(() => ({ ok: false, spent: '' })) : { ok: false, spent: '' };
        if (!covered.ok) return json({ error: decision.message, href: decision.href, remaining: 0 }, 429);
        spent = covered.spent || '';
      }
    } catch { /* A storage miss does not turn a health check into a paid one. */ }
  }
  const refund = () => spent ? refundHealthCredit(store, spentAccount, spent).catch(() => false) : Promise.resolve(false);
  try {
    await enforceWalletHealthDailyRate(store);
  } catch (error) {
    await refund();
    return (error as { status?: number }).status === 429 ? limited(error as { retryMinutes?: number }) : json({ error: 'source unavailable' }, 503);
  }
  try {
    const rpcUrl = settings().rpcUrl;
    const rpc = (method: string, params: unknown[]) => readRpc(method, params, { endpoints: mainnetReadEndpoints(method, rpcUrl), timeoutMs: 8000 });
    const briefing = await loadWalletHealth(address, {
      rpc,
      fetchImpl: fetch,
      proKey: env.POT_COINGECKO_PRO_KEY,
      reservePro: () => enforceMarketAnalystDailyRate(store),
    });
    const now = Date.now();
    const publicId = cardId();
    const shareId = url.searchParams.get('share') === '1' ? cardId() : '';
    const briefingRecord = { at: now, expires: now + WALLET_HEALTH_TTL_MS, briefing, cardId: publicId };
    const publicCard = walletCardRecord({ briefing, now });
    try {
      await purgeExpiredWalletRows(store, now);
      await store.putState(key, briefingRecord);
      await store.putState('wallet-card:v1:' + publicId, publicCard);
      if (shareId) await store.putState('wallet-card:v1:' + shareId, walletCardRecord({ briefing, now, share: true, address }));
    } catch { /* The live read can still be shown. */ }
    return json({ ...pageBriefing(briefing, offset), cardId: publicId, ...(shareId ? { shareCardId: shareId } : {}) });
  } catch (error) {
    await refund();
    const status = (error as { status?: number }).status;
    if (status === 429) return limited(error as { retryMinutes?: number });
    return json({ error: 'source unavailable' }, 503);
  }
}

async function preview(store: ReturnType<typeof getStore>, request: Request, address: string) {
  try {
    await enforceRequestRate(store, request, 'wallet-health-card-day', ipDailyLimits['wallet-health-card-day'], Date.now(), 86_400_000, env);
  } catch (error) {
    return (error as { status?: number }).status === 429 ? limited(error as { retryMinutes?: number }) : json({ error: 'source unavailable' }, 503);
  }
  let briefing = null;
  try {
    const saved = await store.getState(await cacheKey(address));
    if (cacheFresh(saved, Date.now())) briefing = saved.briefing;
  } catch { briefing = null; }
  try {
    const bytes = renderWalletPreviewCard(briefing);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Response(copy.buffer, { status: 200, headers: { ...headers, 'content-type': 'image/png', 'Cache-Control': briefing ? 'public, max-age=60' : 'no-store' } });
  } catch { return json({ error: 'source unavailable' }, 503); }
}

async function card(store: ReturnType<typeof getStore>, request: Request, id: string) {
  try {
    await enforceRequestRate(store, request, 'wallet-health-card-day', ipDailyLimits['wallet-health-card-day'], Date.now(), 86_400_000, env);
  } catch (error) {
    return (error as { status?: number }).status === 429 ? limited(error as { retryMinutes?: number }) : json({ error: 'source unavailable' }, 503);
  }
  const now = Date.now();
  try { await purgeExpiredWalletRows(store, now); } catch { /* A single expired card is still refused below. */ }
  const saved = await store.getState('wallet-card:v1:' + id).catch(() => null);
  if (!cardFresh(saved, now)) {
    try { await store.run('DELETE FROM system_state WHERE key=?', 'wallet-card:v1:' + id); } catch { /* The response is still a miss. */ }
    return json({ error: 'source unavailable' }, 404);
  }
  const short = typeof saved.short === 'string' ? saved.short : '';
  try {
    const bytes = renderWalletShareCard({
      red: Number(saved.counts?.red) || 0,
      amber: Number(saved.counts?.amber) || 0,
      green: Number(saved.counts?.green) || 0,
      grey: Number(saved.counts?.grey) || 0,
      delegates: Number(saved.delegateCount) || 0,
      includeAddress: Boolean(short),
      address: short,
      checkedAt: typeof saved.checkedAt === 'string' ? saved.checkedAt : '',
    });
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Response(copy.buffer, { status: 200, headers: { ...headers, 'content-type': 'image/png' } });
  } catch { return json({ error: 'source unavailable' }, 503); }
}

async function revoke(store: ReturnType<typeof getStore>, request: Request, address: string, account: string, signature: string | null) {
  try {
    const scope = signature ? 'wallet-health-revoke-status-day' : 'wallet-health-revoke-day';
    await enforceRequestRate(store, request, scope, ipDailyLimits[scope], Date.now(), 86_400_000, env);
    if (signature) await enforceWalletRevokeStatusDailyRate(store);
    else await enforceWalletRevokeDailyRate(store);
  } catch (error) {
    return (error as { status?: number }).status === 429 ? limited(error as { retryMinutes?: number }) : json({ error: 'source unavailable' }, 503);
  }
  try {
    const rpcUrl = settings().rpcUrl;
    const read = (method: string, params: unknown[]) => readRpc(method, params, {
      endpoints: mainnetReadEndpoints(method, rpcUrl), timeoutMs: 8000, ...(signature ? { maxAttempts: 1 } : {}),
    });
    if (signature) return json(await readRevokeStatus(read, { owner: address, account, signature }));
    const accountInfo = await read('getAccountInfo', [account, { encoding: 'jsonParsed', commitment: 'finalized' }]) as { value?: { owner?: string; data?: { parsed?: { info?: { owner?: string; delegate?: string; delegatedAmount?: { amount?: string } } } } } };
    const value = accountInfo?.value;
    const info = value?.data?.parsed?.info;
    if (!value || info?.owner !== address) return json({ error: 'This token account is not owned by that wallet.' }, 400);
    const amount = String(info?.delegatedAmount?.amount || '');
    if (!info?.delegate || !/^[1-9]\d*$/.test(amount)) return json({ error: 'No delegate amount is set on this account.' }, 400);
    const block = await read('getLatestBlockhash', [{ commitment: 'confirmed' }]) as { value?: { blockhash?: string } };
    if (!block?.value?.blockhash) return json({ error: 'source unavailable' }, 503);
    const built = buildRevokeTransaction({ owner: address, tokenAccount: account, programId: value.owner || '', recentBlockhash: block.value.blockhash });
    return json({ ...built, note: 'Optional. Your wallet signs this. Proof of Touch does not sign or hold your key.' });
  } catch { return json({ error: 'source unavailable' }, 503); }
}
