import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { createApproveInstruction, createRevokeInstruction, createTransferInstruction } from '@solana/spl-token';
import { encode58 } from '../lib/proof/core.mjs';
import { QUOTE_MINTS, toneCounts } from '../lib/proof/readout.mjs';
import { configuredRateSalt, enforceRequestRate, enforceWalletHealthDailyRate, ipDailyLimits, walletHealthDailyLimit } from '../lib/proof/request-security.mjs';
import { takePromoSlot } from '../lib/proof/promo-scans.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { connectedRevoke } from '../lib/proof/wallet.mjs';
import { healthCheckWallet, validWalletHealthQuery, walletHealthReadPath, walletPageAddress, walletPageHref } from '../lib/proof/wallet-health-query.mjs';
import { loadWalletHealth, PRICE_BUDGET_MS, PRICE_CACHE_MS, PRICE_CALL_CAP, RATE_BACKOFF_MS, RATE_RETRY_LIMIT, WALLET_MINT_CAP, priceCapOrder, readPrices, walletBalanceSkip } from '../lib/proof/wallet-health-read.mjs';
import { countLabel, countPhrase, joinClauses } from '../lib/proof/count-label.mjs';
import { attentionHeadline, emptySection, failedSources, formatAccountSol, mergeWalletPage, partialRead, presentWalletBriefing, rentAsOf, rentHint, rentLine, walletHeroSummary, walletHeroTone, walletShareSources } from '../lib/proof/wallet-sections.mjs';
import { withProOrPublic } from '../lib/proof/wallet-health.mjs';
import {
  QUANTUM_RUG_MINT, QUANTUM_RUG_SOURCE, assembleBriefing, authorityFindings, buildRevokeTransaction,
  cardFresh, classifiedDeadMints, delegateApprovals, includeUnchecked, matchImpersonation, pageBriefing, pricesFromDex,
  purgeExpiredWalletRows, rankHoldings, reclaimableRent, renderWalletShareCard, walletCardRecord, walletShareLines,
} from '../lib/proof/wallet-health.mjs';

const key = byte => encode58(new Uint8Array(32).fill(byte));
const wallet = key(4);
const pool = key(3);
const fakePool = key(19);
const delegateAccount = key(5);
const delegate = key(6);
const fake = key(7);
const healthy = key(8);
const ownerAccount = key(9);
const closeAccount = key(10);
const closeAuthority = key(11);
const otherOwner = key(12);
const fakeQuote = key(13);
const spl = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const wsol = QUOTE_MINTS[0];

function account(address, mint, programId, extra = {}) {
  return { address, mint, owner: wallet, programId, amount: '1000000', decimals: 6, delegate: '', delegatedAmount: '0', closeAuthority: '', ...extra };
}

function mintState(metadata = null) {
  return { ok: true, slot: 10, supply: '1000', mintAuthority: null, freezeAuthority: null, extensions: [], extensionAccounts: {}, metadata };
}

test('delegate approvals, a fake name, and the Rug Pull Radar PumpSwap rug rank by value at risk', () => {
  const source = readFileSync(new URL('../lib/proof/wallet-health.mjs', import.meta.url), 'utf8');
  assert.match(source, new RegExp(QUANTUM_RUG_SOURCE.replace(/[/.]/g, '\\$&')));
  assert.equal(source.includes('scans are free'), false);
  const accounts = [
    account(delegateAccount, healthy, spl, { delegate, delegatedAmount: '250' }),
    account(key(14), fake, spl),
    account(key(15), QUANTUM_RUG_MINT, spl, { amount: '10000000000', decimals: 6 }),
    account(ownerAccount, healthy, spl, { owner: otherOwner, amount: '2000000' }),
    account(closeAccount, key(16), token2022, { closeAuthority }),
  ];
  assert.equal(delegateApprovals(accounts).length, 1);
  assert.equal(delegateApprovals([account(delegateAccount, healthy, spl, { delegate, delegatedAmount: '0' })]).length, 0);
  const hits = matchImpersonation({ mint: fake, name: 'USD Coin', symbol: 'USDC' }, [{ id: 'usd-coin', name: 'USD Coin', symbol: 'USDC', mint: usdc }]);
  assert.equal(hits[0].matched, 'symbol');
  assert.equal(hits[0].mint, usdc);
  assert.equal(matchImpersonation({ mint: usdc, name: 'USD Coin', symbol: 'USDC' }, [{ name: 'USD Coin', symbol: 'USDC', mint: usdc }]).length, 0);
  const owners = authorityFindings(wallet, accounts);
  assert.equal(owners.some(row => row.kind === 'owner'), false);
  assert.equal(owners.some(row => row.kind === 'close' && row.href.includes(closeAuthority)), true);
  assert.equal(authorityFindings(wallet, [account(closeAccount, key(16), token2022, { closeAuthority: wallet })]).length, 0);
  const briefing = assembleBriefing({
    wallet,
    accounts,
    mints: {
      [healthy]: mintState(),
      [fake]: mintState({ name: 'USD Coin', symbol: 'USDC' }),
      [QUANTUM_RUG_MINT]: mintState({ name: '后量子猫', symbol: '后量子猫' }),
      [key(16)]: mintState(),
    },
    prices: {
      [fake]: { usd: 1, liquidityUsd: 80000, pool: fakePool },
      [QUANTUM_RUG_MINT]: { usd: 0.00004, liquidityUsd: 12, pool },
      [healthy]: { usd: 2, liquidityUsd: 90000, pool: fakePool },
    },
    listings: [{ id: 'usd-coin', name: 'USD Coin', symbol: 'USDC', mint: usdc }],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'ok',
  });
  assert.equal(briefing.risky[0].mint, fake);
  assert.equal(briefing.risky[0].impersonation.listedMint, usdc);
  assert.match(briefing.risky[0].impersonation.href, /solscan.io\/token\//);
  const rug = briefing.risky.find(row => row.mint === QUANTUM_RUG_MINT);
  assert.equal(rug.level, 'Avoid');
  assert.match(rug.reasons.map(row => row.text).join(' '), /Pool liquidity is \$12/);
  assert.equal(rug.reasons.some(row => /LP lock/.test(row.text)), false);
  assert.ok(rug.usd > 0);
  assert.equal(briefing.risky[0].usd > rug.usd, true);
  assert.equal(briefing.delegates[0].account, delegateAccount);
  assert.equal(briefing.delegates[0].optional, true);
  assert.equal(briefing.counts.red >= 2, true);
  assert.equal(briefing.counts.green >= 1, true);
  assert.equal(briefing.checks.filter(row => row.title === 'Delegate approval').length, briefing.delegates.length);
  assert.equal(briefing.checks.filter(row => row.title === 'Close authority').length, 1);
  const unpricedChecked = briefing.risky.filter(row => row.tone === 'grey' && row.note === 'mint controls clear; liquidity not checked').length;
  assert.equal(briefing.counts.green + briefing.counts.amber + briefing.counts.red + briefing.counts.grey + unpricedChecked, briefing.total);
  assert.equal(toneCounts([{ alert: true, title: 'Avoid' }]).red, 1);
  const paged = pageBriefing(briefing, 0);
  assert.equal(paged.risky.length <= 5, true);
  assert.equal(JSON.stringify(paged).includes(wallet), false);
  assert.equal(paged.flagged, briefing.risky.filter(row => !row.impersonation && (row.tone === 'red' || row.tone === 'amber')).length);
  assert.equal(paged.flagged < briefing.counts.red + briefing.counts.amber, true);
});

test('a legacy SPL close authority is flagged the same way as Token-2022', () => {
  const flagged = authorityFindings(wallet, [account(delegateAccount, healthy, spl, { closeAuthority })]);
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].kind, 'close');
  assert.equal(flagged[0].account, delegateAccount);
  assert.equal(flagged[0].closeAuthority, closeAuthority);
  assert.match(flagged[0].href, new RegExp(closeAuthority));
  assert.match(flagged[0].text, /close authority/i);
  assert.equal(authorityFindings(wallet, [account(delegateAccount, healthy, spl, { closeAuthority: wallet })]).length, 0);
  const briefing = assembleBriefing({
    wallet,
    accounts: [account(delegateAccount, healthy, spl, { closeAuthority })],
    mints: { [healthy]: mintState() },
    prices: {},
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'ok',
  });
  assert.equal(briefing.authorities.length, 1);
  assert.equal(briefing.checks.some(row => row.title === 'Close authority'), true);
});

test('mint, freeze, and LP evidence never links the system program', () => {
  const system = '11111111111111111111111111111111';
  const briefing = assembleBriefing({
    wallet,
    accounts: [account(delegateAccount, healthy, spl, { closeAuthority: system })],
    mints: { [healthy]: { ...mintState(), mintAuthority: system, freezeAuthority: system } },
    prices: { [healthy]: { usd: 1, liquidityUsd: 80000, pool: system, lp: { status: 'held', account: system } } },
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'ok',
  });
  const row = briefing.risky.find(item => item.mint === healthy);
  assert.equal(row.reasons.find(item => item.text === 'Mint authority is set to the System Program, so no more supply can be minted.').href, 'https://solscan.io/token/' + healthy);
  assert.equal(row.reasons.find(item => item.text === 'Freeze authority is set to the System Program, so no accounts can be frozen.').href, 'https://solscan.io/token/' + healthy);
  assert.equal(row.reasons.find(item => item.text === 'Mint authority and freeze authority are both revoked.').href, 'https://solscan.io/token/' + healthy);
  assert.equal(row.reasons.some(item => /still active/.test(item.text)), false);
  assert.equal(row.reasons.find(item => item.text.startsWith('LP tokens are held')).href, 'https://solscan.io/token/' + healthy);
  assert.equal(briefing.authorities[0].text, 'Close authority is set to the System Program, so the account cannot be closed.');
  assert.equal(briefing.authorities[0].href, 'https://solscan.io/token/' + healthy);
  const found = [];
  const walk = value => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'href' && typeof item === 'string') found.push(item);
      else walk(item);
    }
  };
  walk(briefing);
  assert.equal(found.some(href => href.includes('/' + system)), false);

  const real = assembleBriefing({
    wallet,
    accounts: [account(delegateAccount, healthy, spl)],
    mints: { [healthy]: { ...mintState(), mintAuthority: closeAuthority, freezeAuthority: null } },
    prices: {},
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'ok',
  });
  const active = real.risky.find(item => item.mint === healthy);
  assert.equal(active.reasons.find(item => item.text.startsWith('Mint authority is still active')).href, 'https://solscan.io/account/' + closeAuthority);
});

test('holdings rank by USD at risk and an allowlisted quote beats a fake quote', () => {
  const ranked = rankHoldings([
    { mint: 'a', tone: 'green', usd: 9000 },
    { mint: 'b', tone: 'red', usd: 10 },
    { mint: 'c', tone: 'amber', usd: 40 },
  ]);
  assert.deepEqual(ranked.map(row => row.mint), ['c', 'b', 'a']);
  const prices = pricesFromDex([
    { baseToken: { address: fake }, quoteToken: { address: fakeQuote }, liquidity: { usd: 900000 }, volume: { h24: 1 }, priceUsd: '9', pairAddress: fakePool },
    { baseToken: { address: fake }, quoteToken: { address: wsol }, liquidity: { usd: 1200 }, volume: { h24: 400 }, priceUsd: '0.2', pairAddress: pool },
  ], [fake]);
  assert.equal(prices[fake].pool, pool);
  assert.equal(prices[fake].usd, 0.2);
});

