import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { EvidenceStore, sha256 } from '../lib/proof/store.mjs';
import {
  ANNUAL_SAVE_USD, FINAL_SALE, FREE_LINE, PRICING_HERO, PRICING_PLANS, QUOTE_MS, USDC_MINT,
  buildPricingOrder, grantPricingOrder, invoicePayer, lamportsForUsd, matchesUsdcInvoice, pricingPayLink, pricingPayUrl, pricingRails,
  matchingSolQuote, quoteCoversPayment, readSolPriceUsd, requotePricingOrder, SOL_PRICE_MAX_AGE_MS, usdcAccountFor, xMoneyLive,
} from '../lib/proof/pricing.mjs';
import { buildPricingTransaction } from '../lib/proof/pricing-payment.mjs';
import { computeBudgetKind } from '../lib/proof/scan-payment.mjs';
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { pricingDocument } from '../lib/proof/pricing-page.mjs';
const DEMO_RECEIVING_WALLET = '3qywYFmCbouvC2EDKbe7FSDxgjYFPcJ1V2nYtSvKAmCV';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { STAGING_ORIGIN } from '../lib/proof/site-origins.mjs';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';

const origin = 'https://proofoftouch.com';
const payer = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 1));
const receiving = USDC_MINT;
const accountId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';

const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter('file:pricing-route-' + ${JSON.stringify(crypto.randomUUID())} + '?mode=memory&cache=private');
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_RATE_SALT: 'rate-salt-value-16', POT_RECEIVING_WALLET: '${receiving}', POT_DEMO: '1' };
`);
const rpcStubUrl = 'data:text/javascript,' + encodeURIComponent(`
  export async function rpc(method, params) {
    const fx = globalThis.pricingRpc || {};
    (fx.calls ||= []).push([method, params && params[0]]);
    if (method === 'getTransaction') {
      const signature = params && params[0];
      if (fx.txs && signature && Object.prototype.hasOwnProperty.call(fx.txs, signature)) return fx.txs[signature];
      return fx.tx || null;
    }
    if (method === 'getSignaturesForAddress') return fx.byAddress ? fx.byAddress[params && params[0]] || [] : fx.sigs || [];
    if (method === 'getLatestBlockhash') return { value: { blockhash: fx.blockhash || '' } };
    return null;
  }
