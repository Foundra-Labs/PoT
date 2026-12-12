import { env } from 'cloudflare:workers';
import { settings, getStore } from '@/lib/proof/runtime';
import { session } from '@/lib/proof/access';
import { accountIdForHealth, coverHealthCheck, refundHealthCredit } from '@/lib/proof/health-credit.mjs';
import { promoDay, promoDecision, promoEnabled, promoPayments, promoPerDay } from '@/lib/proof/promo-scans.mjs';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';
import { solanaBytes } from '@/lib/proof/evidence-packet.mjs';
import { classifyOwner } from '@/lib/proof/supply-read.mjs';
import { coinGeckoCredentials } from '@/lib/proof/gecko-transport.mjs';
import { readCoinGeckoPanel } from '@/lib/proof/coingecko-onchain.mjs';
import { knownIssuer } from '@/lib/proof/known-issuers.mjs';
import { loadBuyerEvidence } from '@/lib/proof/buyers-insiders.mjs';
import { healthVerdict, thirdPartyLine } from '@/lib/proof/token-health.mjs';
import { readTokenAccounts } from '@/lib/proof/token-account-read.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const parsed = { encoding: 'jsonParsed', commitment: 'finalized' };

function readName(method: string, error: unknown) {
  const code = String((error as { message?: string })?.message || '').match(/\(([A-Za-z0-9_-]+)\)/)?.[1] || '';
  return code ? method + ' ' + code : method;
}

async function firstMint(rpcUrl: string, mint: string) {
  if (settings().dedicatedRpc) {
    try {
      const earliest = await readRpc('getTransactionsForAddress', [mint, { transactionDetails: 'signatures', sortOrder: 'asc', limit: 1, commitment: 'finalized', maxSupportedTransactionVersion: 1 }], { endpoints: [rpcUrl], maxAttempts: 1, timeoutMs: 8000 });
      const row = earliest?.data?.[0] || earliest?.value?.data?.[0];
      if (row?.signature) return { ok: true, signature: row.signature, slot: row.slot ?? null, blockTime: row.blockTime };
    } catch { /* The indexed method is Helius-only. Fall through to signatures. */ }
  }
  let before: string | undefined;
  let oldest: { signature?: string; slot?: number; blockTime?: number } | null = null;
  try {
    for (let page = 0; page < 4; page++) {
      const sigs = await readRpc('getSignaturesForAddress', [mint, { limit: 1000, commitment: 'finalized', ...(before ? { before } : {}) }], { endpoints: mainnetReadEndpoints('getSignaturesForAddress', rpcUrl), timeoutMs: 8000 });
      if (!Array.isArray(sigs) || !sigs.length) break;
      oldest = sigs[sigs.length - 1];
      if (sigs.length < 1000 && oldest?.signature) return { ok: true, signature: oldest.signature, slot: oldest.slot ?? null, blockTime: oldest.blockTime };
      before = oldest?.signature;
      if (!before) break;
    }
  } catch { return { ok: false }; }
  return { ok: false };
}

async function creatorFromMint(rpcUrl: string, mint: string, first: { signature: string; slot: number | null }) {
  try {
    const tx = await readRpc('getTransaction', [first.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }], { endpoints: mainnetReadEndpoints('getTransaction', rpcUrl), timeoutMs: 8000 });
    const key = tx?.transaction?.message?.accountKeys?.[0];
    const wallet = typeof key === 'string' ? key : key?.pubkey;
    if (!solanaBytes(wallet, 32)) return { ok: false, read: 'Creator wallet' };
    return { ok: true, wallet, holding: null, sold: false, signature: first.signature, slot: first.slot };
  } catch { return { ok: false, read: 'Creator wallet' }; }
}

function slotOf(read: { context?: { slot?: number } } | null) {
  return Number.isSafeInteger(read?.context?.slot) ? read!.context!.slot! : null;
}