test('the revoke transaction is an optional Revoke and the owner is the only signer', () => {
  const built = buildRevokeTransaction({ owner: wallet, tokenAccount: delegateAccount, programId: spl, recentBlockhash: encode58(new Uint8Array(32).fill(2)) });
  assert.equal(built.optional, true);
  assert.match(built.label, /Optional/);
  const tx = Transaction.from(Buffer.from(built.transaction, 'base64'));
  assert.equal(tx.instructions.length, 1);
  assert.equal(tx.instructions[0].data[0], 5);
  assert.equal(tx.instructions[0].programId.toBase58(), spl);
  assert.deepEqual(tx.instructions[0].keys.filter(row => row.isSigner).map(row => row.pubkey.toBase58()), [wallet]);
  assert.equal(tx.signatures.length, 1);
  assert.equal(tx.feePayer.toBase58(), wallet);
  const token2022Tx = buildRevokeTransaction({ owner: wallet, tokenAccount: closeAccount, programId: token2022, recentBlockhash: encode58(new Uint8Array(32).fill(2)) });
  assert.equal(Transaction.from(Buffer.from(token2022Tx.transaction, 'base64')).instructions[0].programId.toBase58(), token2022);
});

test('the share card hides the wallet until the reader opts in', () => {
  const hidden = walletShareLines({ green: 2, amber: 1, red: 3, delegates: 1, address: wallet });
  assert.equal(hidden.join(' ').includes(wallet.slice(0, 4).toUpperCase()), false);
  assert.equal(hidden.join(' ').includes(wallet), false);
  const shown = walletShareLines({ green: 2, amber: 1, red: 3, delegates: 1, includeAddress: true, address: wallet });
  assert.match(shown.join(' '), new RegExp(wallet.slice(0, 4).toUpperCase()));
  assert.equal(shown.join(' ').includes(wallet), false);
  const png = renderWalletShareCard({ green: 1, amber: 0, red: 1, address: wallet });
  assert.ok(png.byteLength > 32);
  assert.equal(validWalletHealthQuery(new URLSearchParams('card=1&red=9999&share=1&address=' + wallet)), false);
  assert.equal(validWalletHealthQuery(new URLSearchParams('id=' + 'ab'.repeat(16))), true);
  assert.equal(validWalletHealthQuery(new URLSearchParams('id=' + 'ab'.repeat(16) + '&share=1')), true);
  assert.equal(validWalletHealthQuery(new URLSearchParams('id=' + 'ab'.repeat(16) + '&address=' + wallet)), false);
  assert.match(walletShareLines({ green: 1, amber: 0, red: 0, grey: 4 }).join(' '), /4 NOT CHECKED/);
});

test('a used CoinGecko cap falls back to the public host, and the wallet cap is its own daily counter', async () => {
  const seen = [];
  const fallback = await withProOrPublic(
    async () => { throw Object.assign(new Error('cap'), { status: 429 }); },
    async () => { seen.push('pro'); return { id: 'pro' }; },
    async () => { seen.push('public'); return { id: 'public' }; },
  );
  assert.deepEqual(seen, ['public']);
  assert.equal(fallback.source, 'public');
  assert.equal(fallback.result.id, 'public');
  const down = await withProOrPublic(async () => {}, async () => null, async () => { throw new Error('down'); });
  assert.equal(down.source, 'unavailable');
  const db = sqliteAdapter();
  try {
    const store = new EvidenceStore(db);
    const now = Date.UTC(2026, 11, 3, 12, 0, 0);
    await enforceWalletHealthDailyRate(store, now);
    await store.run('UPDATE system_state SET value_json=? WHERE key=?',
      JSON.stringify({ window: Math.floor(now / 86_400_000), used: walletHealthDailyLimit }), 'wallet-health-daily:v1');
    await assert.rejects(enforceWalletHealthDailyRate(store, now), error => error.status === 429);
  } finally { db.database.close(); }
});

test('a mint with no pool stays grey until liquidity is checked', () => {
  const bare = key(21);
  const briefing = assembleBriefing({
    wallet,
    accounts: [account(key(22), bare, spl)],
    mints: { [bare]: mintState() },
    prices: {},
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'hidden',
  });
  const row = briefing.risky.find(item => item.mint === bare);
  assert.equal(row.tone, 'grey');
  assert.equal(row.note, 'mint controls clear; liquidity not checked');
  assert.equal(briefing.counts.green, 0);
  assert.equal(briefing.counts.grey, 0);
  assert.equal(briefing.holdings.some(item => item.mint === bare && item.pricesUnread === 'prices not read'), true);
  assert.equal(briefing.clear, 0);
});

test('eighty-one mint-checked unpriced tokens are not 64 Not checked, and a partial owner scan is not source unavailable', () => {
  const accounts = Array.from({ length: 81 }, (_, index) => account(key(30 + (index % 200)), key(10 + index), spl));
  const mints = Object.fromEntries(accounts.map(row => [row.mint, mintState()]));
  const briefing = assembleBriefing({
    wallet, accounts, mints, prices: {}, listings: [], inbound: {},
    priceStatus: 'ok', listingStatus: 'hidden',
  });
  assert.equal(briefing.counts.grey, 0);
  assert.equal(briefing.holdings.filter(row => row.pricesUnread === 'prices not read').length, 81);
  const partial = { ...briefing, authorityStatus: 'partial', accountsChecked: 4, coverage: [{ status: 'ok' }], mintStatus: 'ok', airdropStatus: 'ok', priceStatus: 'ok' };
  assert.equal(emptySection(partial, 'authorities').text, 'Checked newest 4 accounts');
  assert.equal(failedSources(partial).includes('owner changes'), false);
  assert.equal(partialRead(partial), null);
  const missed = { ...partial, authorityStatus: 'unavailable' };
  assert.equal(emptySection(missed, 'authorities').text, 'Owner changes were not read');
  assert.equal(JSON.stringify(emptySection(missed, 'authorities')).includes('source unavailable'), false);
  const view = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  const section = view.slice(view.indexOf('Owner and authority changes'), view.indexOf('Fake and impersonation tokens'));
  assert.doesNotMatch(section, /source unavailable/);
});

test('an unsigned address cannot spend another wallet free checks, and revoke is capped per IP before the site cap', async () => {
  assert.equal(healthCheckWallet(null), '');
  assert.equal(healthCheckWallet({ address: wallet }), wallet);
  let state = null;
  for (let i = 0; i < 3; i++) state = takePromoSlot(state, { day: '2026-12-03', ip: 'attacker', wallet: healthCheckWallet(null), perDay: 3, payments: true }).state;
  assert.equal(takePromoSlot(state, { day: '2026-12-03', ip: 'victim', wallet, perDay: 3, payments: true }).allow, true);
  assert.equal(Object.keys(state.wallets).includes(wallet), false);
  const route = readFileSync(new URL('../app/api/wallet-health/route.ts', import.meta.url), 'utf8');
  const promo = route.indexOf('healthCheckWallet(signed)');
  const site = route.indexOf('await enforceWalletHealthDailyRate');
  const revokeAt = route.indexOf('async function revoke');
  const revokeBody = route.slice(revokeAt);
  assert.ok(promo > 0 && promo < site);
  assert.match(revokeBody, /wallet-health-revoke-day/);
  assert.equal(revokeBody.includes('enforceWalletHealthDailyRate'), false);
  assert.equal(route.includes("signed?.address || address"), false);
  assert.match(route, /commitment: 'confirmed'/);
  const db = sqliteAdapter();
  try {
    const store = new EvidenceStore(db);
    const now = Date.UTC(2026, 11, 3, 8, 0, 0);
    const request = new Request('https://proofoftouch.com/api/wallet-health', { headers: { 'cf-connecting-ip': '203.0.113.9' } });
    for (let i = 0; i < ipDailyLimits['wallet-health-revoke-day']; i++) {
      await enforceRequestRate(store, request, 'wallet-health-revoke-day', ipDailyLimits['wallet-health-revoke-day'], now, 86_400_000, { POT_RATE_SALT: 'rate-salt-value-16' });
    }
    await assert.rejects(
      enforceRequestRate(store, request, 'wallet-health-revoke-day', ipDailyLimits['wallet-health-revoke-day'], now, 86_400_000, { POT_RATE_SALT: 'rate-salt-value-16' }),
      error => error.status === 429,
    );
  } finally { db.database.close(); }
  assert.throws(
    () => buildRevokeTransaction({ owner: wallet, tokenAccount: delegateAccount, programId: key(9), recentBlockhash: encode58(new Uint8Array(32).fill(2)) }),
    /token program/,
  );
});

test('a listed CoinGecko mint is not flagged as a lookalike', () => {
  assert.equal(matchImpersonation({ mint: usdc, name: 'USD Coin', symbol: 'USDC' }, [
    { id: 'usd-coin', name: 'USD Coin', symbol: 'USDC', mint: usdc },
    { id: 'fake-usd', name: 'USD Coin', symbol: 'USDC', mint: fake },
  ]).length, 0);
});

test('share cards keep the address only on an opted-in id and expire on their own clock', async () => {
  const briefing = { counts: { green: 1, amber: 0, red: 2, grey: 4 }, delegates: [] };
  const plain = walletCardRecord({ briefing, now: 1_000 });
  const opted = walletCardRecord({ briefing, now: 1_000, share: true, address: wallet });
  assert.equal(JSON.stringify(plain).includes(wallet), false);
  assert.equal(JSON.stringify(opted).includes(wallet), false);
  assert.equal(JSON.stringify(plain).includes(delegateAccount), false);
  assert.equal(plain.briefing, undefined);
  assert.deepEqual(Object.keys(plain).sort(), ['counts', 'delegateCount', 'expires']);
  assert.equal(plain.delegateCount, 0);
  assert.equal(opted.short, wallet.slice(0, 4) + '...' + wallet.slice(-4));
  assert.equal(cardFresh(plain, 1_000 + 6 * 86_400_000), true);
  assert.equal(cardFresh(plain, plain.expires), false);
  assert.equal(cardFresh({ briefing, at: 1_000 }, 2_000), false);
  const hidden = walletShareLines({ ...briefing.counts, address: wallet });
  const shown = walletShareLines({ ...briefing.counts, includeAddress: true, address: opted.short });
  assert.equal(hidden.join(' ').includes(wallet.slice(0, 4).toUpperCase()), false);
  assert.match(shown.join(' '), new RegExp(wallet.slice(0, 4).toUpperCase()));
  const db = sqliteAdapter();
  try {
    const store = new EvidenceStore(db);
    await store.putState('wallet-card:v1:aa', { ...plain, expires: 50 });
    await store.putState('wallet-card:v1:keep', { ...plain, expires: 5_000 });
    await store.putState('wallet-health:v1:bb', { expires: 50, briefing });
    await store.putState('wallet-health:v1:legacy', { at: 1, address: wallet });
    await store.putState('promo-health:v1', { expires: 1 });
    await purgeExpiredWalletRows(store, 50);
    assert.equal(await store.getState('wallet-card:v1:aa'), null);
    assert.equal(await store.getState('wallet-health:v1:bb'), null);
    assert.equal(await store.getState('wallet-health:v1:legacy'), null);
    assert.equal((await store.getState('wallet-card:v1:keep')).counts.green, 1);
    assert.equal((await store.getState('promo-health:v1')).expires, 1);
  } finally { db.database.close(); }
  const route = readFileSync(new URL('../app/api/wallet-health/route.ts', import.meta.url), 'utf8');
  const cardFn = route.slice(route.indexOf('async function card'));
  assert.equal(cardFn.includes('searchParams'), false);
  assert.equal(cardFn.includes('saved.address'), false);
  assert.equal(route.includes('pot-rate-v1'), false);
  assert.throws(() => configuredRateSalt({}), /source unavailable/);
  assert.equal(configuredRateSalt({ POT_RATE_SALT: 'rate-salt-value-16' }), 'rate-salt-value-16');
});

test('holdings past the checked page stay in the grey count', () => {
  const briefing = includeUnchecked({ counts: { green: 30, amber: 0, red: 0, grey: 0 }, delegates: [] }, 5000, 30);
  assert.equal(briefing.counts.grey, 4970);
  assert.equal(briefing.counts.green, 30);
  assert.match(walletShareLines(briefing.counts).join(' '), /4970 NOT CHECKED/);
  assert.match(walletShareLines(briefing.counts).join(' '), /30 CLEAR/);
});