`);
const scannerStubUrl = 'data:text/javascript,' + encodeURIComponent(
  'export async function tokenScanner() { return { network: "solana", tokens: [], checkedAt: 100 }; }',
);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: fixtureUrl, shortCircuit: true };
  if (specifier === '@/lib/proof/wallet-live') return { url: rpcStubUrl, shortCircuit: true };
  if (specifier === '@/lib/proof/token-scanner') return { url: scannerStubUrl, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const file = /\.(?:mjs|ts|tsx|js)$/.test(rest) ? rest : rest + '.ts';
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:mjs|ts|tsx|js|json)$/.test(specifier)
    && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { db, env } = await import(fixtureUrl);
const { getStore } = await import('../lib/proof/runtime.ts');
const route = await import('../app/api/pricing/route.ts');
const scanner = await import('../app/api/scanner/route.ts');
const { takeHealthCredit, passActive, refundHealthCredit, coverHealthCheck } = await import('../lib/proof/health-credit.mjs');
after(() => { hook.deregister(); db.database.close(); });

test('catalog prices, the annual saving and the free line are fixed', () => {
  assert.equal(PRICING_PLANS['pro-30'].usd, 9);
  assert.equal(PRICING_PLANS['pro-30'].days, 30);
  assert.equal(PRICING_PLANS['pro-365'].usd, 79);
  assert.equal(PRICING_PLANS['pro-365'].days, 365);
  assert.deepEqual([PRICING_PLANS['credits-20'].usd, PRICING_PLANS['credits-20'].credits], [5, 20]);
  assert.deepEqual([PRICING_PLANS['credits-60'].usd, PRICING_PLANS['credits-60'].credits], [12, 60]);
  assert.deepEqual([PRICING_PLANS['credits-200'].usd, PRICING_PLANS['credits-200'].credits], [30, 200]);
  assert.equal(ANNUAL_SAVE_USD, 12 * 9 - 79);
  assert.equal(FREE_LINE, 'Your first 3 health checks each day are on us. The Scanner is part of Pro.');
  const html = pricingDocument({ bot: false, rails: ['SOL', 'USDC'], receiving, solPrice: 150.25, receipts: [] });
  assert.match(html, new RegExp(FREE_LINE.replace(/[.]/g, '\\.')));
  assert.match(html, new RegExp(PRICING_HERO.replace(/[.]/g, '\\.')));
  assert.match(html, />Pay \$9</);
  assert.match(html, /All sales are final\. By paying you agree to the <a href="\/terms">Terms<\/a>/);
  assert.match(html, new RegExp(FINAL_SALE));
  assert.equal(html.includes('X reply bot'), false);
  assert.equal(html.includes('Pay with X Money'), false);
  assert.equal(html.includes('DAO'), false);
  assert.equal(html.toLowerCase().includes('treasury'), false);
  const withoutHero = html.replace(PRICING_HERO, '').replaceAll('token check', '');
  assert.equal(withoutHero.toLowerCase().includes('token'), false);
  assert.match(pricingDocument({ bot: true, rails: ['SOL'], receiving, solPrice: null, receipts: [] }), /X reply bot/);
  assert.match(pricingDocument({ bot: false, rails: ['SOL', 'USDC', 'X_MONEY'], receiving, solPrice: null, receipts: [] }), /Pay with X Money/);
});

test('a SOL quote locks for 10 minutes and a later price does not reuse it', async () => {
  const now = Date.UTC(2026, 11, 6, 12);
  const order = buildPricingOrder({ accountId, plan: 'pro-30', rail: 'SOL', priceUsd: 100, receiving, payer, now });
  assert.equal(order.usd, 9);
  assert.equal(order.lamports, lamportsForUsd(9, 100));
  assert.equal(order.expires, now + QUOTE_MS);
  assert.equal(requotePricingOrder(order, 200, now), null);
  const next = requotePricingOrder(order, 200, now + QUOTE_MS + 1);
  assert.ok(next.lamports < order.lamports);
  assert.equal(next.expires, now + QUOTE_MS + 1 + QUOTE_MS);
  assert.equal(next.usd, 9);
  assert.equal(next.previous.lamports, order.lamports);
  assert.equal(next.previous.reference, order.reference);
  assert.equal(next.previous.expires, order.expires);
  assert.notEqual(next.reference, order.reference);
  const oldTime = Math.floor(order.expires / 1000);
  const oldTx = {
    blockTime: oldTime,
    meta: { err: null, preBalances: [200_000_000, 1, 0], postBalances: [200_000_000 - order.lamports, 1 + order.lamports, 0] },
    transaction: { signatures: ['sig'], message: { accountKeys: [
      { pubkey: payer, signer: true }, { pubkey: receiving }, { pubkey: order.reference },
    ], instructions: [
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + order.reference },
      { programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: payer, destination: receiving, lamports: order.lamports } } },
    ] } },
  };
  assert.equal(matchingSolQuote(next, oldTx, 'sig')?.reference, order.reference);
  const lateOld = structuredClone(oldTx);
  lateOld.blockTime = oldTime + 1;
  assert.equal(matchingSolQuote(next, lateOld, 'sig'), null);
  const freshTx = structuredClone(oldTx);
  freshTx.blockTime = Math.floor(next.expires / 1000);
  freshTx.meta.postBalances = [200_000_000 - next.lamports, 1 + next.lamports, 0];
  freshTx.transaction.message.accountKeys[2] = { pubkey: next.reference };
  freshTx.transaction.message.instructions[0].parsed = 'POT-ORDER:' + next.reference;
  freshTx.transaction.message.instructions[1].parsed.info.lamports = next.lamports;
  assert.equal(matchingSolQuote(next, freshTx, 'sig')?.reference, next.reference);
  const budgetProgram = 'ComputeBudget111111111111111111111111111111';
  const budgeted = structuredClone(freshTx);
  budgeted.transaction.message.instructions.push(
    { programId: budgetProgram, parsed: { type: 'setComputeUnitLimit' } },
    { programId: budgetProgram, parsed: { type: 'setComputeUnitPrice' } },
  );
  assert.equal(matchingSolQuote(next, budgeted, 'sig')?.reference, next.reference);
  const heap = structuredClone(budgeted);
  heap.transaction.message.instructions.push({ programId: budgetProgram, parsed: { type: 'requestHeapFrame' } });
  assert.equal(matchingSolQuote(next, heap, 'sig'), null);
  const otherProgram = structuredClone(freshTx);
  otherProgram.transaction.message.instructions.push({ programId: 'Vote111111111111111111111111111111111111111' });
  assert.equal(matchingSolQuote(next, otherProgram, 'sig'), null);
  assert.equal(quoteCoversPayment(order, Math.floor(order.expires / 1000)), true);
  assert.equal(quoteCoversPayment(order, Math.floor(order.expires / 1000) + 1), false);
  assert.equal(quoteCoversPayment(order, null), false);
  const fresh = await readSolPriceUsd(async url => {
    assert.match(String(url), /include_last_updated_at=true/);
    assert.equal(String(url).includes('secret-key'), false);
    return Response.json({ solana: { usd: 100, last_updated_at: Math.floor(now / 1000) } });
  }, { POT_COINGECKO_DEMO_KEY: 'secret-key' }, now);
  assert.equal(fresh, 100);
  const stale = await readSolPriceUsd(async () => Response.json({
    solana: { usd: 100, last_updated_at: Math.floor(now / 1000) - SOL_PRICE_MAX_AGE_MS / 1000 - 1 },
  }), {}, now);
  assert.equal(stale, null);
  assert.equal(await readSolPriceUsd(async () => Response.json({ solana: { usd: 100 } }), {}, now), null);
});

test('USDC matches the mint, recipient, signer and exact amount, and only when finalized', () => {
  const order = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer });
  assert.equal(order.usdcAmount, '5000000');
  const keys = [
    { pubkey: payer, signer: true },
    { pubkey: order.usdcAccount, signer: false, writable: true },
    { pubkey: order.reference, signer: false },
  ];
  const tx = {
    meta: {
      err: null,
      preBalances: [10, 1, 0],
      postBalances: [9, 1, 0],
      preTokenBalances: [{ accountIndex: 1, mint: USDC_MINT, uiTokenAmount: { amount: '100', decimals: 6 } }],
      postTokenBalances: [{ accountIndex: 1, mint: USDC_MINT, uiTokenAmount: { amount: '5000100', decimals: 6 } }],
    },
    transaction: { signatures: ['sig'], message: { accountKeys: keys, instructions: [
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + order.reference },
      { programId: TOKEN_PROGRAM_ID.toBase58(), parsed: { type: 'transferChecked', info: { destination: order.usdcAccount, tokenAmount: { amount: order.usdcAmount, decimals: 6 } } } },
    ] } },
  };
  assert.equal(matchesUsdcInvoice(tx, 'sig', order, { finalized: true }), true);
  assert.equal(matchesUsdcInvoice(tx, 'sig', order, { finalized: false }), false);
  const wrongMint = structuredClone(tx);
  wrongMint.meta.postTokenBalances[0].mint = payer;
  assert.equal(matchesUsdcInvoice(wrongMint, 'sig', order, { finalized: true }), false);
  const wrongAmount = structuredClone(tx);
  wrongAmount.meta.postTokenBalances[0].uiTokenAmount.amount = '5000101';
  assert.equal(matchesUsdcInvoice(wrongAmount, 'sig', order, { finalized: true }), false);
  const wrongRecipient = structuredClone(tx);
  wrongRecipient.meta.postTokenBalances[0].accountIndex = 0;
  assert.equal(matchesUsdcInvoice(wrongRecipient, 'sig', order, { finalized: true }), false);
  const twoMemos = structuredClone(tx);
  twoMemos.transaction.message.instructions.push({ programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:other' });
  assert.equal(matchesUsdcInvoice(twoMemos, 'sig', order, { finalized: true }), false);
  const noMemo = structuredClone(tx);
  noMemo.transaction.message.instructions = [];
  assert.equal(matchesUsdcInvoice(noMemo, 'sig', order, { finalized: true }), false);
  const firstAta = structuredClone(tx);
  firstAta.meta.preTokenBalances = [];
  firstAta.meta.postTokenBalances[0].uiTokenAmount.amount = order.usdcAmount;
  assert.equal(matchesUsdcInvoice(firstAta, 'sig', order, { finalized: true }), true);
  assert.equal(usdcAccountFor(DEMO_RECEIVING_WALLET), getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), new PublicKey(DEMO_RECEIVING_WALLET)).toBase58());
  assert.notEqual(usdcAccountFor(DEMO_RECEIVING_WALLET), DEMO_RECEIVING_WALLET);
  const create = (ata, owner, mint = USDC_MINT) => ({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
    data: Uint8Array.from([1]),
    keys: [
      { pubkey: payer },
      { pubkey: ata },
      { pubkey: owner },
      { pubkey: mint },
    ],
  });
  const transfer = {
    programId: TOKEN_PROGRAM_ID.toBase58(),
    parsed: { type: 'transferChecked', info: { destination: order.usdcAccount, tokenAmount: { amount: order.usdcAmount, decimals: 6 } } },
  };
  const withCreate = structuredClone(tx);
  withCreate.transaction.message.instructions = [create(order.usdcAccount, receiving), tx.transaction.message.instructions[0], transfer];
  assert.equal(matchesUsdcInvoice(withCreate, 'sig', order, { finalized: true }), true);
  const otherAta = structuredClone(withCreate);
  otherAta.transaction.message.instructions[0] = create(payer, receiving);
  assert.equal(matchesUsdcInvoice(otherAta, 'sig', order, { finalized: true }), false);
  const otherOwner = structuredClone(withCreate);
  otherOwner.transaction.message.instructions[0] = create(order.usdcAccount, payer);
  assert.equal(matchesUsdcInvoice(otherOwner, 'sig', order, { finalized: true }), false);
  const wrongMintCreate = structuredClone(withCreate);
  wrongMintCreate.transaction.message.instructions[0] = create(order.usdcAccount, receiving, payer);
  assert.equal(matchesUsdcInvoice(wrongMintCreate, 'sig', order, { finalized: true }), false);
  const secondTransfer = structuredClone(withCreate);
  secondTransfer.transaction.message.instructions.push(transfer);
  assert.equal(matchesUsdcInvoice(secondTransfer, 'sig', order, { finalized: true }), false);
  const parsedCreate = structuredClone(withCreate);
  parsedCreate.transaction.message.instructions[0] = {
    programId: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
    parsed: { type: 'createIdempotent', info: { account: order.usdcAccount, owner: receiving, mint: USDC_MINT } },
  };
  assert.equal(matchesUsdcInvoice(parsedCreate, 'sig', order, { finalized: true }), true);
  const budgetProgram = 'ComputeBudget111111111111111111111111111111';
  const budgeted = structuredClone(withCreate);
  budgeted.transaction.message.instructions.push(
    { programId: budgetProgram, parsed: { type: 'setComputeUnitLimit', info: { units: 200_000 } } },
    { programId: budgetProgram, parsed: { type: 'setComputeUnitPrice', info: { microLamports: 1 } } },
  );
  assert.equal(matchesUsdcInvoice(budgeted, 'sig', order, { finalized: true }), true);
  const budgetProgramId = 'ComputeBudget111111111111111111111111111111';
  const rawBudget = disc => ({ programId: budgetProgramId, data: encode58(Uint8Array.from([disc, 0x40, 0x0d, 0x03, 0x00])) });
  assert.equal(computeBudgetKind(rawBudget(2)), 'limit');
  assert.equal(computeBudgetKind(rawBudget(3)), 'price');
  assert.equal(computeBudgetKind(rawBudget(1)), 'other');
  assert.equal(computeBudgetKind(rawBudget(4)), 'other');
  const rawFees = structuredClone(withCreate);
  rawFees.transaction.message.instructions = [rawBudget(2), rawBudget(3), ...rawFees.transaction.message.instructions];
  assert.equal(matchesUsdcInvoice(rawFees, 'sig', order, { finalized: true }), true);
  for (const disc of [1, 4]) {
    const rejected = structuredClone(withCreate);
    rejected.transaction.message.instructions = [rawBudget(disc), ...rejected.transaction.message.instructions];
    assert.equal(matchesUsdcInvoice(rejected, 'sig', order, { finalized: true }), false);
  }
  const heap = structuredClone(budgeted);
  heap.transaction.message.instructions.push({ programId: budgetProgram, parsed: { type: 'requestHeapFrame', info: { bytes: 32768 } } });
  assert.equal(matchesUsdcInvoice(heap, 'sig', order, { finalized: true }), false);
  const extra = structuredClone(budgeted);
  extra.transaction.message.instructions.push({ programId: '11111111111111111111111111111111', parsed: { type: 'transfer' } });
  assert.equal(matchesUsdcInvoice(extra, 'sig', order, { finalized: true }), false);
  const unparsed = structuredClone(tx);
  unparsed.transaction.message.instructions[1] = { programId: TOKEN_PROGRAM_ID.toBase58() };
  assert.equal(matchesUsdcInvoice(unparsed, 'sig', order, { finalized: true }), false);
  const token2022 = structuredClone(tx);
  token2022.transaction.message.instructions[1] = { programId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' };
  assert.equal(matchesUsdcInvoice(token2022, 'sig', order, { finalized: true }), false);
  const built = buildPricingTransaction({ ...order, wallet: DEMO_RECEIVING_WALLET }, encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 3)));
  assert.equal(built.instructions[0].programId.toBase58(), ASSOCIATED_TOKEN_PROGRAM_ID.toBase58());
  assert.equal(built.instructions[0].data[0], 1);
  assert.equal(built.instructions.length, 3);
});

test('the grant is once per order, and X Money stays hidden without a flag and a key', async () => {
  assert.equal(xMoneyLive({}), false);
  assert.equal(xMoneyLive({ POT_XMONEY_ENABLED: 'true' }), false);
  assert.equal(xMoneyLive({ POT_XMONEY_ENABLED: 'true', POT_XMONEY_API_KEY: 'short' }), false);
  assert.equal(xMoneyLive({ POT_XMONEY_ENABLED: 'yes', POT_XMONEY_API_KEY: 'live-key-value-0001' }), false);
  assert.equal(xMoneyLive({ POT_XMONEY_ENABLED: 'true', POT_XMONEY_API_KEY: 'live-key-value-0001' }), true);
  assert.deepEqual(pricingRails({}).rails, []);
  assert.deepEqual(pricingRails({ POT_RECEIVING_WALLET: receiving }).rails, ['SOL', 'USDC']);
  const db = sqliteAdapter('file:pricing-grant-' + crypto.randomUUID() + '?mode=memory&cache=private');
  db.database.exec(`CREATE TABLE system_state(key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT);
    CREATE TABLE leases(name TEXT PRIMARY KEY, owner TEXT, expires INTEGER)`);
  const store = new EvidenceStore(db);
  const order = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer });
  await store.putState('pricing-order:' + order.id, order);
  const owner = crypto.randomUUID();
  assert.equal(await store.acquire('chain-scan:' + accountId, owner, 60), true);
  const first = await grantPricingOrder(store, order, 'sig', owner, Date.UTC(2026, 11, 6));
  const second = await grantPricingOrder(store, order, 'sig', owner, Date.UTC(2026, 11, 6, 1));
  const replay = buildPricingOrder({ accountId, plan: 'credits-60', rail: 'USDC', priceUsd: 1, receiving, payer, now: Date.UTC(2026, 11, 6, 2) });
  await store.putState('pricing-order:' + replay.id, replay);
  const reused = await grantPricingOrder(store, replay, 'sig', owner, Date.UTC(2026, 11, 6, 2));
  const sum = db.database.prepare("SELECT SUM(CAST(value_json AS INTEGER)) n FROM system_state WHERE key LIKE 'scan-credit:%'").get().n;
  assert.equal(sum, 20);
  assert.equal(first.plan, 'credits-20');
  assert.equal(second.usd, 5);
  assert.equal(reused, null);
  const payUrl = pricingPayUrl(order);
  assert.match(payUrl, new RegExp('^solana:' + receiving + '\\?'));
  assert.match(payUrl, /label=Proof%20of%20Touch/);
  assert.match(payUrl, /message=One-time%20payment\.%20All%20sales%20are%20final\./);
  assert.equal(payUrl.includes('+'), false);
  assert.match(payUrl, /memo=POT-ORDER/);
  db.database.close();
});

async function walletSession(id, address, kind, sessionOrigin = origin) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const now = new Date().toISOString();
  await getStore().putState('session:' + await sha256(token), {
    kind, address, accountId: id, origin: sessionOrigin, verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  await getStore().putState('account:wallet:' + address, { id });
  await getStore().putState('account:profile:' + id, {
    id, displayName: '', primaryWallet: address, wallets: [address], createdAt: now, updatedAt: now,
  });
  return token;
}

function post(token, body, originHeader = origin) {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (token) headers.cookie = 'pot_session=' + token;
  if (originHeader) headers.origin = originHeader;
  return route.POST(new Request(origin + '/api/pricing', { method: 'POST', headers, body: JSON.stringify(body) }));
}

test('the client amount is ignored, the order is bound to the account, and a bad Origin is rejected', async () => {
  const missing = await post('', { plan: 'pro-30', amount: 1 }, '');
  assert.equal(missing.status, 403);
  const stranger = await post('', { plan: 'pro-30', usd: 1, lamports: 1 });
  assert.equal(stranger.status, 401);
  assert.equal((await stranger.json()).signIn, true);
  const token = await walletSession(accountId, payer);
  const saved = await post(token, { action: 'order', plan: 'pro-30', rail: 'USDC', amount: 1, usd: 1, lamports: 1 });
  assert.equal(saved.status, 200);
  const order = await saved.json();
  assert.equal(order.usd, 9);
  assert.equal(order.usdcAmount, '9000000');
  assert.match(order.memo, /^POT-ORDER:/);
  assert.match(order.payUrl, /^solana:/);
  assert.equal(typeof order.reference, 'string');
  assert.equal(order.quote, undefined);
  const row = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('pricing-order:' + order.id).value_json);
  assert.equal(row.accountId, accountId);
  assert.equal(row.usd, 9);
  const otherPayer = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 2));
  const other = await walletSession(otherId, otherPayer);
  const denied = await post(other, { action: 'confirm', id: order.id, signature: 'sig' });
  assert.equal(denied.status, 404);
});

test('a health check past the free daily checks spends one credit, a failed check refunds it, and a Pro pass spends none', async () => {
  await getStore().putState('scan-credit:' + accountId + ':pack', 1);
  const spent = await takeHealthCredit(getStore(), accountId);
  assert.match(spent, /^scan-credit:/);
  assert.equal(await takeHealthCredit(getStore(), accountId), '');
  assert.equal(await refundHealthCredit(getStore(), accountId, spent), true);
  const again = await takeHealthCredit(getStore(), accountId);
  assert.match(again, /^scan-credit:/);
  await getStore().putState('scan-month:' + otherId + ':pass', Date.now() + 86_400_000);
  assert.equal(await passActive(getStore(), otherId), true);
  const before = db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE ?").get('scan-credit:' + otherId + ':%').n;
  const covered = await coverHealthCheck(getStore(), otherId);
  assert.equal(covered.ok, true);
  assert.equal(covered.spent, '');
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE ?").get('scan-credit:' + otherId + ':%').n, before);
});

function postFrom(ip, token, body, requestOrigin = origin) {
  const headers = { 'content-type': 'application/json', accept: 'application/json', origin: requestOrigin, 'cf-connecting-ip': ip };
  if (token) headers.cookie = 'pot_session=' + token;
  return route.POST(new Request(requestOrigin + '/api/pricing', { method: 'POST', headers, body: JSON.stringify(body) }));
}

test('pricing rate limit answers 429, a held quote cannot be requoted, and one signature grants one order', async () => {
  const ip = '203.0.113.44';
  const clock = 1_700_000_000_000;
  const realNow = Date.now;
  Date.now = () => clock;
  try {
    for (let i = 0; i < 20; i += 1) assert.equal((await postFrom(ip, '', { plan: 'pro-30' })).status, 401);
    assert.equal((await postFrom(ip, '', { plan: 'pro-30' })).status, 429);
  } finally {
    Date.now = realNow;
  }
  const token = await walletSession(accountId, payer);
  const held = buildPricingOrder({ accountId, plan: 'pro-30', rail: 'SOL', priceUsd: 100, receiving, payer, now: Date.now() });
  await getStore().putState('pricing-order:' + held.id, held);
  assert.equal((await post(token, { action: 'requote', id: held.id })).status, 409);
  const signature = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 50) + 1));
  const first = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer });
  const second = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer });
  second.reference = first.reference;
  second.usdcAccount = first.usdcAccount;
  second.usdcAmount = first.usdcAmount;
  second.expires = first.expires;
  await getStore().putState('pricing-order:' + first.id, first);
  await getStore().putState('pricing-order:' + second.id, second);
  globalThis.pricingRpc = { tx: {
    blockTime: Math.floor(first.expires / 1000),
    meta: { err: null, preBalances: [10, 1, 0], postBalances: [9, 1, 0], preTokenBalances: [], postTokenBalances: [
      { accountIndex: 1, mint: USDC_MINT, uiTokenAmount: { amount: first.usdcAmount, decimals: 6 } },
    ] },
    transaction: { signatures: [signature], message: { accountKeys: [
      { pubkey: payer, signer: true }, { pubkey: first.usdcAccount }, { pubkey: first.reference },
    ], instructions: [
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + first.reference },
      { programId: TOKEN_PROGRAM_ID.toBase58(), parsed: { type: 'transferChecked', info: { destination: first.usdcAccount, tokenAmount: { amount: first.usdcAmount, decimals: 6 } } } },
    ] } },
  } };
  const paid = await post(token, { action: 'confirm', id: first.id, signature });
  assert.equal((await paid.json()).status, 'finalized');
  const replay = await post(token, { action: 'confirm', id: second.id, signature });
  assert.equal((await replay.json()).status, 'failed');
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + accountId + ':' + first.id).n, 1);
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + accountId + ':' + second.id).n, 0);
});

test('requote takes the account lease, refuses a paid order, and confirm finds the previous reference', async () => {
  const ip = '203.0.113.77';
  const token = await walletSession(accountId, payer);
  const now = Date.now();
  const expired = buildPricingOrder({ accountId, plan: 'pro-30', rail: 'SOL', priceUsd: 100, receiving, payer, now: now - QUOTE_MS - 5_000 });
  await getStore().putState('pricing-order:' + expired.id, expired);
  const leaseOwner = crypto.randomUUID();
  assert.equal(await getStore().acquire('chain-scan:' + accountId, leaseOwner, 60), true);
  const busy = await postFrom(ip, token, { action: 'requote', id: expired.id });
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).status, 'confirming');
  await getStore().release('chain-scan:' + accountId, leaseOwner);
  const paid = buildPricingOrder({ accountId, plan: 'pro-30', rail: 'SOL', priceUsd: 100, receiving, payer, now: now - QUOTE_MS - 5_000 });
  paid.status = 'finalized';
  await getStore().putState('pricing-order:' + paid.id, paid);
  await getStore().putState('pricing-receipt:' + accountId + ':' + paid.id, { signature: 'already-paid', plan: paid.plan });
  const granted = await postFrom(ip, token, { action: 'requote', id: paid.id });
  assert.equal(granted.status, 409);
  assert.equal((await granted.json()).status, 'finalized');
  assert.equal(JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('pricing-order:' + paid.id).value_json).reference, paid.reference);
  const previous = buildPricingOrder({ accountId, plan: 'pro-30', rail: 'SOL', priceUsd: 100, receiving, payer, now: now - QUOTE_MS - 5_000 });
  const current = requotePricingOrder(previous, 200, now);
  await getStore().putState('pricing-order:' + current.id, current);
  const signature = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 40) + 2));
  const oldTx = {
    blockTime: Math.floor(previous.expires / 1000),
    meta: { err: null, preBalances: [200_000_000, 1, 0], postBalances: [200_000_000 - previous.lamports, 1 + previous.lamports, 0] },
    transaction: { signatures: [signature], message: { accountKeys: [
      { pubkey: payer, signer: true, writable: true }, { pubkey: receiving, writable: true }, { pubkey: previous.reference },
    ], instructions: [
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + previous.reference },
      { programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: payer, destination: receiving, lamports: previous.lamports } } },
    ] } },
  };
  globalThis.pricingRpc = { tx: oldTx, calls: [], byAddress: { [previous.reference]: [{ signature, err: null }] } };
  const found = await postFrom(ip, token, { action: 'confirm', id: current.id });
  const result = await found.json();
  assert.equal(result.status, 'finalized');
  assert.equal(result.receipt.amount, previous.lamports);
  const lookedUp = globalThis.pricingRpc.calls.filter(call => call[0] === 'getSignaturesForAddress').map(call => call[1]);
  assert.deepEqual(lookedUp, [current.reference, previous.reference]);
  const recovered = await postFrom(ip, token, { action: 'confirm', id: current.id });
  assert.deepEqual((await recovered.json()).receipt, result.receipt);
});

test('an expired quote is refused by the blockhash endpoint and by the pay button', async () => {
  const ip = '203.0.113.78';
  const token = await walletSession(accountId, payer);
  const expired = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer, now: Date.now() - QUOTE_MS - 1_000 });
  await getStore().putState('pricing-order:' + expired.id, expired);
  globalThis.pricingRpc = { blockhash: encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 9)), calls: [] };
  const refused = await postFrom(ip, token, { action: 'blockhash', id: expired.id });
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).step, /quote expired/);
  assert.equal(globalThis.pricingRpc.calls.some(call => call[0] === 'getLatestBlockhash'), false);
  const open = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer });
  await getStore().putState('pricing-order:' + open.id, open);
  const ready = await postFrom(ip, token, { action: 'blockhash', id: open.id });
  assert.equal(ready.status, 200);
  assert.equal(typeof (await ready.json()).blockhash, 'string');
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const ts = (await import('typescript')).default;
  const require = createRequire(import.meta.url);
  const compiled = ts.transpileModule(readFileSync(new URL('../components/pricing-pay.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace("'@/lib/proof/pricing-payment.mjs'", JSON.stringify(new URL('../lib/proof/pricing-payment.mjs', import.meta.url).href))
    .replace("'@/lib/proof/pricing.mjs'", JSON.stringify(new URL('../lib/proof/pricing.mjs', import.meta.url).href))
    .replace("'@/lib/proof/scan-wallet-payment.mjs'", JSON.stringify(new URL('../lib/proof/scan-wallet-payment.mjs', import.meta.url).href));
  const { PricingPay } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  const view = { id: expired.id, asset: 'USDC', wallet: payer, receiving, reference: expired.reference, memo: 'POT-ORDER:' + expired.reference, payUrl: 'solana:' + receiving, expires: expired.expires };
  const closed = renderToStaticMarkup(createElement(PricingPay, { order: view }));
  assert.match(closed, /The quote expired/);
  assert.match(closed, /disabled/);
  assert.match(closed, /The payment link is closed/);
  assert.equal(closed.includes('href="solana:'), false);
  assert.equal(pricingPayLink(expired), '');
  const liveOrder = { ...view, expires: Date.now() + 60_000, payUrl: pricingPayLink({ ...expired, expires: Date.now() + 60_000 }) };
  const live = renderToStaticMarkup(createElement(PricingPay, { order: liveOrder }));
  assert.match(live, /Review payment/);
  assert.ok(live.includes('href="/pricing?order=' + liveOrder.id + '"'));
  assert.ok(!live.includes('href="solana:'));
  assert.equal(live.includes('disabled'), false);
  assert.equal(live.includes('The payment link is closed'), false);
});

test('a Phantom priority-fee USDC payment grants', async () => {
  const ip = '203.0.113.91';
  const token = await walletSession(accountId, payer);
  const order = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer });
  await getStore().putState('pricing-order:' + order.id, order);
  const signature = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 47) + 5));
  const budget = 'ComputeBudget111111111111111111111111111111';
  globalThis.pricingRpc = { tx: {
    blockTime: Math.floor(order.expires / 1000),
    meta: { err: null, preBalances: [10, 1, 0], postBalances: [9, 1, 0], preTokenBalances: [], postTokenBalances: [
      { accountIndex: 1, mint: USDC_MINT, uiTokenAmount: { amount: order.usdcAmount, decimals: 6 } },
    ] },
    transaction: { signatures: [signature], message: { accountKeys: [
      { pubkey: payer, signer: true }, { pubkey: order.usdcAccount }, { pubkey: order.reference },
    ], instructions: [
      { programId: budget, data: encode58(Uint8Array.from([2, 0x40, 0x0d, 0x03, 0x00])) },
      { programId: budget, data: encode58(Uint8Array.from([3, 1, 0, 0, 0, 0, 0, 0, 0])) },
      { programId: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), data: Uint8Array.from([1]), keys: [
        { pubkey: payer }, { pubkey: order.usdcAccount }, { pubkey: receiving }, { pubkey: USDC_MINT },
      ] },
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + order.reference },
      { programId: TOKEN_PROGRAM_ID.toBase58(), parsed: { type: 'transferChecked', info: { destination: order.usdcAccount, tokenAmount: { amount: order.usdcAmount, decimals: 6 } } } },
    ] } },
  } };
  const paid = await postFrom(ip, token, { action: 'confirm', id: order.id, signature });
  assert.equal((await paid.json()).status, 'finalized');
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + accountId + ':' + order.id).n, 1);
});

test('confirm skips a signature that does not match, then accepts the previous quote', async () => {
  const ip = '203.0.113.92';
  const token = await walletSession(accountId, payer);
  const now = Date.now();
  const opened = buildPricingOrder({ accountId, plan: 'pro-30', rail: 'SOL', priceUsd: 100, receiving, payer, now: now - QUOTE_MS - 5_000 });
  const current = requotePricingOrder(opened, 200, now);
  await getStore().putState('pricing-order:' + current.id, current);
  const noise = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 31) + 8));
  const paid = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 31) + 9));
  const solTx = (reference, lamports, signature, blockTime) => ({
    blockTime,
    meta: { err: null, preBalances: [400_000_000, 1, 0], postBalances: [400_000_000 - lamports, 1 + lamports, 0] },
    transaction: { signatures: [signature], message: { accountKeys: [
      { pubkey: payer, signer: true, writable: true }, { pubkey: receiving, writable: true }, { pubkey: reference },
    ], instructions: [
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + reference },
      { programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: payer, destination: receiving, lamports } } },
    ] } },
  });
  const stray = solTx(current.reference, 1, noise, Math.floor(current.expires / 1000));
  const match = solTx(current.reference, current.lamports, paid, Math.floor(current.expires / 1000));
  globalThis.pricingRpc = {
    calls: [],
    byAddress: { [current.reference]: [{ signature: noise, err: null }, { signature: paid, err: null }] },
    txs: { [noise]: stray, [paid]: match },
  };
  const first = await postFrom(ip, token, { action: 'confirm', id: current.id });
  assert.equal((await first.json()).status, 'finalized');
  assert.equal(JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('pricing-receipt:' + accountId + ':' + current.id).value_json).signature, paid);
  const looked = globalThis.pricingRpc.calls.filter(call => call[0] === 'getTransaction').map(call => call[1]);
  assert.deepEqual(looked, [noise, paid]);
  const older = buildPricingOrder({ accountId, plan: 'pro-365', rail: 'SOL', priceUsd: 100, receiving, payer, now: now - QUOTE_MS - 5_000 });
  const requoted = requotePricingOrder(older, 200, now);
  await getStore().putState('pricing-order:' + requoted.id, requoted);
  const miss = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 29) + 11));
  const late = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 29) + 12));
  globalThis.pricingRpc = {
    calls: [],
    byAddress: {
      [requoted.reference]: [{ signature: miss, err: null }],
      [older.reference]: [{ signature: late, err: null }],
    },
    txs: {
      [miss]: solTx(requoted.reference, 1, miss, Math.floor(requoted.expires / 1000)),
      [late]: solTx(older.reference, older.lamports, late, Math.floor(older.expires / 1000)),
    },
  };
  const second = await postFrom(ip, token, { action: 'confirm', id: requoted.id });
  assert.equal((await second.json()).status, 'finalized');
  assert.equal(JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('pricing-receipt:' + accountId + ':' + requoted.id).value_json).signature, late);
  const addresses = globalThis.pricingRpc.calls.filter(call => call[0] === 'getSignaturesForAddress').map(call => call[1]);
  assert.deepEqual(addresses, [requoted.reference, older.reference]);
});

const xAccount = '33333333-3333-4333-8333-333333333333';
const gasPayer = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 9));
const payingAuthority = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 11));

async function xSession(id, sessionOrigin = origin) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await getStore().putState('session:' + await sha256(token), {
    kind: 'x', xUserId: '515151', xHandle: 'sol_scout', accountId: id, origin: sessionOrigin,
    verifiedAt: Date.now(), expires: Date.now() + 86_400_000,
  });
  return token;
}

function scannerView(token, requestOrigin = origin) {
  return scanner.GET(new Request(requestOrigin + '/api/scanner?tab=movers', {
    headers: { cookie: 'pot_session=' + token },
  }));
}

function walletlessTx(order, { feePayer, authority, reference = order.reference, destination = order.usdcAccount, amount = order.usdcAmount, mint = USDC_MINT, memo = 'POT-ORDER:' + order.reference, extra = [], signer = true }) {
  const keys = [
    { pubkey: feePayer, signer, writable: true },
    { pubkey: destination, signer: false, writable: true },
    { pubkey: reference, signer: false },
  ];
  if (authority && authority !== feePayer) keys.push({ pubkey: authority, signer: true, writable: true });
  return {
    meta: {
      err: null,
      preBalances: keys.map(() => 10),
      postBalances: keys.map(() => 9),
      preTokenBalances: [{ accountIndex: 1, mint, uiTokenAmount: { amount: '0', decimals: 6 } }],
      postTokenBalances: [{ accountIndex: 1, mint, uiTokenAmount: { amount, decimals: 6 } }],
    },
    transaction: { signatures: ['sig'], message: { accountKeys: keys, instructions: [
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: memo },
      { programId: TOKEN_PROGRAM_ID.toBase58(), parsed: { type: 'transferChecked', info: { authority, destination, mint, tokenAmount: { amount, decimals: 6 } } } },
      ...extra,
    ] } },
  };
}

test('an X session with no wallet can open a USDC order, and SOL still asks for a wallet', async () => {
  const token = await xSession(xAccount);
  const ip = '203.0.113.120';
  const sol = await postFrom(ip, token, { action: 'order', plan: 'credits-20', rail: 'SOL' });
  assert.equal(sol.status, 400);
  assert.equal((await sol.json()).error, 'Connect a wallet to pay.');
  const paid = await postFrom(ip, token, { action: 'order', plan: 'credits-20', rail: 'USDC' });
  assert.equal(paid.status, 200);
  const view = await paid.json();
  assert.match(view.payUrl, /^solana:/);
  assert.match(view.memo, /^POT-ORDER:/);
  const row = JSON.parse(db.database.prepare('SELECT value_json FROM system_state WHERE key=?').get('pricing-order:' + view.id).value_json);
  assert.equal(row.wallet, null);
  assert.equal(row.accountId, xAccount);
  assert.equal(row.asset, 'USDC');
});

test('a walletless USDC invoice accepts any signer and rejects a wrong reference, memo, amount, mint, destination, or extra instruction', () => {
  const order = buildPricingOrder({ accountId: xAccount, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer: '' });
  assert.equal(order.wallet, null);
  const tx = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority });
  assert.equal(matchesUsdcInvoice(tx, 'sig', order, { finalized: true }), true);
  assert.equal(invoicePayer(tx, order), payingAuthority);
  assert.notEqual(payingAuthority, gasPayer);
  const linked = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer });
  const otherSigner = walletlessTx(linked, { feePayer: gasPayer, authority: payingAuthority });
  assert.equal(matchesUsdcInvoice(otherSigner, 'sig', linked, { finalized: true }), false);
  const wrongReference = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority, reference: encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 15)) });
  assert.equal(matchesUsdcInvoice(wrongReference, 'sig', order, { finalized: true }), false);
  const shortReference = { ...order, reference: encode58(Uint8Array.from({ length: 31 }, (_, index) => index + 1)) };
  const shortTx = walletlessTx(shortReference, { feePayer: gasPayer, authority: payingAuthority });
  assert.equal(matchesUsdcInvoice(shortTx, 'sig', shortReference, { finalized: true }), false);
  const wrongMemo = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority, memo: 'POT-ORDER:nope' });
  assert.equal(matchesUsdcInvoice(wrongMemo, 'sig', order, { finalized: true }), false);
  const secondMemo = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority, extra: [
    { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + order.reference },
  ] });
  assert.equal(matchesUsdcInvoice(secondMemo, 'sig', order, { finalized: true }), false);
  const wrongAmount = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority, amount: '1' });
  assert.equal(matchesUsdcInvoice(wrongAmount, 'sig', order, { finalized: true }), false);
  const wrongMint = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority, mint: payer });
  assert.equal(matchesUsdcInvoice(wrongMint, 'sig', order, { finalized: true }), false);
  const wrongDestination = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority, destination: encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 17)) });
  assert.equal(matchesUsdcInvoice(wrongDestination, 'sig', order, { finalized: true }), false);
  const extra = walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority, extra: [
    { programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { lamports: 1 } } },
  ] });
  assert.equal(matchesUsdcInvoice(extra, 'sig', order, { finalized: true }), false);
  const unsigned = walletlessTx(order, { feePayer: gasPayer, authority: gasPayer, signer: false });
  assert.equal(matchesUsdcInvoice(unsigned, 'sig', order, { finalized: true }), false);
});

test('a repeated walletless signature grants the X account once and stores the token authority', async () => {
  const ip = '203.0.113.121';
  const token = await xSession(xAccount);
  const first = buildPricingOrder({ accountId: xAccount, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer: '' });
  const second = buildPricingOrder({ accountId: xAccount, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer: '' });
  second.reference = first.reference;
  second.usdcAccount = first.usdcAccount;
  second.usdcAmount = first.usdcAmount;
  second.expires = first.expires;
  await getStore().putState('pricing-order:' + first.id, first);
  await getStore().putState('pricing-order:' + second.id, second);
  const signature = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 44) + 3));
  const tx = walletlessTx(first, { feePayer: gasPayer, authority: payingAuthority });
  tx.blockTime = Math.floor(first.expires / 1000);
  tx.transaction.signatures = [signature];
  globalThis.pricingRpc = { tx };
  const paid = await postFrom(ip, token, { action: 'confirm', id: first.id, signature });
  const body = await paid.json();
  assert.equal(body.status, 'finalized');
  assert.equal(body.receipt.payer, payingAuthority);
  assert.equal(JSON.stringify(body).includes(xAccount), false);
  const replay = await postFrom(ip, token, { action: 'confirm', id: second.id, signature });
  assert.equal((await replay.json()).status, 'failed');
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + xAccount + ':' + first.id).n, 1);
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + xAccount + ':' + second.id).n, 0);
});

test('the pay link is marked awaiting before navigation, and SOL is hidden without a price', async () => {
  const now = Date.UTC(2026, 11, 6, 18);
  const logged = [];
  const write = console.error;
  console.error = (...args) => { logged.push(args); };
  try {
    const price = await readSolPriceUsd(async (url, init) => {
      if (init?.redirect !== 'manual') throw new TypeError('Invalid redirect value: error is not implemented at the edge');
      assert.equal(String(url).includes('demo-key-value'), false);
      return Response.json({ solana: { usd: 61.17, last_updated_at: Math.floor(now / 1000) } });
    }, { POT_COINGECKO_DEMO_KEY: 'demo-key-value' }, now);
    assert.equal(price, 61.17);
    const millis = await readSolPriceUsd(async () => Response.json({ solana: { usd: 61.17, last_updated_at: now } }), {}, now);
    assert.equal(millis, null);
    const redirected = await readSolPriceUsd(async () => new Response(null, {
      status: 302,
      headers: { location: 'https://example.invalid/price?x-cg-demo-api-key=demo-key-value' },
    }), { POT_COINGECKO_DEMO_KEY: 'demo-key-value' }, now);
    assert.equal(redirected, null);
  } finally { console.error = write; }
  assert.deepEqual(logged, [['pricing:sol-price', 302]]);
  assert.equal(JSON.stringify(logged).includes('demo-key-value'), false);
  assert.equal(JSON.stringify(logged).includes('http'), false);
  const { readFileSync } = await import('node:fs');
  const desk = readFileSync(new URL('../components/pricing-desk.tsx', import.meta.url), 'utf8');
  assert.match(desk, /reviewSolanaPay\(current.id/);
  assert.match(desk, /rememberAttempt\('pending', true\);\s*awaitPayment\(false\);\s*window\.location\.href = url/);
  assert.match(desk, /Checking payment status\./);
  assert.match(desk, /Payment submitted\. Waiting for Solana to finalize\./);
  assert.match(desk, /else if \(state === 'awaiting' \|\| state === 'error'\) void confirm\(\)/);
  assert.match(desk, /setInterval\(pollPayment, 4000\)/);
  assert.match(desk, /document\.addEventListener\('visibilitychange', onVisible\)/);
  assert.match(desk, /window\.addEventListener\('pageshow', pollPayment\)/);
  assert.match(desk, /if \(document\.visibilityState === 'visible'\) pollPayment\(\)/);
  const hidden = pricingDocument({ bot: false, rails: ['SOL', 'USDC'], receiving, solPrice: null, receipts: [] });
  assert.equal(hidden.includes('data-rail="sol"'), false);
  assert.equal(hidden.includes('Pay from another device'), false);
  assert.match(hidden, /Pay with USDC on Solana/);
  const shown = pricingDocument({ bot: false, rails: ['SOL', 'USDC'], receiving, solPrice: 61.17, receipts: [] });
  assert.match(shown, /data-rail="sol"/);
  assert.match(shown, /id="await-title"/);
  const boot = JSON.parse(hidden.match(/<script type="application\/json" id="pricing-boot">([\s\S]*?)<\/script>/)[1]);
  assert.equal(boot.solPrice, null);
});

test('a USDC payment grants for 24 hours after the quote, and SOL does not', async () => {
  const hour = 60 * 60;
  const day = 24 * hour;
  const opened = Date.now() - QUOTE_MS - 60_000;
  const order = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer, now: opened });
  assert.ok(order.expires < Date.now());
  assert.equal(quoteCoversPayment(order, Math.floor(order.expires / 1000) + hour), true);
  assert.equal(quoteCoversPayment(order, Math.floor(order.expires / 1000) + day + 60), false);
  const solQuote = buildPricingOrder({ accountId, plan: 'pro-30', rail: 'SOL', priceUsd: 100, receiving, payer, now: opened });
  assert.equal(quoteCoversPayment(solQuote, Math.floor(solQuote.expires / 1000) + 1), false);
  const token = await walletSession(accountId, payer);
  await getStore().putState('pricing-order:' + order.id, order);
  const signature = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 41) + 6));
  const tx = walletlessTx(order, { feePayer: payer, authority: payer });
  tx.blockTime = Math.floor(order.expires / 1000) + hour;
  tx.transaction.signatures = [signature];
  globalThis.pricingRpc = { tx, calls: [] };
  const paid = await postFrom('203.0.113.130', token, { action: 'confirm', id: order.id, signature });
  const finalized = await paid.json();
  assert.equal(finalized.status, 'finalized');
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + accountId + ':' + order.id).n, 1);
  const again = await postFrom('203.0.113.130', token, { action: 'confirm', id: order.id, signature });
  assert.deepEqual(await again.json(), finalized);
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + accountId + ':' + order.id).n, 1);
  const late = buildPricingOrder({ accountId, plan: 'credits-20', rail: 'USDC', priceUsd: 1, receiving, payer, now: opened });
  await getStore().putState('pricing-order:' + late.id, late);
  const lateSig = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 41) + 7));
  const lateTx = walletlessTx(late, { feePayer: payer, authority: payer });
  lateTx.blockTime = Math.floor(late.expires / 1000) + day + 120;
  lateTx.transaction.signatures = [lateSig];
  globalThis.pricingRpc = { tx: lateTx };
  const missed = await postFrom('203.0.113.131', token, { action: 'confirm', id: late.id, signature: lateSig });
  assert.equal((await missed.json()).status, 'failed');
  assert.equal(db.database.prepare('SELECT COUNT(*) n FROM system_state WHERE key=?').get('scan-credit:' + accountId + ':' + late.id).n, 0);
  await getStore().putState('pricing-order:' + solQuote.id, solQuote);
  const solSig = encode58(Uint8Array.from({ length: 64 }, (_, index) => (index % 41) + 8));
  globalThis.pricingRpc = { tx: {
    blockTime: Math.floor(solQuote.expires / 1000) + 5,
    meta: { err: null, preBalances: [200_000_000, 1, 0], postBalances: [200_000_000 - solQuote.lamports, 1 + solQuote.lamports, 0] },
    transaction: { signatures: [solSig], message: { accountKeys: [
      { pubkey: payer, signer: true, writable: true }, { pubkey: receiving, writable: true }, { pubkey: solQuote.reference },
    ], instructions: [
      { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:' + solQuote.reference },
      { programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: payer, destination: receiving, lamports: solQuote.lamports } } },
    ] } },
  } };
  const solPaid = await postFrom('203.0.113.132', token, { action: 'confirm', id: solQuote.id, signature: solSig });
  assert.equal((await solPaid.json()).status, 'failed');
});

for (const { rail, site, ip } of [
  { rail: 'SOL', site: origin, ip: '203.0.113.133' },
  { rail: 'USDC', site: origin, ip: '203.0.113.134' },
  { rail: 'SOL', site: STAGING_ORIGIN, ip: '203.0.113.135' },
  { rail: 'USDC', site: STAGING_ORIGIN, ip: '203.0.113.136' },
]) {
  const stage = site === STAGING_ORIGIN;
  test(rail + ' Pro checkout resumes after sign-in and opens the Scanner once on ' + (stage ? 'staging' : 'public alpha'), async t => {
    if (stage) {
      delete env.POT_DEMO;
      env.POT_STAGING_GATE = '1';
      t.after(() => {
        env.POT_DEMO = '1';
        delete env.POT_STAGING_GATE;
      });
    }
    const sol = rail === 'SOL';
    const checkout = (token, request) => postFrom(ip, token, request, site);
    const store = getStore();
    const id = crypto.randomUUID();
    const wallet = encode58(new Uint8Array(32).fill(41));
    await store.putState('account:x:515151', { id });
    await store.putState('account:profile:' + id, { id, wallets: [], primaryWallet: '', xUserId: '515151', xHandle: 'sol_scout' });
    const signIn = () => sol ? walletSession(id, wallet, 'wallet', site) : xSession(id, site);
    const original = await signIn();
    assert.equal((await scannerView(original, site)).status, 403);
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      solana: { usd: 100, last_updated_at: Math.floor(Date.now() / 1000) },
    }));

    const quote = await checkout(original, { action: 'order', plan: 'pro-30', rail });
    assert.equal(quote.status, 200);
    const offered = await quote.json();
    const order = await store.getState('pricing-order:' + offered.id);
    assert.equal(order.wallet, sol ? wallet : null);
    assert.equal(order.asset, rail);
    const signature = encode58(new Uint8Array(64).fill((sol ? 42 : 43) + (stage ? 4 : 0)));
    const blockhash = encode58(new Uint8Array(32).fill(44));
    globalThis.pricingRpc = { blockhash };
    if (sol) {
      const ready = await checkout(original, { action: 'blockhash', id: order.id });
      assert.deepEqual(await ready.json(), { blockhash });
      const tx = buildPricingTransaction(order, blockhash);
      assert.equal(tx.feePayer.toBase58(), wallet);
      assert.equal(tx.instructions.length, 2);
    } else {
      const invoice = new URL(offered.payUrl);
      assert.equal(invoice.searchParams.get('reference'), order.reference);
      assert.equal(invoice.searchParams.get('spl-token'), USDC_MINT);
      assert.equal(invoice.searchParams.get('amount'), '9');
    }
    const confirm = { action: 'confirm', id: order.id, ...(sol ? { signature } : {}) };
    assert.equal((await (await checkout(original, confirm)).json()).status, 'confirming');
    assert.equal((await scannerView(original, site)).status, 403);
    await store.run('DELETE FROM system_state WHERE key=?', 'session:' + await sha256(original));
    assert.equal((await checkout(original, confirm)).status, 401);
    const resumed = await signIn();
    if (stage) assert.equal((await postFrom(ip, resumed, confirm)).status, 403);

    const blockTime = Math.floor((order.expires - QUOTE_MS + 5000) / 1000);
    const tx = sol ? {
      blockTime,
      meta: {
        err: null,
        preBalances: [200_000_000, 1, 0],
        postBalances: [200_000_000 - order.lamports, 1 + order.lamports, 0],
      },
      transaction: { signatures: [signature], message: { accountKeys: [
        { pubkey: wallet, signer: true, writable: true }, { pubkey: receiving, writable: true }, { pubkey: order.reference },
      ], instructions: [
        { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: offered.memo },
        { programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: wallet, destination: receiving, lamports: order.lamports } } },
      ] } },
    } : walletlessTx(order, { feePayer: gasPayer, authority: payingAuthority });
    tx.blockTime = blockTime;
    tx.transaction.signatures = [signature];
    globalThis.pricingRpc = { tx, byAddress: { [order.reference]: [{ signature, err: null }] } };
    const checks = await Promise.all([checkout(resumed, confirm), checkout(resumed, confirm)]);
    const replies = await Promise.all(checks.map(response => response.json()));
    assert.ok(replies.every(reply => ['confirming', 'finalized'].includes(reply.status)));
    const settled = replies.find(reply => reply.status === 'finalized');
    assert.equal(settled.receipt.signature, signature);
    assert.equal(settled.receipt.asset, rail);
    assert.equal(settled.receipt.payer, sol ? wallet : payingAuthority);
    assert.equal((await scannerView(resumed, site)).status, 200);
    assert.equal(await store.getState('pricing-order:' + order.id), null);
    const passKey = 'scan-month:' + id + ':' + order.id;
    const expires = await store.getState(passKey);
    assert.equal(expires, Date.parse(settled.receipt.at) + 30 * 86_400_000);
    assert.equal((await store.first('SELECT COUNT(*) n FROM system_state WHERE key LIKE ?', 'scan-month:' + id + ':%')).n, 1);

    globalThis.pricingRpc = { calls: [] };
    assert.deepEqual(await (await checkout(resumed, { action: 'confirm', id: order.id })).json(), settled);
    for (const action of ['blockhash', 'requote']) {
      const rejected = await checkout(resumed, { action, id: order.id });
      assert.equal(rejected.status, 409);
      assert.deepEqual(await rejected.json(), settled);
    }
    const other = await walletSession(crypto.randomUUID(), encode58(new Uint8Array(32).fill(45)), 'wallet', site);
    const denied = await checkout(other, { action: 'confirm', id: order.id });
    assert.equal(denied.status, 404);
    assert.equal((await scannerView(other, site)).status, 403);
    assert.deepEqual(globalThis.pricingRpc.calls, []);
    assert.equal(await store.getState(passKey), expires);
  });
}
