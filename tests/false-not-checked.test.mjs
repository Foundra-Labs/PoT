import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { fillExplainPacket, quietExplainBody } from '../lib/proof/explain-fill.mjs';
import { coverageWithLp, LP_LOCK_UNREAD } from '../lib/proof/lp-checked.mjs';
import { loadWalletHealth, WALLET_MINT_CAP } from '../lib/proof/wallet-health-read.mjs';
import { annotateMoverVerdicts, healthyEarlyRows } from '../lib/proof/pro-scanner.mjs';
import { scannerRowsHtml } from '../lib/proof/pro-scanner-view.mjs';
import { explainDailyLimit, fundingDailyLimit, ipDailyLimits, launchDailyLimit, walletHealthDailyLimit } from '../lib/proof/request-security.mjs';
import { developerHoldingFromInfo, identityFigures, safetyCells, uiSupply } from '../lib/proof/token-page.mjs';
import { formatCompactUsd, lpUnreadNote, toneLabel } from '../lib/proof/readout.mjs';

const href = 'https://solscan.io/account/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const facts = [
  { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
];

test('omission cells are gone, a CLMM note is Info, and developer holding is shown', () => {
  const nft = { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href };
  const cells = safetyCells({
    facts, lp: nft, checked: true, recent: false, holderCount: 12, symbol: 'BEAT',
    holding: { amountText: '6.5%', href, slot: 0 },
  });
  assert.equal(cells.some(cell => cell.gap === 'omission'), false);
  assert.equal(cells.some(cell => cell.id === 'early'), false);
  const lp = cells.find(cell => cell.id === 'lp');
  assert.equal(lp.value, 'Concentrated-liquidity pool (NFT positions)');
  assert.equal(lp.reason, LP_LOCK_UNREAD);
  assert.equal(lpUnreadNote(lp), LP_LOCK_UNREAD);
  assert.equal(toneLabel(lp), 'Info');
  assert.equal(coverageWithLp(['Mint account was read.'], nft)[1], LP_LOCK_UNREAD);
  assert.match(cells.find(cell => cell.id === 'creator').value, /6\.5%/);
  const holding = developerHoldingFromInfo({ developerHolding: 6.5, developerAddress: mint });
  assert.equal(holding.thirdParty, true);
  assert.equal(holding.source, 'CoinGecko');
  assert.match(holding.amountText, /6\.5%/);
  assert.match(holding.href, /solscan\.io\/account\//);
  assert.equal(developerHoldingFromInfo({ developerHolding: Number.NaN, developerAddress: mint }), null);
  assert.equal(developerHoldingFromInfo(null), null);
  const named = safetyCells({ facts, checked: true, holding, symbol: 'BEAT' });
  const creator = named.find(cell => cell.id === 'creator');
  assert.equal(creator.thirdParty, true);
  assert.match(creator.label, /CoinGecko/);
  assert.match(creator.api, /CoinGecko/);
});

test('coverage names the mint read, and an empty explain stays quiet', async () => {
  const source = readFileSync(new URL('../lib/proof/mint-quick-check.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes('Launch funding, wallet links, and liquidity locks were not checked.'), false);
  assert.match(source, /Mint account was read\./);
  const saved = new Map();
  const now = Date.UTC(2026, 11, 12);
  let loads = 0;
  const store = {
    async getState(key) { return saved.get(key) || null; },
    async putState(key, value) { saved.set(key, value); },
  };
  const loaders = {
    facts: async () => { loads += 1; return [{ id: 'no-mint-freeze', title: 'No mint or freeze authority is set', href }]; },
    lp: async () => ({ status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href }),
  };
  const packet = await fillExplainPacket(store, mint, now, loaders);
  assert.equal(packet.facts.length >= 2, true);
  assert.equal(loads, 1);
  assert.equal(saved.size >= 1, true);
  await fillExplainPacket(store, mint, now + 1000, {
    facts: async () => { loads += 1; return []; },
    lp: async () => { throw new Error('cold lp should stay cached'); },
  });
  assert.equal(loads, 1);
  const emptyMint = 'So11111111111111111111111111111111111111112';
  const empty = await fillExplainPacket(store, emptyMint, now, { facts: async () => [], lp: async () => null });
  const quiet = quietExplainBody(empty, null, null);
  assert.equal(quiet.status, 200);
  assert.deepEqual(quiet.body.sentences, []);
  assert.equal('unavailable' in quiet.body, false);
  const limited = quietExplainBody(null, null, { status: 429, retryMinutes: 2 });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.kind, 'limited');
});

test('public read limits meet the new floors', () => {
  assert.equal(ipDailyLimits['explain-day'] >= 200, true);
  assert.equal(ipDailyLimits['live-launch-receipt-day'] >= 200, true);
  assert.equal(ipDailyLimits['holders-day'] >= 200, true);
  assert.equal(ipDailyLimits['wallet-health-day'] >= 100, true);
  assert.equal(explainDailyLimit, 500);
  assert.equal(launchDailyLimit >= 2000, true);
  assert.equal(fundingDailyLimit >= 1000, true);
  assert.equal(walletHealthDailyLimit >= 2000, true);
  const holders = readFileSync(new URL('../app/api/holders/route.ts', import.meta.url), 'utf8');
  assert.match(holders, /timeoutMs: 3000/);
  assert.match(holders, /'holders', 30/);
  const explain = readFileSync(new URL('../app/api/explain/route.ts', import.meta.url), 'utf8');
  assert.match(explain, /'explain', 20/);
  const launch = readFileSync(new URL('../app/api/live-launch-receipt/route.ts', import.meta.url), 'utf8');
  assert.match(launch, /'live-launch-receipt', 20/);
});

function address(byte) {
  return encode58(Uint8Array.from({ length: 32 }, (_, index) => (byte + index) % 255 || 1));
}

test('wallet mint reads batch every mint, and the page labels dust, red reasons, value, and a partial owner scan', async () => {
  const wallet = address(3);
  const program = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const mints = Array.from({ length: 35 }, (_, index) => address(20 + index));
  const batches = [];
  const rpc = async (method, params) => {
    if (method === 'getTokenAccountsByOwner') {
      return {
        context: { slot: 9 },
        value: mints.map((token, index) => ({
          pubkey: address(80 + index),
          account: { data: { parsed: { info: {
            mint: token, owner: wallet, tokenAmount: { amount: '1000', decimals: 0 },
          } } } },
        })),
      };
    }
    if (method === 'getMultipleAccounts') {
      batches.push(params[0].length);
      return {
        context: { slot: 9 },
        value: params[0].map(() => ({ data: { parsed: { type: 'mint', info: { supply: '1000', mintAuthority: null, freezeAuthority: null, extensions: [] } } } })),
      };
    }
    if (method === 'getSignaturesForAddress') return [];
    return { value: [] };
  };
  const briefing = await loadWalletHealth(wallet, {
    rpc,
    fetchImpl: async () => new Response('{}', { status: 503 }),
    now: () => Date.UTC(2026, 11, 12),
  });
  assert.equal(batches.reduce((sum, count) => sum + count, 0), 35);
  assert.equal(batches.every(count => count <= 100), true);
  assert.equal(program.length > 0, true);
  const view = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.equal(WALLET_MINT_CAP, 1000);
  assert.match(view, /unpriced tokens \(/);
  assert.match(view, /row\.tone === 'red' && row\.impersonation\?\.text/);
  assert.match(view, /row\.tone === 'red' && row\.airdrop\?\.text/);
  assert.match(view, /Checked newest \{briefing\.accountsChecked\} accounts/);
  assert.match(view, /Value /);
  assert.equal(briefing.mintStatus === 'unavailable' || briefing.holdings.length + briefing.risky.length + briefing.expected.length > 0, true);
});

test('Pro movers get a real verdict, early rows keep volume, and a missing cap becomes FDV', () => {
  const open = { ok: true, mintAuthority: null, freezeAuthority: null, extensions: [] };
  const early = healthyEarlyRows([{
    mint, pool: mint, symbol: 'NEW', ageSeconds: 30 * 60, liquidity: 8000, volume: 2400,
  }], { [mint]: open });
  assert.equal(early[0].volume, 2400);
  const movers = annotateMoverVerdicts([{ mint, symbol: 'UP', price: 1, href: '/?mint=' + mint }], { [mint]: open });
  assert.equal(movers[0].level, 'Healthy');
  assert.notEqual(movers[0].level, 'Check');
  const html = scannerRowsHtml('movers', [{ mint, symbol: 'UP', href: '/?mint=' + mint, level: 'Healthy', green: true }], Date.now() / 1000);
  assert.doesNotMatch(html, /—/);
  assert.match(html, /aria-label="no quote"/);
  assert.match(html, /aria-label="not listed"/);
  assert.match(html, /scan-rowline/);
  assert.match(html, /Healthy/);
  assert.equal(uiSupply('1500000000', 6), 1500);
  assert.equal(uiSupply('0', 6), null);
  assert.equal(uiSupply('nope', 6), null);
  assert.equal(uiSupply('1', 19), null);
  const figures = identityFigures({
    mint,
    identity: { source: 'GeckoTerminal', checkedAt: '2026-12-12T00:00:00.000Z', priceUsd: 0.2, pool: mint },
    supplyUi: uiSupply('1500000000', 6),
  });
  const fdv = figures.find(row => row.label === 'FDV');
  assert.equal(figures.some(row => row.label === 'Market cap'), false);
  assert.equal(fdv.value, formatCompactUsd(300));
  assert.match(fdv.api, /Solana mint supply/);
  assert.match(fdv.api, /GeckoTerminal price/);
  assert.match(fdv.credit, /Solana mint supply/);
  assert.match(fdv.credit, /GeckoTerminal/);
  const decimals = identityFigures({
    mint,
    identity: { source: 'CoinGecko', checkedAt: '2026-12-12T00:00:00.000Z', priceUsd: 2, pool: mint },
    supplyUi: uiSupply('123456789', 6),
  });
  assert.equal(decimals.find(row => row.label === 'FDV').value, formatCompactUsd(2 * 123.456789));
  assert.match(decimals.find(row => row.label === 'FDV').api, /CoinGecko price/);
  for (const supplyUi of [0, Number.NaN, null]) {
    const hidden = identityFigures({
      mint,
      identity: { source: 'CoinGecko', checkedAt: '2026-12-12T00:00:00.000Z', priceUsd: 0.2, pool: mint },
      supplyUi,
    });
    assert.equal(hidden.some(row => row.label === 'FDV'), false);
  }
  const nanPrice = identityFigures({
    mint,
    identity: { source: 'CoinGecko', checkedAt: '2026-12-12T00:00:00.000Z', priceUsd: Number.NaN, pool: mint },
    supplyUi: 1500,
  });
  assert.equal(nanPrice.some(row => row.label === 'FDV'), false);
});