test('a failed mint read stays visible and a known issuer is not called revoked', () => {
  const failed = key(45);
  const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const briefing = assembleBriefing({
    wallet,
    accounts: [account(key(46), failed, spl), account(key(47), usdc, spl)],
    mints: {
      [failed]: { ok: false, read: 'getMultipleAccounts' },
      [usdc]: { ...mintState(), mintAuthority: key(9), freezeAuthority: key(9) },
    },
    prices: { [usdc]: { usd: 1, liquidityUsd: 9_000_000, pool } },
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'hidden',
  });
  const missed = briefing.risky.find(row => row.mint === failed);
  assert.equal(missed.note, 'source unavailable');
  const issuer = briefing.expected.find(row => row.mint === usdc);
  assert.equal(issuer.level, 'Known issuer');
  assert.equal(issuer.expectedIssuer, true);
  assert.equal(issuer.note, 'Issuer can freeze or mint; expected for this stablecoin');
  assert.match(issuer.href, /solscan\.io\/token\//);
  assert.equal(briefing.risky.some(row => row.mint === usdc), false);
  assert.equal(briefing.counts.amber, 0);
  assert.equal(briefing.counts.green, 1);
  assert.equal(/both revoked/.test(JSON.stringify(issuer)), false);
  const shown = presentWalletBriefing({ ...briefing, counts: { ...briefing.counts, amber: 1, green: 0 }, risky: [...briefing.risky, { ...issuer, tone: 'amber' }], expected: [] });
  assert.equal(shown.risky.some(row => row.mint === usdc), false);
  assert.equal(shown.expected.some(row => row.mint === usdc), true);
  assert.equal(shown.counts.amber, 0);
  assert.equal(walletHeroTone(shown), 'idle');
});

test('wrapped SOL stays in the expected group without stablecoin copy', () => {
  const briefing = assembleBriefing({
    wallet,
    accounts: [account(key(48), wsol, spl)],
    mints: { [wsol]: { ...mintState({ name: 'Wrapped SOL', symbol: 'SOL' }), mintAuthority: key(9), freezeAuthority: key(9) } },
    prices: { [wsol]: { usd: 150, liquidityUsd: 9_000_000, pool } },
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'hidden',
  });
  const row = briefing.expected.find(item => item.mint === wsol);
  assert.equal(row.expectedIssuer, true);
  assert.equal(row.level, 'Known issuer');
  assert.equal(row.note, 'Wrapped SOL can freeze or mint; expected for this native wrapper');
  assert.equal(row.note.includes('stablecoin'), false);
  assert.equal(briefing.risky.some(item => item.mint === wsol), false);
});

test('a spoofed stablecoin symbol is not treated as an expected issuer', () => {
  const spoof = key(21);
  const pyusd = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
  const briefing = assembleBriefing({
    wallet,
    accounts: [account(key(22), spoof, spl), account(key(23), pyusd, spl)],
    mints: {
      [spoof]: { ...mintState({ name: 'USD Coin', symbol: 'USDC' }), freezeAuthority: key(9) },
      [pyusd]: { ...mintState({ name: 'PayPal USD', symbol: 'PYUSD' }), freezeAuthority: key(9) },
    },
    prices: {
      [spoof]: { usd: 1, liquidityUsd: 50000, pool },
      [pyusd]: { usd: 1, liquidityUsd: 50000, pool: fakePool },
    },
    listings: [{ id: 'usd-coin', name: 'USD Coin', symbol: 'USDC', mint: usdc }],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'ok',
  });
  const fakeCoin = briefing.risky.find(row => row.mint === spoof);
  assert.ok(fakeCoin);
  assert.equal(fakeCoin.level === 'Known issuer', false);
  assert.equal(fakeCoin.expectedIssuer, false);
  assert.equal(briefing.expected.some(row => row.mint === spoof), false);
  assert.equal(briefing.expected.some(row => row.symbol === 'USDC'), false);
  const paypal = briefing.expected.find(row => row.mint === pyusd);
  assert.equal(paypal.level, 'Known issuer');
  assert.equal(paypal.note, 'Issuer can freeze or mint; expected for this stablecoin');
  assert.equal(briefing.counts.amber, 0);
  assert.equal(walletHeroTone({
    counts: { green: 1, amber: 0, red: 0, grey: 0 },
    mintStatus: 'ok', listingStatus: 'ok', airdropStatus: 'ok', authorityStatus: 'ok',
    coverage: [{ status: 'ok' }], checked: 1, delegates: [], authorities: [], risky: [],
  }), 'safe');
});

test('count labels and the wallet summary pluralize and skip unread sources', () => {
  assert.equal(countLabel(1, 'check', 'checks'), '1 check');
  assert.equal(countLabel(2, 'check', 'checks'), '2 checks');
  assert.equal(countLabel(1, 'found', 'found'), '1 found');
  assert.equal(countPhrase(1, 'approval'), 'One approval');
  assert.equal(countPhrase(0, 'approval'), '');
  assert.equal(joinClauses(['One unlimited approval', 'one fake token', 'one risky token']), 'One unlimited approval, one fake token and one risky token');
  const ready = {
    mintStatus: 'ok', listingStatus: 'ok', coverage: [{ status: 'ok' }], checked: 12,
    delegates: [{ amount: '18446744073709551615' }, { amount: '18446744073709551615' }, { amount: '18446744073709551615' }],
    risky: [{ mint: 'fake', tone: 'red', impersonation: { text: 'Symbol matches' } }, { mint: 'rug', tone: 'red' }],
  };
  assert.equal(walletHeroSummary(ready), '3 unlimited approvals, one fake token and one risky token. 12 tokens and 3 approvals checked.');
  assert.equal(walletHeroSummary({ ...ready, delegates: [{ amount: '18446744073709551615' }], checked: 12 }), 'One unlimited approval, one fake token and one risky token. 12 tokens and 1 approval checked.');
  assert.equal(walletHeroSummary({ ...ready, mintStatus: 'unavailable', listingStatus: 'unavailable' }), '3 unlimited approvals. 3 approvals checked.');
  assert.equal(walletHeroSummary({ ...ready, coverage: [], delegates: [] }), '');
  assert.equal(walletHeroSummary({ ...ready, listingStatus: 'unavailable' }), '3 unlimited approvals and one risky token. 12 tokens and 3 approvals checked.');
  assert.equal(walletHeroSummary({ mintStatus: 'ok', listingStatus: 'hidden', coverage: [{ status: 'ok' }], checked: 4, delegates: [], risky: [] }), '4 tokens checked.');
  assert.equal(walletHeroSummary({ ...ready, delegates: [{ amount: '250' }] }), 'One approval, one fake token and one risky token. 12 tokens and 1 approval checked.');
});

test('the client signs only a single Revoke for the connected owner and that token account', () => {
  const blockhash = encode58(new Uint8Array(32).fill(2));
  const owner = new PublicKey(wallet);
  const accountKey = new PublicKey(delegateAccount);
  const other = new PublicKey(key(9));
  const make = (instructions, payer = owner) => {
    const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash });
    for (const instruction of instructions) tx.add(instruction);
    return Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
  };
  const revoke = (account = accountKey, program = spl) => createRevokeInstruction(account, owner, [], new PublicKey(program));
  assert.equal(connectedRevoke(make([revoke()]), wallet, delegateAccount), true);
  assert.equal(connectedRevoke(make([revoke(accountKey, token2022)]), wallet, delegateAccount), true);
  assert.equal(connectedRevoke(make([createTransferInstruction(accountKey, other, owner, 1)]), wallet, delegateAccount), false);
  assert.equal(connectedRevoke(make([createApproveInstruction(accountKey, other, owner, 1)]), wallet, delegateAccount), false);
  assert.equal(connectedRevoke(make([revoke(), createTransferInstruction(accountKey, other, owner, 1)]), wallet, delegateAccount), false);
  assert.equal(connectedRevoke(make([revoke(other)]), wallet, delegateAccount), false);
  assert.equal(connectedRevoke(make([revoke()], other), wallet, delegateAccount), false);
  assert.equal(connectedRevoke(make([new TransactionInstruction({ programId: new PublicKey(spl), keys: revoke().keys, data: Buffer.from([5, 9, 9]) })]), wallet, delegateAccount), false);
  assert.equal(connectedRevoke(make([new TransactionInstruction({ programId: new PublicKey(spl), keys: [...revoke().keys, { pubkey: other, isSigner: false, isWritable: true }], data: Buffer.from([5]) })]), wallet, delegateAccount), false);
  assert.equal(connectedRevoke(make([new TransactionInstruction({ programId: new PublicKey(spl), keys: [...revoke().keys].reverse(), data: Buffer.from([5]) })]), wallet, delegateAccount), false);
  const page = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(page, /connectedRevoke\(tx, address, row\.account\)/);
  const validation = page.indexOf('connectedRevoke(tx, address, row.account)');
  const review = page.indexOf('await reviewWalletTransaction(');
  const approval = page.indexOf('await approveWalletTransaction(');
  assert.ok(validation < review && review < approval);
  assert.match(page, /kind: 'revoke', wallet: address, account: row.account, delegate: row.delegate/);
  assert.doesNotMatch(page, /provider\.signAndSendTransaction/);
});

test('five thousand mints take at most ten price calls and the rest stay grey', async () => {
  const owner = wallet;
  const rows = Array.from({ length: 5000 }, (_, index) => {
    const mintBytes = new Uint8Array(32);
    mintBytes[0] = 1 + (index % 250);
    mintBytes[1] = 1 + Math.floor(index / 250);
    const accountBytes = new Uint8Array(32).fill(3);
    accountBytes[0] = mintBytes[0];
    accountBytes[1] = mintBytes[1];
    return {
      pubkey: encode58(accountBytes),
      account: { data: { parsed: { info: { mint: encode58(mintBytes), owner, tokenAmount: { amount: String(1_000_000 + index), decimals: 0 } } } } },
    };
  });
  const urls = [];
  let mintBatches = 0;
  let mintBatchSize = 0;
  const rpc = async (method, params) => {
    if (method === 'getTokenAccountsByOwner') return { value: params[1].programId === spl ? rows : [] };
    if (method === 'getMultipleAccounts') {
      mintBatches += 1;
      mintBatchSize += params[0].length;
      return {
        context: { slot: 1 },
        value: params[0].map(() => ({ data: { parsed: { type: 'mint', info: { supply: '1', mintAuthority: null, freezeAuthority: null, extensions: [] } } } })),
      };
    }
    return null;
  };
  const fetchImpl = async (url) => {
    const text = String(url);
    urls.push(text);
    const ids = text.includes('dexscreener') ? text.split('/').pop().split(',') : [];
    return {
      ok: true,
      json: async () => ids.map(mint => ({
        baseToken: { address: mint },
        quoteToken: { address: wsol },
        liquidity: { usd: 40000 },
        volume: { h24: 1_000_000 },
        priceUsd: '0.000001',
        pairAddress: pool,
      })),
    };
  };
  const briefing = await loadWalletHealth(owner, { rpc, fetchImpl });
  const priceCalls = urls.filter(url => url.includes('dexscreener') || url.includes('geckoterminal')).length;
  const sum = briefing.counts.green + briefing.counts.amber + briefing.counts.red + briefing.counts.grey;
  assert.equal(priceCalls <= PRICE_CALL_CAP, true);
  assert.equal(briefing.total, 5000);
  assert.equal(WALLET_MINT_CAP, 1000);
  assert.equal(mintBatches, 10);
  assert.equal(mintBatchSize, WALLET_MINT_CAP);
  assert.equal(briefing.checked, WALLET_MINT_CAP);
  assert.equal(briefing.counts.green > 30, true);
  assert.equal(briefing.counts.grey >= 5000 - WALLET_MINT_CAP, true);
  assert.equal(sum <= briefing.total, true);
  let clock = 0;
  let budgetCalls = 0;
  await readPrices(async () => {
    budgetCalls += 1;
    clock += PRICE_BUDGET_MS;
    return { ok: true, json: async () => [] };
  }, rows.slice(0, 300).map(row => row.account.data.parsed.info.mint), {
    now: () => clock,
    budgetMs: PRICE_BUDGET_MS,
    maxCalls: PRICE_CALL_CAP,
  });
  assert.equal(budgetCalls, 1);
});