export async function GET(request: Request) {
  const mint = new URL(request.url).searchParams.get('mint') || '';
  if (!solanaBytes(mint, 32)) return json({ error: 'Not a Solana mint.' }, 400);
  let spent = '';
  let spentAccount = '';
  let store: ReturnType<typeof getStore> | null = null;
  if (promoEnabled(env)) {
    try {
      store = getStore();
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const signed = await session(request).catch(() => null);
      const saved = await store.getState('promo-health:v1');
      const decision = await promoDecision(saved, { day: promoDay(), ip, wallet: signed?.address || '', perDay: promoPerDay(env), payments: promoPayments(env), env });
      if (decision.write) await store.putState('promo-health:v1', decision.state);
      else {
        spentAccount = await accountIdForHealth(store, signed);
        const covered = spentAccount ? await coverHealthCheck(store, spentAccount).catch(() => ({ ok: false, spent: '' })) : { ok: false, spent: '' };
        if (!covered.ok) return json({ error: decision.message, href: decision.href, remaining: 0 }, 429);
        spent = covered.spent || '';
      }
    } catch (error) {
      if ((error as { status?: number }).status === 503) return json({ error: 'source unavailable' }, 503);
      /* A storage miss does not turn a free check into a paid one. */
    }
  }
  try {
  const rpcUrl = settings().rpcUrl;
  const read = (method: string, params: unknown[]) => readRpc(method, params, { endpoints: mainnetReadEndpoints(method, rpcUrl), timeoutMs: 8000 });
  const coinGeckoRead = readCoinGeckoPanel(mint, coinGeckoCredentials(env), (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(6000) })).catch(() => null);
  const evidence: Record<string, any> = { mint, thirdParty: {} };
  try {
    const account = await read('getAccountInfo', [mint, parsed]);
    const info = account?.value?.data?.parsed?.type === 'mint' ? account.value.data.parsed.info : null;
    const extensions: string[] = [];
    const extensionAccounts: Record<string, string> = {};
    for (const ext of info?.extensions || []) {
      if (ext?.extension === 'transferFeeConfig') extensions.push('transferFee');
      if (ext?.extension === 'permanentDelegate') { extensions.push('permanentDelegate'); if (ext.state?.delegate) extensionAccounts.permanentDelegate = ext.state.delegate; }
      if (ext?.extension === 'transferHook') { extensions.push('transferHook'); if (ext.state?.programId) extensionAccounts.transferHook = ext.state.programId; }
      if (ext?.extension === 'defaultAccountState' && Number(ext.state?.state) === 2) extensions.push('defaultFrozen');
    }
    evidence.mintAccount = info ? { ok: true, slot: slotOf(account), supply: info.supply, mintAuthority: info.mintAuthority || null, freezeAuthority: info.freezeAuthority || null, extensions, extensionAccounts }
      : { ok: false, read: 'getAccountInfo' };
  } catch (error) { evidence.mintAccount = { ok: false, read: readName('getAccountInfo', error) }; }
  try {
    const largest = await readTokenAccounts(read, 'getTokenLargestAccounts', [mint, { commitment: 'finalized' }]);
    const rows = Array.isArray(largest?.value) ? largest.value : [];
    const addresses = rows.map((row: any) => solanaBytes(row?.address, 32) ? row.address : null).filter(Boolean);
    const owners = addresses.length ? await read('getMultipleAccounts', [addresses, parsed]) : { value: [] };
    const ownerIds = [...new Set(owners.value.map((account: any) => account?.data?.parsed?.info?.owner).filter((owner: string) => solanaBytes(owner, 32)))] as string[];
    const programs = ownerIds.length ? await read('getMultipleAccounts', [ownerIds, parsed]) : { value: [] };
    const programByOwner = new Map<string, string>();
    ownerIds.forEach((owner, index) => { const programId = String(programs.value?.[index]?.owner || ''); if (solanaBytes(programId, 32)) programByOwner.set(owner, programId); });
    const excluded: { owner: string; why: string }[] = [];
    const included: { owner: string; amount: string }[] = [];
    rows.forEach((row: any, index: number) => {
      const owner = owners.value?.[index]?.data?.parsed?.info?.owner;
      if (!solanaBytes(owner, 32) || !/^\d+$/.test(String(row?.amount || ''))) return;
      const kind = classifyOwner(owner, programByOwner.get(owner) || null, mint);
      if (kind.programOwned || kind.label === 'burn') excluded.push({ owner, why: kind.label === 'unlabeled' ? 'program-owned account' : kind.label });
      else included.push({ owner, amount: String(row.amount) });
    });
    evidence.holders = { ok: true, slot: slotOf(largest), supply: evidence.mintAccount?.supply || '0', excluded, included };
  } catch (error) { evidence.holders = { ok: false, read: readName('getTokenLargestAccounts', error) }; }
  try {
    const response = await fetch('https://api.dexscreener.com/latest/dex/tokens/' + mint, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
    const body = response.ok ? await response.json() as { pairs?: any[] } : null;
    const pair = Array.isArray(body?.pairs) ? body.pairs.find((row: any) => row?.chainId === 'solana' && row?.liquidity?.usd != null) : null;
    evidence.liquidity = pair ? { ok: true, amount: '$' + Number(pair.liquidity.usd).toLocaleString('en-US'), pool: pair.pairAddress, lpStatus: 'not read', lpRead: 'LP mint account' }
      : { ok: false, read: 'DexScreener pool lookup' };
  } catch { evidence.liquidity = { ok: false, read: 'DexScreener pool lookup' }; }
  const first = await firstMint(rpcUrl, mint);
  if (!first.ok || !first.signature) {
    evidence.age = { ok: false, read: 'First mint transaction' };
    evidence.creator = { ok: false, read: 'Creator wallet' };
  } else {
    const ageSeconds = Number.isFinite(first.blockTime) ? Math.max(0, Date.now() / 1000 - Number(first.blockTime)) : null;
    evidence.age = { ok: true, signature: first.signature, slot: first.slot ?? null, ageSeconds };
    evidence.creator = await creatorFromMint(rpcUrl, mint, { signature: first.signature, slot: first.slot ?? null });
  }
  const coinGeckoPacked = await coinGeckoRead;
  const geckoHolders = coinGeckoPacked?.panel?.lines?.find(line => line?.label === 'Top holders')?.text;
  if (geckoHolders) evidence.coinGeckoHolders = geckoHolders;
  if (!knownIssuer(mint) && evidence.mintAccount?.ok && evidence.liquidity?.pool) {
    const readIndexed = settings().dedicatedRpc
      ? (method: string, params: unknown[]) => readRpc(method, params, { endpoints: [rpcUrl], maxAttempts: 1, timeoutMs: 8000 })
      : null;
    evidence.buyers = await loadBuyerEvidence({
      mint,
      supply: evidence.mintAccount.supply,
      creator: evidence.creator?.ok ? evidence.creator.wallet : null,
      pool: evidence.liquidity.pool,
      read,
      readIndexed,
      hints: coinGeckoPacked?.hints || null,
    }).catch(() => ({ ok: false, check: 'Early buyers', read: 'getTransaction' }));
  }
  const verdict = healthVerdict(evidence);
  return json({ ...verdict, thirdParty: thirdPartyLine(evidence.thirdParty), coinGecko: coinGeckoPacked?.panel || null });
  } catch {
    if (spent && store) await refundHealthCredit(store, spentAccount, spent).catch(() => false);
    return json({ error: 'source unavailable' }, 503);
  }
}