test('wallet check copy does not call the check a free scan or fill in N/A', () => {
  const page = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /scans are free|N\/A/i);
  assert.match(page, /placeholder="Solana wallet address"/);
  assert.match(page, /riskBar/);
  assert.match(page, /Why\?/);
  assert.match(page, /pot-btn--danger/);
  assert.match(page, />Revoke</);
  assert.doesNotMatch(page, /Optional: revoke this approval/);
  assert.doesNotMatch(page, /data-tone="(?:idle|grey|red|amber|green)"/);
});

test('known dollar balances are priced before a larger raw balance', () => {
  const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const big = key(50);
  const bigger = key(51);
  assert.deepEqual(priceCapOrder([[big, 1_000_000], [usdc, 2], [bigger, 5_000_000]]), [usdc, bigger, big]);
  const gem = key(52);
  assert.deepEqual(priceCapOrder([[big, 1_000_000], [gem, 10]], { [gem]: 100 }), [gem, big]);
});

test('a DexScreener price call aborts at the remaining budget', async () => {
  const started = 1_000;
  let signal;
  const fetchImpl = async (url, init) => {
    if (String(url).includes('dexscreener')) signal = init.signal;
    await new Promise(resolve => setTimeout(resolve, 80));
    return { ok: false, status: 500 };
  };
  await readPrices(fetchImpl, [key(40)], { now: () => started, budgetMs: 40, maxCalls: 2 });
  assert.equal(signal.aborted, true);
});

test('DexScreener is tried once more after a 429 and uncovered mints stay out of the price set', async () => {
  const mints = Array.from({ length: 31 }, (_, index) => {
    const bytes = new Uint8Array(32).fill(8);
    bytes[0] = 1 + index;
    return encode58(bytes);
  });
  const urls = [];
  const fetchImpl = async url => {
    urls.push(String(url));
    return { ok: false, status: String(url).includes('dexscreener') ? 429 : 500 };
  };
  const result = await readPrices(fetchImpl, mints, { now: () => 0, budgetMs: 12_000, maxCalls: 10, sleep: async () => {} });
  assert.equal(urls.filter(url => url.includes('dexscreener')).length, 2);
  assert.equal(result.covered.length, 0);
  assert.equal(result.status, 'unavailable');
});

test('a CoinGecko listing hit flags a lookalike and a 429 is source unavailable', async () => {
  const owner = wallet;
  const fake = key(60);
  const accountKey = key(61);
  const listed = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const row = {
    pubkey: accountKey,
    account: { data: { parsed: { info: { mint: fake, owner, tokenAmount: { amount: '1000', decimals: 0 } } } } },
  };
  const rpc = async (method, params) => {
    if (method === 'getTokenAccountsByOwner') return { value: params[1].programId === spl ? [row] : [] };
    if (method === 'getMultipleAccounts') {
      return {
        context: { slot: 3 },
        value: params[0].map(() => ({
          data: { parsed: { type: 'mint', info: {
            supply: '1', mintAuthority: null, freezeAuthority: null,
            extensions: [{ extension: 'tokenMetadata', state: { name: 'USD Coin', symbol: 'USDC' } }],
          } } },
        })),
      };
    }
    return null;
  };
  const dex = () => ({ ok: true, status: 200, json: async () => [{
    baseToken: { address: fake }, quoteToken: { address: wsol }, liquidity: { usd: 80000 }, volume: { h24: 1000 }, priceUsd: '1', pairAddress: pool,
  }] });
  const hit = await loadWalletHealth(owner, { rpc, fetchImpl: async url => {
    const text = String(url);
    if (text.includes('dexscreener')) return dex();
    if (text.includes('/search')) return { ok: true, status: 200, json: async () => ({ coins: [{ id: 'usd-coin', symbol: 'USDC', name: 'USD Coin' }] }) };
    if (text.includes('/coins/')) return { ok: true, status: 200, json: async () => ({ id: 'usd-coin', name: 'USD Coin', symbol: 'usdc', platforms: { solana: listed } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  } });
  assert.equal(hit.listingStatus, 'ok');
  assert.equal(hit.risky.find(item => item.mint === fake).impersonation.listedMint, listed);
  const missed = await loadWalletHealth(owner, { rpc, fetchImpl: async url => (
    String(url).includes('dexscreener') ? dex() : { ok: false, status: 429, json: async () => ({}) }
  ) });
  assert.equal(missed.listingStatus, 'unavailable');
  assert.equal(missed.risky.some(item => item.impersonation), false);
});

test('a down wallet source never renders a Clean section', () => {
  const down = {
    priceStatus: 'unavailable', listingStatus: 'unavailable', mintStatus: 'unavailable', airdropStatus: 'unavailable',
    coverage: [{ programId: 'token', status: 'unavailable' }],
    checked: 0, total: 4, counts: { green: 0, amber: 0, red: 0, grey: 4 },
    risky: [], delegates: [], authorities: [],
  };
  const labels = ['risky', 'approvals', 'authorities', 'fakes', 'clean'].map(key => emptySection(down, key));
  assert.equal(labels.some(row => row.label === 'Clean'), false);
  assert.ok(labels.every(row => row.text === 'Not checked: source unavailable'));
  assert.equal(attentionHeadline(1), 'thing needs attention now');
  assert.equal(attentionHeadline(5), 'things need attention now');
  const ready = {
    priceStatus: 'ok', listingStatus: 'hidden', mintStatus: 'ok', airdropStatus: 'ok',
    coverage: [{ programId: 'token', status: 'ok' }], checked: 3,
  };
  assert.match(emptySection(ready, 'risky').text, /No risky tokens found in the 3 checked tokens/);
});

test('price, mint and one token program being down never render Clean', () => {
  const keys = ['risky', 'approvals', 'authorities', 'fakes', 'clean'];
  const noClean = briefing => keys.every(key => emptySection(briefing, key).label !== 'Clean');
  const base = {
    priceStatus: 'ok', mintStatus: 'ok', listingStatus: 'ok', airdropStatus: 'ok',
    coverage: [{ programId: 'Token', status: 'ok' }, { programId: 'Token-2022', status: 'ok' }],
    checked: 4,
  };
  assert.equal(noClean({ ...base, priceStatus: 'unavailable', checked: 0 }), true);
  assert.equal(noClean({ ...base, mintStatus: 'unavailable', checked: 0 }), true);
  assert.notEqual(emptySection({ ...base, priceStatus: 'unavailable', checked: 4 }, 'fakes').label, 'Clean');
  assert.notEqual(emptySection({ ...base, mintStatus: 'unavailable', checked: 4 }, 'risky').label, 'Clean');
  assert.equal(noClean({ ...base, coverage: [{ programId: 'Token', status: 'ok' }, { programId: 'Token-2022', status: 'unavailable' }] }), true);
  assert.equal(noClean({ ...base, coverage: [{ programId: 'Token', status: 'unavailable' }, { programId: 'Token-2022', status: 'ok' }] }), true);
});

test('an empty wallet with every source ok says there are no tokens to check', () => {
  const empty = {
    priceStatus: 'ok', mintStatus: 'ok', listingStatus: 'hidden', airdropStatus: 'ok',
    coverage: [{ programId: 'Token', status: 'ok' }, { programId: 'Token-2022', status: 'ok' }],
    checked: 0, total: 0,
  };
  for (const key of ['risky', 'approvals', 'authorities', 'fakes', 'clean']) {
    const section = emptySection(empty, key);
    assert.equal(section.text, 'No tokens to check');
    assert.equal(section.label, 'None');
    assert.notEqual(section.label, 'Clean');
  }
  const view = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(view, /StatusPill tone=\{section\.tone\} label=\{section\.label\}/);
  assert.equal(emptySection({ ...empty, priceStatus: 'unavailable' }, 'clean').text, 'Not checked: source unavailable');
});

test('a later wallet page keeps the coverage from the first page', () => {
  const merged = mergeWalletPage(
    { coverage: [{ programId: 'Token', status: 'ok' }], risky: [{ mint: 'a' }], delegates: [], authorities: [], checks: [] },
    { coverage: [], risky: [{ mint: 'b' }], flagged: 2 },
    5,
  );
  assert.deepEqual(merged.coverage, [{ programId: 'Token', status: 'ok' }]);
  assert.deepEqual(merged.risky.map(row => row.mint), ['a', 'b']);
  assert.equal(merged.flagged, 2);
});

function rpcToken(address, mint, lamports, amount, extra = {}) {
  const info = { mint, owner: wallet, state: extra.state || 'initialized', tokenAmount: { amount, decimals: 6 } };
  if (extra.closeAuthority) info.closeAuthority = extra.closeAuthority;
  if (extra.extensions) info.extensions = extra.extensions;
  const account = { data: { parsed: { info } } };
  if (lamports !== undefined) account.lamports = lamports;
  return { pubkey: address, account };
}

test('reclaimable rent sums the lamports from the token account read', () => {
  const rows = Array.from({ length: 30 }, (_, index) => rpcToken(key(70 + (index % 20)), key(21), 2_039_280, '0'));
  rows.forEach((row, index) => { row.pubkey = encode58(new Uint8Array(32).fill(index + 1)); });
  const rent = reclaimableRent(rows, wallet);
  assert.equal(rent.status, 'ok');
  assert.equal(rent.accounts, 30);
  assert.equal(rent.lamports, String(30 * 2_039_280));
  assert.equal(rentLine(rent), '0.06118 SOL reclaimable · 30 empty accounts');
  assert.equal(rent.entries.length, 30);
  assert.equal(rent.entries.reduce((sum, row) => sum + Number(row.lamports), 0), 30 * 2_039_280);
  assert.equal(rentHint(rent), 'Closing empty accounts returns the rent.');
  assert.equal(rentAsOf('2026-12-03T23:40:00.000Z'), 'as of 23:40 UTC');
  assert.equal(rentAsOf(''), '');
  assert.equal(formatAccountSol('2039280'), '0.00204');
  assert.equal(formatAccountSol('3144960'), '0.00314');
  assert.equal(formatAccountSol('0'), '');
  const legacy = 2_039_280;
  const token2022Rent = 3_144_960;
  const mixed = reclaimableRent([
    rpcToken(key(21), key(22), legacy, '0'),
    rpcToken(key(23), key(24), token2022Rent, '0'),
  ], wallet);
  assert.equal(mixed.lamports, String(legacy + token2022Rent));
  assert.notEqual(mixed.lamports, String(legacy * 2));
  assert.equal(rentLine(mixed), '0.00518 SOL reclaimable · 2 empty accounts');
  const rowSum = mixed.entries.reduce((sum, row) => sum + Number(formatAccountSol(row.lamports)), 0);
  const chip = Number(formatAccountSol(mixed.lamports));
  assert.equal(Number(rowSum.toFixed(5)), chip);
  const wideSum = rent.entries.reduce((sum, row) => sum + Number(formatAccountSol(row.lamports)), 0);
  const wideChip = Number(formatAccountSol(rent.lamports));
  assert.ok(Math.abs(wideSum - wideChip) <= rent.entries.length * 0.000005);
  const low = Number(formatAccountSol('14999'));
  const pair = Number(formatAccountSol('29998'));
  assert.ok(Math.abs(low + low - pair) <= 2 * 0.000005);
});

test('rent leaves out live balances, frozen accounts, and a foreign close authority', () => {
  const dust = key(25);
  const live = key(26);
  const dustBrief = assembleBriefing({
    wallet,
    accounts: [
      account(key(27), dust, spl, { amount: '50' }),
      account(key(28), live, spl, { amount: '1000' }),
      account(key(29), key(30), spl, { amount: '10', closeAuthority: null }),
    ],
    mints: {
      [dust]: mintState(),
      [live]: { ...mintState(), freezeAuthority: key(31) },
    },
    prices: {
      [dust]: { usd: 0.00001, liquidityUsd: 12, pool },
      [live]: { usd: 2, liquidityUsd: 80_000, pool: fakePool },
    },
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'hidden',
  });
  const dead = classifiedDeadMints(dustBrief.risky);
  assert.equal(dead.has(dust), true);
  assert.equal(dead.has(live), false);
  const other = key(32);
  const rent = reclaimableRent([
    rpcToken(key(33), key(34), 2_039_280, '0'),
    rpcToken(key(35), key(36), 2_039_280, '0', { closeAuthority: wallet }),
    rpcToken(key(38), live, 9_000_000, '1000'),
    rpcToken(key(39), key(40), 9_000_000, '0', { state: 'frozen' }),
    rpcToken(key(41), key(42), 9_000_000, '0', { closeAuthority: other }),
  ], wallet);
  assert.equal(rent.status, 'ok');
  assert.equal(rent.accounts, 2);
  assert.equal(rent.lamports, String(2_039_280 + 2_039_280));
  assert.equal(rentLine(rent), '0.00408 SOL reclaimable · 2 empty accounts');
  assert.equal(rentHint(rent), 'Closing empty accounts returns the rent.');
  const missing = reclaimableRent([rpcToken(key(45), key(46), undefined, '0')], wallet);
  assert.equal(missing.status, 'unavailable');
  assert.equal(missing.lamports, undefined);
  assert.equal(rentLine(missing), '');
});

test('a dust balance is never counted as reclaimable rent', () => {
  const dust = key(25);
  const dustBrief = assembleBriefing({
    wallet,
    accounts: [account(key(27), dust, spl, { amount: '50' })],
    mints: { [dust]: mintState() },
    prices: { [dust]: { usd: 0.00001, liquidityUsd: 12, pool } },
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'hidden',
  });
  assert.equal(classifiedDeadMints(dustBrief.risky).has(dust), true);
  const empty = rpcToken(key(33), key(34), 2_039_280, '0');
  const held = rpcToken(key(37), dust, 2_500_000, '50');
  const rent = reclaimableRent([empty, held], wallet);
  assert.equal(rent.accounts, 1);
  assert.equal(rent.lamports, '2039280');
  assert.equal(rent.entries.some(row => row.address === held.pubkey), false);
  assert.equal(rentLine(reclaimableRent([held], wallet)), '');
});

test('token-2022 withheld fees and confidential balances stay out of reclaimable rent', () => {
  const open = (address, lamports, extensions) => rpcToken(address, key(71), lamports, '0', { extensions });
  const kept = open(key(70), 2_039_280);
  const zeroFee = open(key(74), 2_039_280, [{ extension: 'transferFeeAmount', state: { withheldAmount: '0' } }]);
  const clearConfidential = open(key(84), 3_000_000, [{ extension: 'confidentialTransferAccount', state: { pendingBalance: '0', pendingBalanceLo: '0', pendingBalanceHi: '0', availableBalance: '0', decryptableAvailableBalance: '0' } }]);
  const withheld = open(key(72), 4_000_000, [{ extension: 'transferFeeAmount', state: { withheldAmount: '12' } }]);
  const pending = open(key(76), 4_000_000, [{ extension: 'confidentialTransferAccount', state: { pendingBalance: '4', availableBalance: '0' } }]);
  const available = open(key(78), 4_000_000, [{ extension: 'confidentialTransferAccount', state: { pendingBalance: '0', availableBalance: '9' } }]);
  const opaque = open(key(80), 4_000_000, [{ extension: 'confidentialTransferAccount', state: { pendingBalanceLo: 'Y2lwaGVydGV4dA==', availableBalance: 'Y2lwaGVydGV4dA==' } }]);
  const unread = open(key(82), 4_000_000, [{ extension: 'confidentialTransferAccount', state: { approved: true } }]);
  const rent = reclaimableRent([kept, zeroFee, clearConfidential, withheld, pending, available, opaque, unread], wallet);
  const counted = new Set(rent.entries.map(row => row.address));
  assert.equal(counted.has(withheld.pubkey), false);
  assert.equal(counted.has(pending.pubkey), false);
  assert.equal(counted.has(available.pubkey), false);
  assert.equal(counted.has(opaque.pubkey), false);
  assert.equal(counted.has(unread.pubkey), false);
  assert.equal(counted.has(kept.pubkey), true);
  assert.equal(counted.has(zeroFee.pubkey), true);
  assert.equal(counted.has(clearConfidential.pubkey), true);
  assert.equal(rent.lamports, String(2_039_280 + 2_039_280 + 3_000_000));
});

test('an unreadable withheld fee excludes the account', () => {
  const kept = rpcToken(key(90), key(91), 2_039_280, '0');
  const missing = rpcToken(key(92), key(93), 4_000_000, '0', { extensions: [{ extension: 'transferFeeAmount', state: {} }] });
  const malformed = rpcToken(key(94), key(95), 4_000_000, '0', { extensions: [{ extension: 'transferFeeAmount', state: { withheldAmount: '12lamports' } }] });
  const rent = reclaimableRent([kept, missing, malformed], wallet);
  assert.equal(rent.accounts, 1);
  assert.equal(rent.entries[0].address, kept.pubkey);
  assert.equal(rent.entries.some(row => row.address === missing.pubkey), false);
  assert.equal(rent.entries.some(row => row.address === malformed.pubkey), false);
});

test('an unavailable rent read and a wallet with no dead accounts hide the line', async () => {
  assert.equal(rentLine({ status: 'unavailable' }), '');
  assert.equal(rentLine(undefined), '');
  assert.equal(rentLine({ status: 'none' }), '');
  const none = reclaimableRent([rpcToken(key(47), key(48), 2_039_280, '250')], wallet);
  assert.equal(none.status, 'none');
  assert.equal(none.lamports, undefined);
  assert.equal(rentLine(none), '');
  const empty = rpcToken(key(49), key(50), 2_039_280, '0');
  const down = await loadWalletHealth(wallet, {
    rpc: async (method, params) => {
      if (method !== 'getTokenAccountsByOwner') throw new Error(method);
      if (params[1].programId === spl) return { value: [empty] };
      throw new Error('token program down');
    },
    fetchImpl: async () => { throw new Error('unused'); },
  });
  assert.equal(down.rent.status, 'unavailable');
  assert.equal(rentLine(down.rent), '');
  assert.notEqual(down.rent.lamports, empty.account.lamports);
  await assert.rejects(
    () => loadWalletHealth(wallet, { rpc: async () => { throw new Error('down'); }, fetchImpl: async () => ({ ok: false }) }),
    error => error.message === 'source unavailable',
  );
  const view = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(view, /rentLine\(shown\?\.rent\)/);
  assert.match(view, /\{rentText \?/);
  assert.match(view, /<details/);
  assert.match(view, /solscan\.io\/account\//);
  assert.match(view, /dateTime=\{shown\.rent\.readAt\} title=\{shown\.rent\.readAt\}/);
  assert.match(view, /title=\{entry\.lamports \+ ' lamports'\}/);
  assert.match(view, /formatAccountSol\(entry\.lamports\)/);
  assert.doesNotMatch(view, /\{entry\.lamports\} lamports/);
  assert.doesNotMatch(view, /Close empty|Reclaim rent|closeAccount/);
});

test('a live read sums Token and Token-2022 lamports and skips accounts that cannot be closed', async () => {
  const dust = key(53);
  const live = key(54);
  const legacy = 2_039_280;
  const larger = 3_144_960;
  const rows = {
    [spl]: [
      rpcToken(key(55), key(56), legacy, '0'),
      rpcToken(key(57), dust, 2_500_000, '50'),
      rpcToken(key(58), live, 9_000_000, '1000'),
      rpcToken(key(59), key(60), 9_000_000, '0', { state: 'frozen' }),
      rpcToken(key(61), key(62), 9_000_000, '0', { closeAuthority: key(63) }),
    ],
    [token2022]: [
      rpcToken(key(64), key(65), larger, '0'),
    ],
  };
  const rpc = async (method, params) => {
    if (method === 'getTokenAccountsByOwner') return { context: { slot: 1842 }, value: rows[params[1].programId] || [] };
    if (method === 'getMultipleAccounts') {
      return {
        context: { slot: 4 },
        value: params[0].map(() => ({ data: { parsed: { type: 'mint', info: { supply: '1000', mintAuthority: null, freezeAuthority: null, extensions: [] } } } })),
      };
    }
    if (method === 'getSignaturesForAddress') return [];
    throw new Error(method);
  };
  const fetchImpl = async url => String(url).includes('dexscreener')
    ? { ok: true, status: 200, json: async () => [
      { baseToken: { address: dust }, quoteToken: { address: wsol }, liquidity: { usd: 12 }, volume: { h24: 1 }, priceUsd: '0.00001', pairAddress: pool },
      { baseToken: { address: live }, quoteToken: { address: wsol }, liquidity: { usd: 80000 }, volume: { h24: 10 }, priceUsd: '1', pairAddress: fakePool },
    ] }
    : { ok: false, status: 404, json: async () => ({}) };
  const briefing = await loadWalletHealth(wallet, { rpc, fetchImpl });
  assert.equal(briefing.rent.status, 'ok');
  assert.equal(briefing.rent.lamports, String(legacy + larger));
  assert.equal(briefing.rent.accounts, 2);
  assert.equal(briefing.rent.entries.some(row => row.address === key(57)), false);
  assert.equal(briefing.rent.slot, 1842);
  assert.match(briefing.rent.readAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  assert.equal(rentAsOf(briefing.rent.readAt).startsWith('as of '), true);
  assert.equal(rentLine(briefing.rent), '0.00518 SOL reclaimable · 2 empty accounts');
  const paged = pageBriefing(briefing, 0);
  assert.equal(paged.rent.lamports, briefing.rent.lamports);
  assert.equal(JSON.stringify(paged).includes(wallet), false);
  const kept = mergeWalletPage({ rent: briefing.rent, coverage: briefing.coverage, risky: [], delegates: [], authorities: [] }, { risky: [], rent: { status: 'none' } }, 5);
  assert.equal(kept.rent.lamports, briefing.rent.lamports);
  const quiet = await loadWalletHealth(wallet, {
    rpc: async (method, params) => {
      if (method === 'getTokenAccountsByOwner') return { value: params[1].programId === spl ? [rpcToken(key(66), live, 2_039_280, '1000')] : [] };
      if (method === 'getMultipleAccounts') return { context: { slot: 5 }, value: [{ data: { parsed: { type: 'mint', info: { supply: '1000', mintAuthority: null, freezeAuthority: null, extensions: [] } } } }] };
      if (method === 'getSignaturesForAddress') return [];
      throw new Error(method);
    },
    fetchImpl: async url => String(url).includes('dexscreener')
      ? { ok: true, status: 200, json: async () => [{ baseToken: { address: live }, quoteToken: { address: wsol }, liquidity: { usd: 80000 }, volume: { h24: 10 }, priceUsd: '1', pairAddress: pool }] }
      : { ok: false, status: 404, json: async () => ({}) },
  });
  assert.equal(quiet.rent.status, 'none');
  assert.equal(rentLine(quiet.rent), '');
});

test('a GeckoTerminal price call uses the remaining budget', async () => {
  const started = 1_000;
  let signal;
  const fetchImpl = async (url, init) => {
    if (String(url).includes('geckoterminal')) signal = init.signal;
    if (String(url).includes('dexscreener')) return { ok: false, status: 429 };
    await new Promise(resolve => setTimeout(resolve, 80));
    return { ok: false, status: 500 };
  };
  await readPrices(fetchImpl, [key(62)], { now: () => started, budgetMs: 40, maxCalls: 4 });
  assert.equal(signal.aborted, true);
});

function poolQuote(mint, poolAddress, price) {
  return {
    type: 'pool',
    attributes: {
      address: poolAddress,
      base_token_price_usd: String(price),
      reserve_in_usd: '1000',
      volume_usd: { h24: '1000' },
    },
    relationships: {
      base_token: { data: { id: 'solana_' + mint } },
      quote_token: { data: { id: 'solana_' + wsol } },
    },
  };
}

test('wallet prices use the CoinGecko exact pool before GeckoTerminal and skip DEX Screener', async () => {
  const mint = key(71);
  const events = [];
  const proKey = 'fixture-not-a-real-key';
  const priced = await readPrices(async (url, init) => {
    const text = String(url);
    events.push(text);
    assert.equal(text.includes(proKey), false);
    assert.equal(init.headers['x-cg-pro-api-key'], proKey);
    assert.equal(init.redirect, 'manual');
    return { ok: true, status: 200, json: async () => ({ data: [], included: [poolQuote(mint, pool, '0.25')] }) };
  }, [mint], {
    now: () => 40_000_000_000,
    budgetMs: 12_000,
    maxCalls: 4,
    proKey,
    reservePro: async () => { events.unshift('reserve'); },
  });
  assert.equal(events[0], 'reserve');
  assert.match(events[1], /^https:\/\/pro-api\.coingecko\.com\/api\/v3\/onchain\/networks\/solana\/tokens\/multi\//);
  assert.match(events[1], /include=top_pools/);
  assert.equal(events.some(url => url.includes('dexscreener') || url.includes('geckoterminal')), false);
  assert.equal(priced.prices[mint].source, 'CoinGecko');
  assert.equal(priced.prices[mint].usd, 0.25);
  assert.equal(JSON.stringify(priced).includes(proKey), false);
  const follow = [];
  const terminal = await readPrices(async (url, init) => {
    const text = String(url);
    follow.push(text);
    if (text.includes('pro-api')) {
      assert.equal(init.headers['x-cg-pro-api-key'], proKey);
      return { ok: true, status: 200, json: async () => ({ data: [], included: [] }) };
    }
    assert.equal(init.headers['x-cg-pro-api-key'], undefined);
    return { ok: true, status: 200, json: async () => ({ data: [], included: [poolQuote(key(76), pool, '1.5')] }) };
  }, [key(76)], {
    now: () => 40_100_000_000,
    budgetMs: 12_000,
    maxCalls: 4,
    proKey,
    reservePro: async () => {},
  });
  assert.equal(follow.length, 2);
  assert.match(follow[1], /^https:\/\/api\.geckoterminal\.com\/api\/v2\/networks\/solana\/tokens\/multi\//);
  assert.equal(terminal.prices[key(76)].source, 'GeckoTerminal');
  assert.equal(terminal.prices[key(76)].usd, 1.5);
  assert.equal(follow.some(url => url.includes('dexscreener')), false);
});

test('a 429 on the exact pool backs off, stops at the retry limit, and falls back to DEX Screener', async () => {
  const mint = key(73);
  const delays = [];
  let geckoCalls = 0;
  const urls = [];
  const limited = await readPrices(async url => {
    const text = String(url);
    urls.push(text);
    if (text.includes('geckoterminal')) {
      geckoCalls += 1;
      const retryAfter = geckoCalls === 1 ? '1' : null;
      return { ok: false, status: 429, headers: { get: name => String(name).toLowerCase() === 'retry-after' ? retryAfter : null } };
    }
    if (text.includes('dexscreener')) return { ok: true, status: 200, json: async () => [{
      baseToken: { address: mint }, quoteToken: { address: wsol }, liquidity: { usd: 40000 }, volume: { h24: 1000 }, priceUsd: '0.5', pairAddress: pool,
    }] };
    return { ok: false, status: 500 };
  }, [mint], {
    now: () => 41_000_000_000,
    budgetMs: 12_000,
    maxCalls: 8,
    sleep: async ms => { delays.push(ms); },
  });
  assert.equal(geckoCalls, RATE_RETRY_LIMIT + 1);
  assert.deepEqual(delays, [1000]);
  assert.equal(urls.filter(url => url.includes('dexscreener')).length, 1);
  assert.equal(limited.prices[mint].source, 'DEX Screener');
  assert.equal(limited.prices[mint].usd, 0.5);
  const plain = [];
  let plainCalls = 0;
  const other = key(74);
  const fellBack = await readPrices(async url => {
    if (String(url).includes('geckoterminal')) {
      plainCalls += 1;
      return { ok: false, status: 429, headers: { get: () => null } };
    }
    if (String(url).includes('dexscreener')) return { ok: true, status: 200, json: async () => [{
      baseToken: { address: other }, quoteToken: { address: wsol }, liquidity: { usd: 40000 }, volume: { h24: 1000 }, priceUsd: '0.4', pairAddress: pool,
    }] };
    return { ok: false, status: 500 };
  }, [other], {
    now: () => 41_500_000_000,
    budgetMs: 12_000,
    maxCalls: 8,
    sleep: async ms => { plain.push(ms); },
  });
  assert.equal(plainCalls, RATE_RETRY_LIMIT + 1);
  assert.deepEqual(plain, [RATE_BACKOFF_MS]);
  assert.equal(fellBack.prices[other].source, 'DEX Screener');
});

test('a fresh exact-pool price is reused for about 60 seconds', async () => {
  const mint = key(75);
  let calls = 0;
  const started = 42_000_000_000;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => ({ data: [], included: [poolQuote(mint, pool, '1.5')] }) };
  };
  const first = await readPrices(fetchImpl, [mint], { now: () => started, budgetMs: 12_000, maxCalls: 4 });
  const second = await readPrices(fetchImpl, [mint], { now: () => started + PRICE_CACHE_MS - 1, budgetMs: 12_000, maxCalls: 4 });
  assert.equal(calls, 1);
  assert.equal(first.prices[mint].source, 'GeckoTerminal');
  assert.equal(second.prices[mint].usd, 1.5);
  assert.equal(second.prices[mint].source, 'GeckoTerminal');
  assert.equal(second.prices[mint].savedAt, started);
  await readPrices(fetchImpl, [mint], { now: () => started + PRICE_CACHE_MS, budgetMs: 12_000, maxCalls: 4 });
  assert.equal(calls, 2);
});

test('a cached pick for one pool is not reused for a different pool or source', async () => {
  const mint = key(90);
  const poolA = key(91);
  const poolB = key(92);
  const started = 44_000_000_000;
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    const later = calls > 1;
    return { ok: true, status: 200, json: async () => ({ data: [], included: [poolQuote(mint, later ? poolB : poolA, later ? '9' : '1.25')] }) };
  };
  const options = { now: () => started, budgetMs: 12_000, maxCalls: 6 };
  const first = await readPrices(fetchImpl, [mint], options);
  assert.equal(first.prices[mint].usd, 1.25);
  assert.equal(first.prices[mint].pool, poolA);
  assert.equal(first.prices[mint].source, 'GeckoTerminal');
  const otherPool = await readPrices(fetchImpl, [mint], { ...options, now: () => started + 1000, pool: poolB });
  assert.equal(otherPool.prices[mint].pool, poolB);
  assert.equal(otherPool.prices[mint].usd, 9);
  assert.equal(otherPool.prices[mint].source, 'GeckoTerminal');
  assert.equal(otherPool.prices[mint].usd === 1.25 && otherPool.prices[mint].pool === poolB, false);
  const otherSource = await readPrices(fetchImpl, [mint], { ...options, now: () => started + 2000, source: 'DEX Screener' });
  assert.equal(otherSource.prices[mint].usd === 1.25 && otherSource.prices[mint].source === 'DEX Screener', false);
  assert.equal(otherSource.prices[mint].source === 'DEX Screener' && otherSource.prices[mint].pool === poolA, false);
  const again = await readPrices(fetchImpl, [mint], { ...options, now: () => started + 3000, pool: poolA });
  assert.equal(calls, 3);
  assert.equal(again.prices[mint].usd, 1.25);
  assert.equal(again.prices[mint].pool, poolA);
  assert.equal(again.prices[mint].source, 'GeckoTerminal');
  assert.equal(again.prices[mint].savedAt, started);
});

test('each priced holding carries its source and a missing price stays blank', () => {
  const mint = key(81);
  const shown = assembleBriefing({
    wallet,
    accounts: [account(key(80), mint, spl)],
    mints: { [mint]: mintState() },
    prices: { [mint]: { usd: 2, liquidityUsd: null, pool: '', source: 'CoinGecko' } },
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'hidden',
  });
  const row = shown.risky.find(item => item.mint === mint);
  assert.equal(row.source, 'CoinGecko');
  assert.match(row.usdText, /^\$/);
  const blankMint = key(83);
  const hidden = assembleBriefing({
    wallet,
    accounts: [account(key(82), blankMint, spl)],
    mints: { [blankMint]: mintState() },
    prices: {},
    listings: [],
    inbound: {},
    priceStatus: 'unavailable',
    listingStatus: 'hidden',
  });
  const blank = hidden.risky.find(item => item.mint === blankMint);
  assert.equal(blank.usdText, undefined);
  assert.equal(blank.source, undefined);
  assert.equal(JSON.stringify(blank).includes('N/A'), false);
  const page = pageBriefing(shown, 0);
  assert.equal(page.risky.find(item => item.mint === mint).source, 'CoinGecko');
});

test('the wallet renders a source label on each holding and hides a missing price', async () => {
  const { createRequire } = await import('node:module');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { pathToFileURL } = await import('node:url');
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])@solana\/web3\.js\1/g, (_, quote) => `from ${quote}${pathToFileURL(require.resolve('@solana/web3.js')).href}${quote}`)
    .replace(/from (['"])\.\/wallet-picker\1/g, (_, quote) => `from ${quote}${new URL('../components/wallet-picker.tsx', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${new URL('../components/ui/pot.tsx', import.meta.url).href}${quote}`)
    .replace(/import look from ['"][^'"]+\.module\.css['"];\s*import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) }); const look = styles;');
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const picker = 'export function openWalletPicker() {}';
  const view = compile(readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])[^'"]*pot\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(pot).toString('base64')}${quote}`)
    .replace(/from (['"])[^'"]*wallet-picker\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(picker).toString('base64')}${quote}`);
  const { HoldingQuote, HoldingUnread } = await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'));
  const html = renderToStaticMarkup(createElement('ul', null,
    createElement('li', null, createElement(HoldingQuote, { usdText: '$1.25', source: 'CoinGecko' })),
    createElement('li', null, createElement(HoldingQuote, { usdText: '$0.0042', source: 'GeckoTerminal' })),
    createElement('li', null, createElement(HoldingQuote, { usdText: '$3.00', source: 'DEX Screener' })),
    createElement('li', null, createElement(HoldingQuote, { usdText: 'N/A', source: 'CoinGecko' })),
    createElement('li', null, createElement(HoldingQuote, { usdText: '', source: 'DEX Screener' })),
  ));
  assert.match(html, /data-price-source="CoinGecko"/);
  assert.match(html, /\$1\.25/);
  assert.match(html, /Data by CoinGecko API/);
  assert.match(html, /href="https:\/\/www\.coingecko\.com\/en\/api"/);
  assert.match(html, /data-price-source="GeckoTerminal"/);
  assert.match(html, /Data by GeckoTerminal/);
  assert.match(html, /href="https:\/\/www\.geckoterminal\.com"/);
  assert.doesNotMatch(html, /GeckoTerminal[\s\S]*Data by CoinGecko API/);
  assert.match(html, /data-price-source="DEX Screener"/);
  assert.equal(html.includes('N/A'), false);
  assert.equal((html.match(/data-price-source=/g) || []).length, 3);
  assert.equal(html.includes('as of'), false);
  const cachedQuote = renderToStaticMarkup(createElement(HoldingQuote, { usdText: '$1.50', source: 'GeckoTerminal', savedAt: 42_000_000_000 }));
  assert.match(cachedQuote, /GeckoTerminal/);
  assert.match(cachedQuote, /as of /);
  assert.match(cachedQuote, /<time /);
  const unread = renderToStaticMarkup(createElement('ul', null,
    createElement(HoldingUnread, { label: 'DUST', amount: '81 DUST', note: 'prices not read' }),
    createElement(HoldingUnread, { label: 'Hidden', amount: '1', note: 'N/A' }),
  ));
  assert.match(unread, /Holding/);
  assert.match(unread, /81 DUST/);
  assert.match(unread, /prices not read/);
  assert.equal(unread.includes('N/A'), false);
  assert.equal(unread.includes('Hidden'), false);
  const page = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.equal(page.split('<HoldingQuote').length - 1, 3);
  assert.match(page, /unpriced tokens \(/);
});

test('every price source returning 429 still lists each holding and its amount', async () => {
  const count = 81;
  const owner = wallet;
  const rows = Array.from({ length: count }, (_, index) => {
    const mintBytes = new Uint8Array(32);
    mintBytes[0] = 1 + index;
    mintBytes[2] = 9;
    const accountBytes = new Uint8Array(32).fill(4);
    accountBytes[0] = mintBytes[0];
    accountBytes[2] = 3;
    return {
      pubkey: encode58(accountBytes),
      account: { data: { parsed: { info: { mint: encode58(mintBytes), owner, tokenAmount: { amount: String(1_000_000 + index), decimals: 0 } } } } },
    };
  });
  const rpc = async (method, params) => {
    if (method === 'getTokenAccountsByOwner') return { value: params[1].programId === spl ? rows : [] };
    if (method === 'getMultipleAccounts') {
      return {
        context: { slot: 9 },
        value: params[0].map(() => ({ data: { parsed: { type: 'mint', info: { supply: '1', mintAuthority: null, freezeAuthority: null, extensions: [] } } } })),
      };
    }
    if (method === 'getSignaturesForAddress') return [];
    return null;
  };
  const briefing = await loadWalletHealth(owner, {
    rpc,
    fetchImpl: async () => ({ ok: false, status: 429, headers: { get: () => null } }),
  });
  assert.equal(briefing.priceStatus, 'unavailable');
  assert.equal(briefing.holdings.length, count);
  for (const row of briefing.holdings) {
    assert.equal(typeof row.balance, 'number');
    assert.equal(row.balance > 0, true);
    assert.equal(row.pricesUnread, 'prices not read');
    assert.equal(row.usdText, undefined);
  }
  assert.equal(JSON.stringify(briefing.holdings).includes('N/A'), false);
  const paged = pageBriefing(briefing, 0);
  assert.equal(paged.holdings.length, count);
  const kept = mergeWalletPage(paged, { risky: [{ mint: 'later' }], holdings: [] }, 5);
  assert.equal(kept.holdings.length, count);
});

test('a shared wallet address is base58 Solana before the read and the check updates the page URL', () => {
  const live = '6tZT9AUcQn4iHMH79YZEXSy55kDLQ4VbA3PMtfLVNsFX';
  assert.equal(walletPageAddress(live), live);
  assert.equal(walletPageAddress(' ' + live + ' '), live);
  assert.equal(walletPageAddress('not-a-wallet'), '');
  assert.equal(walletPageAddress(''), '');
  assert.equal(walletPageAddress('0'), '');
  assert.equal(walletHealthReadPath('not-a-wallet'), '');
  assert.equal(walletHealthReadPath(live), '/api/wallet-health?address=' + live);
  assert.equal(walletPageHref(live), '/wallet?address=' + live);
  assert.equal(walletPageHref('not-a-wallet'), '/wallet');
  const page = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(page, /walletPageAddress\(new URLSearchParams\(window\.location\.search\)\.get\('address'\)/);
  assert.match(page, /setDraft\(shared\)/);
  assert.match(page, /walletHealthReadPath\(trimmed\)/);
  assert.match(page, /history\.replaceState\(null, '', walletPageHref\(trimmed\)\)/);
  assert.match(page, /setDraft\(trimmed\)/);
});

test('a 429 from each wallet price provider keeps a labelled partial and does not read as Clean', async () => {
  const mint = key(90);
  const at = Date.parse('2026-12-05T21:06:00.000Z');
  const sleep = async () => {};
  const geckoOnly = await readPrices(async url => {
    if (String(url).includes('geckoterminal')) return { ok: false, status: 429, headers: { get: name => String(name).toLowerCase() === 'retry-after' ? '30' : null } };
    return { ok: true, status: 200, json: async () => [] };
  }, [mint], { now: () => at, budgetMs: 12_000, maxCalls: 8, sleep });
  assert.equal(geckoOnly.partials.length, 1);
  assert.match(geckoOnly.partials[0].label, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.equal(geckoOnly.partials[0].asOf, '2026-12-05T21:06:00.000Z');
  const dexOnly = await readPrices(async url => {
    if (String(url).includes('dexscreener')) return { ok: false, status: 429, headers: { get: () => '1' } };
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }, [key(91)], { now: () => at, budgetMs: 12_000, maxCalls: 8, sleep });
  assert.equal(dexOnly.partials.length, 1);
  assert.match(dexOnly.partials[0].label, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  const row = {
    pubkey: delegateAccount,
    account: { data: { parsed: { info: {
      mint, owner: wallet, delegate,
      tokenAmount: { amount: '2500000', decimals: 6 },
      delegatedAmount: { amount: '1000' },
    } } } },
  };
  const rpc = async (method, params) => {
    if (method === 'getTokenAccountsByOwner') return { value: params[1].programId === spl ? [row] : [] };
    if (method === 'getMultipleAccounts') {
      const info = { supply: '1', decimals: 6, mintAuthority: null, freezeAuthority: null, extensions: [] };
      return { context: { slot: 4 }, value: params[0].map(() => ({ data: { parsed: { type: 'mint', info } } })) };
    }
    if (method === 'getSignaturesForAddress') return [];
    return null;
  };
  const briefing = await loadWalletHealth(wallet, {
    rpc,
    now: () => at,
    fetchImpl: async () => ({ ok: false, status: 429, headers: { get: () => null } }),
  });
  const paged = pageBriefing(briefing, 0);
  assert.equal(paged.partials.length, 2);
  assert.match(paged.partials.map(item => item.label).join(' '), /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(paged.partials.map(item => item.label).join(' '), /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.equal(briefing.delegates.length, 1);
  assert.notEqual(walletHeroTone(paged), 'safe');
  assert.equal(walletHeroTone({ ...paged, delegates: [], authorities: [], counts: { green: 1, amber: 0, red: 0, grey: 0 }, priceStatus: 'ok', listingStatus: 'ok', mintStatus: 'ok', airdropStatus: 'ok', authorityStatus: 'ok', coverage: [{ status: 'ok' }], checked: 1 }), 'idle');
  const { createRequire } = await import('node:module');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { pathToFileURL } = await import('node:url');
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])@solana\/web3\.js\1/g, (_, quote) => `from ${quote}${pathToFileURL(require.resolve('@solana/web3.js')).href}${quote}`)
    .replace(/from (['"])\.\/wallet-picker\1/g, (_, quote) => `from ${quote}${new URL('../components/wallet-picker.tsx', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${new URL('../components/ui/pot.tsx', import.meta.url).href}${quote}`)
    .replace(/import look from ['"][^'"]+\.module\.css['"];\s*import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) }); const look = styles;');
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const picker = 'export function openWalletPicker() {}';
  const view = compile(readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])[^'"]*pot\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(pot).toString('base64')}${quote}`)
    .replace(/from (['"])[^'"]*wallet-picker\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(picker).toString('base64')}${quote}`);
  const { ActiveApprovals, PoolPartialNotes } = await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'));
  const notes = renderToStaticMarkup(createElement(PoolPartialNotes, { partials: paged.partials }));
  assert.match(notes, /data-pool-partial="true"/);
  assert.match(notes, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(notes, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.match(notes, /as of 21:06 UTC/);
  const approvals = renderToStaticMarkup(createElement(ActiveApprovals, {
    delegates: briefing.delegates, checkedAt: briefing.checkedAt, known: true, onRevoke: () => {},
  }));
  assert.match(approvals, /Active approvals \(1\)/);
  assert.match(approvals, />Revoke</);
  assert.doesNotMatch(approvals, /<summary>Why\?<\/summary>[\s\S]*Revoke/);
  const empty = renderToStaticMarkup(createElement(ActiveApprovals, { delegates: [], checkedAt: briefing.checkedAt, known: true }));
  assert.match(empty, /No active approvals found/);
  assert.match(empty, /as of 21:06 UTC/);
  assert.doesNotMatch(empty, />Revoke</);
  assert.doesNotMatch(empty, />Clean</);

  const signature = encode58(new Uint8Array(64).fill(4));
  const pending = { wallet, account: briefing.delegates[0].account, signature, status: 'pending' };
  const renderApprovals = (attempt, checkedAt = briefing.checkedAt) => renderToStaticMarkup(createElement(ActiveApprovals, {
    delegates: briefing.delegates, checkedAt, known: true, attempts: [attempt],
  }));
  const submitted = renderApprovals(pending);
  assert.match(submitted, /Waiting for finalization/);
  assert.match(submitted, /disabled="">Revoke</);
  assert.match(submitted, /Check status/);
  assert.ok(submitted.includes('https://solscan.io/tx/' + signature));

  const unknown = renderApprovals({ ...pending, status: 'unavailable', signature: '' });
  assert.match(unknown, /No transaction ID came back/);
  assert.match(unknown, /disabled="">Revoke</);
  assert.match(unknown, /Transaction signature from your wallet/);
  assert.match(unknown, /Check status/);
  assert.doesNotMatch(unknown, /solscan\.io\/tx/);

  const verified = { ...pending, status: 'finalized', approval: 'cleared', observedAt: '2026-12-05T21:07:00.000Z' };
  const finalized = renderApprovals(verified);
  assert.match(finalized, /Revoke finalized\. The account has no active approval/);
  assert.match(finalized, /No active approvals remain from this briefing/);
  assert.doesNotMatch(finalized, />Revoke<|Check status/);
  const newerBriefing = renderApprovals(verified, '2026-12-05T21:08:00.000Z');
  assert.match(newerBriefing, /Active approvals \(1\)/);
  assert.match(newerBriefing, />Revoke</);
  const unread = renderApprovals({ ...pending, status: 'finalized', approval: 'unavailable' });
  assert.match(unread, /The current approval could not be read/);
  assert.match(unread, /Check status/);
});

function walletBalanceBody(rows, updated = '2026-12-05T21:04:00Z') {
  return {
    data: {
      type: 'wallet_balance',
      attributes: {
        networks: [{ network: 'solana', last_updated_at: updated }],
        balances: rows,
      },
    },
  };
}

function balanceRow(mint, price) {
  return {
    network: 'solana',
    address: mint,
    token_type: 'spl',
    price_usd: price,
    value_usd: price == null ? '999' : null,
    total_reserve_in_usd: '5000',
  };
}

test('CoinGecko wallet balances price a holding before the pool path', async () => {
  const mint = key(101);
  const at = Date.parse('2026-12-05T21:06:00.000Z');
  const proKey = 'fixture-not-a-real-key';
  const urls = [];
  const priced = await readPrices(async (url, init) => {
    const text = String(url);
    urls.push(text);
    assert.equal(text.includes(proKey), false);
    assert.match(text, /\/onchain\/wallets\/.+\/balances/);
    assert.match(text, /networks=solana/);
    assert.match(text, /per_page=100/);
    assert.equal(init.headers['x-cg-pro-api-key'], proKey);
    assert.equal(init.redirect, 'manual');
    return { ok: true, status: 200, json: async () => walletBalanceBody([balanceRow(mint, '2.5')]) };
  }, [mint], {
    now: () => at, wallet, proKey, reservePro: async () => {}, budgetMs: 12_000, maxCalls: 4, sleep: async () => {},
  });
  assert.equal(urls.length, 1);
  assert.equal(priced.prices[mint].source, 'CoinGecko');
  assert.equal(priced.prices[mint].usd, 2.5);
  assert.equal(priced.prices[mint].savedAt, Date.parse('2026-12-05T21:04:00Z'));
  assert.equal(priced.prices[mint].skipped, undefined);
  assert.equal(priced.partials.length, 0);
  assert.equal(JSON.stringify(priced).includes(proKey), false);
  assert.equal(JSON.stringify(priced).includes('999'), false);
});

test('a holding CoinGecko does not price falls back per holding', async () => {
  const pricedMint = key(102);
  const missedMint = key(103);
  const at = Date.parse('2026-12-05T22:00:00.000Z');
  const proKey = 'fixture-not-a-real-key';
  const urls = [];
  const result = await readPrices(async (url, init) => {
    const text = String(url);
    urls.push(text);
    assert.equal(text.includes(proKey), false);
    if (text.includes('/wallets/')) {
      assert.equal(init.headers['x-cg-pro-api-key'], proKey);
      return { ok: true, status: 200, json: async () => walletBalanceBody([
        balanceRow(pricedMint, '2.5'),
        balanceRow(missedMint, null),
      ]) };
    }
    if (text.includes('pro-api')) return { ok: true, status: 200, json: async () => ({ data: [], included: [poolQuote(missedMint, pool, '0.4')] }) };
    return { ok: false, status: 500 };
  }, [pricedMint, missedMint], {
    now: () => at, wallet, proKey, reservePro: async () => {}, budgetMs: 12_000, maxCalls: 6, sleep: async () => {},
  });
  assert.equal(result.prices[pricedMint].usd, 2.5);
  assert.equal(result.prices[pricedMint].source, 'CoinGecko');
  assert.equal(result.prices[pricedMint].skipped, undefined);
  assert.equal(result.prices[missedMint].usd, 0.4);
  assert.equal(result.prices[missedMint].source, 'CoinGecko');
  assert.equal(result.prices[missedMint].skipped, 'CoinGecko did not price this token');
  assert.equal(result.prices[missedMint].savedAt, at);
  assert.equal(urls.filter(url => url.includes('/wallets/')).length, 1);
  assert.equal(urls.some(url => url.includes('geckoterminal') || url.includes('dexscreener')), false);
  assert.equal(JSON.stringify(result).includes('999'), false);
});

test('401, 403, and 429 on wallet balances fall back with a label and never keep the failed price', async () => {
  const proKey = 'fixture-not-a-real-key';
  const ready = {
    counts: { green: 1, amber: 0, red: 0, grey: 0 }, checked: 1,
    priceStatus: 'ok', listingStatus: 'ok', mintStatus: 'ok', airdropStatus: 'ok', authorityStatus: 'ok',
    coverage: [{ status: 'ok' }], delegates: [], authorities: [],
  };
  for (const [status, mintByte] of [[401, 201], [403, 202], [429, 203]]) {
    const mint = key(mintByte);
    const at = Date.parse('2026-12-05T21:06:00.000Z') + status;
    const urls = [];
    let readFailedBody = false;
    const result = await readPrices(async (url, init) => {
      const text = String(url);
      urls.push(text);
      assert.equal(text.includes(proKey), false);
      if (text.includes('/wallets/')) {
        assert.equal(init?.headers?.['x-cg-pro-api-key'], proKey);
        return {
          ok: false,
          status,
          headers: { get: () => null },
          json: async () => { readFailedBody = true; return { data: { attributes: { balances: [balanceRow(mint, '999')] } } }; },
        };
      }
      if (text.includes('pro-api')) return { ok: true, status: 200, json: async () => ({ data: [], included: [poolQuote(mint, pool, '0.4')] }) };
      return { ok: false, status: 500 };
    }, [mint], {
      now: () => at, wallet, proKey, reservePro: async () => {}, budgetMs: 12_000, maxCalls: 8, sleep: async () => {},
    });
    assert.equal(readFailedBody, false, String(status));
    assert.equal(result.prices[mint].usd, 0.4, String(status));
    assert.notEqual(result.prices[mint].usd, 999);
    assert.equal(result.prices[mint].source, 'CoinGecko');
    assert.equal(result.prices[mint].skipped, walletBalanceSkip(status));
    assert.equal(result.prices[mint].savedAt, at);
    assert.equal(result.partials.length, 0, String(status));
    const walletCalls = urls.filter(url => url.includes('/wallets/')).length;
    assert.equal(walletCalls, status === 429 ? RATE_RETRY_LIMIT + 1 : 1, String(status));
    assert.equal(JSON.stringify(result).includes(proKey), false);
    assert.equal(JSON.stringify(result).includes('999'), false);
  }
  const mint = key(104);
  const at = Date.parse('2026-12-05T21:06:00.000Z');
  const blocked = await readPrices(async url => {
    const text = String(url);
    if (text.includes('/wallets/') || text.includes('geckoterminal') || text.includes('dexscreener') || text.includes('pro-api')) {
      return { ok: false, status: text.includes('/wallets/') ? 429 : 429, headers: { get: () => null } };
    }
    return { ok: false, status: 500 };
  }, [mint], {
    now: () => at, wallet, proKey, reservePro: async () => {}, budgetMs: 12_000, maxCalls: 12, sleep: async () => {},
  });
  assert.equal(blocked.prices[mint], undefined);
  assert.equal(JSON.stringify(blocked.prices).includes('999'), false);
  assert.match(blocked.partials.map(row => row.label).join(' '), /CoinGecko wallet balances are rate-limited right now, so this price is not shown/);
  assert.equal(blocked.partials.find(row => row.provider === 'CoinGecko').asOf, '2026-12-05T21:06:00.000Z');
  assert.notEqual(walletHeroTone({ ...ready, partials: blocked.partials, priceStatus: 'unavailable' }), 'safe');
  assert.equal(walletHeroTone({ ...ready, partials: blocked.partials, priceStatus: 'ok' }), 'idle');
});

test('the wallet briefing renders a CoinGecko price and a labelled fallback, never a failed price', async () => {
  const { createRequire } = await import('node:module');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { pathToFileURL } = await import('node:url');
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])@solana\/web3\.js\1/g, (_, quote) => `from ${quote}${pathToFileURL(require.resolve('@solana/web3.js')).href}${quote}`)
    .replace(/from (['"])\.\/wallet-picker\1/g, (_, quote) => `from ${quote}${new URL('../components/wallet-picker.tsx', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${new URL('../components/ui/pot.tsx', import.meta.url).href}${quote}`)
    .replace(/import look from ['"][^'"]+\.module\.css['"];\s*import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) }); const look = styles;');
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const picker = 'export function openWalletPicker() {}';
  const view = compile(readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])[^'"]*pot\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(pot).toString('base64')}${quote}`)
    .replace(/from (['"])[^'"]*wallet-picker\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(picker).toString('base64')}${quote}`);
  const { HoldingQuote, PoolPartialNotes } = await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'));
  const primaryMint = key(105);
  const fallbackMint = key(106);
  const blankMint = key(107);
  const at = Date.parse('2026-12-05T21:06:00.000Z');
  const proKey = 'fixture-not-a-real-key';
  const primary = await readPrices(async () => ({
    ok: true, status: 200, json: async () => walletBalanceBody([balanceRow(primaryMint, '2.5')], '2026-12-05T21:06:00Z'),
  }), [primaryMint], { now: () => at, wallet, proKey, reservePro: async () => {}, budgetMs: 12_000, maxCalls: 4, sleep: async () => {} });
  const fallback = await readPrices(async url => {
    const text = String(url);
    if (text.includes('/wallets/')) return { ok: false, status: 403, headers: { get: () => null } };
    if (text.includes('geckoterminal')) return { ok: true, status: 200, json: async () => ({ data: [], included: [poolQuote(fallbackMint, pool, '0.42')] }) };
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }, [fallbackMint], { now: () => at, wallet, proKey, reservePro: async () => {}, budgetMs: 12_000, maxCalls: 8, sleep: async () => {} });
  const shown = (mint, prices) => assembleBriefing({
    wallet,
    accounts: [account(key(108), mint, spl)],
    mints: { [mint]: { ...mintState(), mintAuthority: key(2) } },
    prices,
    listings: [],
    inbound: {},
    priceStatus: 'ok',
    listingStatus: 'hidden',
  }).risky.find(row => row.mint === mint);
  const primaryRow = shown(primaryMint, primary.prices);
  const fallbackRow = shown(fallbackMint, fallback.prices);
  assert.match(primaryRow.usdText, /^\$2\.5/);
  assert.equal(primaryRow.source, 'CoinGecko');
  assert.equal(primaryRow.skipped, undefined);
  assert.equal(fallbackRow.source, 'GeckoTerminal');
  assert.equal(fallbackRow.skipped, walletBalanceSkip(403));
  assert.match(fallbackRow.usdText, /^\$0\.42/);
  const primaryHtml = renderToStaticMarkup(createElement(HoldingQuote, primaryRow));
  assert.match(primaryHtml, /\$2\.5/);
  assert.match(primaryHtml, /CoinGecko/);
  assert.match(primaryHtml, /as of 21:06 UTC/);
  assert.match(primaryHtml, /Data by CoinGecko API/);
  assert.match(primaryHtml, /href="https:\/\/www\.coingecko\.com\/en\/api"/);
  assert.equal(primaryHtml.includes('999'), false);
  assert.equal(primaryHtml.includes(walletBalanceSkip(403)), false);
  const fallbackHtml = renderToStaticMarkup(createElement(HoldingQuote, fallbackRow));
  assert.match(fallbackHtml, /\$0\.42/);
  assert.match(fallbackHtml, /GeckoTerminal/);
  assert.match(fallbackHtml, /Data by GeckoTerminal/);
  assert.match(fallbackHtml, /href="https:\/\/www\.geckoterminal\.com"/);
  assert.match(fallbackHtml, /CoinGecko wallet balances are not on this plan/);
  assert.match(fallbackHtml, /as of 21:06 UTC/);
  assert.equal(fallbackHtml.includes('Data by CoinGecko API'), false);
  assert.equal(fallbackHtml.includes('999'), false);
  const unread = assembleBriefing({
    wallet,
    accounts: [account(key(109), blankMint, spl)],
    mints: { [blankMint]: mintState() },
    prices: {},
    listings: [],
    inbound: {},
    priceStatus: 'unavailable',
    listingStatus: 'hidden',
  });
  const blank = unread.risky.find(row => row.mint === blankMint) || unread.holdings.find(row => row.mint === blankMint);
  assert.equal(blank.usdText, undefined);
  assert.equal(blank.pricesUnread, 'prices not read');
  const partial = [{ provider: 'CoinGecko', label: walletBalanceSkip(401) + ', so this price is not shown', asOf: '2026-12-05T21:06:00.000Z' }];
  const notes = renderToStaticMarkup(createElement(PoolPartialNotes, { partials: partial }));
  assert.match(notes, /CoinGecko wallet balances returned 401, so this price is not shown/);
  assert.match(notes, /as of 21:06 UTC/);
  assert.equal(notes.includes('$'), false);
  assert.equal(notes.includes('999'), false);
  assert.equal(walletHeroTone({ counts: { green: 1, amber: 0, red: 0, grey: 0 }, checked: 1, priceStatus: 'ok', listingStatus: 'ok', mintStatus: 'ok', airdropStatus: 'ok', authorityStatus: 'ok', coverage: [{ status: 'ok' }], delegates: [], authorities: [], partials: partial }), 'idle');
});

test('wallet share credits cite CoinGecko only when a priced row came from CoinGecko', () => {
  assert.deepEqual(walletShareSources([
    { usdText: '$1.25', source: 'DEX Screener' },
    { usdText: '$2.00', source: 'CoinGecko' },
    { usdText: '', source: 'CoinGecko' },
    { usdText: 'pending', source: 'CoinGecko' },
  ]), ['CoinGecko']);
  assert.deepEqual(walletShareSources([
    { usdText: '$3.00', source: 'DEX Screener' },
    { usdText: '$4.00', source: 'GeckoTerminal' },
  ]), ['GeckoTerminal']);
  assert.deepEqual(walletShareSources([{ usdText: '$9.00', source: 'DEX Screener' }]), []);
  const page = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(page, /walletShareSources/);
  assert.doesNotMatch(page, /credits=\{priced \?/);
});
