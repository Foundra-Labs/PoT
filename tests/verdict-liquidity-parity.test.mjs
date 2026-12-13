import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fetchMintMarket, readPoolLp, selectMintMarket } from '../lib/proof/mint-market-snapshot.mjs';
import { readingFacts, plainReading } from '../lib/proof/scanner-summary.mjs';
import { alignVerdict, safetyCells } from '../lib/proof/token-page.mjs';
import { buildVerdictReceipt } from '../lib/proof/verdict-receipt.mjs';

const mint = '3yEaiiDXzAsvSkEpoksMH6UPMhoMym1bwDTfqyd4pump';
const at = Date.UTC(2026, 11, 3);
const load = name => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
const clmm = load('lp-clmm-pool.json');
const cpmm = load('lp-cpmm-pool.json');
const SOL = 'So11111111111111111111111111111111111111112';
const gecko = (address, liquidity) => ({
  relationships: { base_token: { data: { id: 'solana_' + mint } }, quote_token: { data: { id: 'solana_' + SOL } } },
  attributes: { address, reserve_in_usd: liquidity, base_token_price_usd: '0.2', volume_usd: { h24: '1000' } },
});
const href = 'https://solscan.io/account/' + mint;
const holder = { title: 'Top 10 token accounts hold 80.00% of mint supply', alert: true, href, source: 'Solana token holders', slot: 4 };

function verdict(lp) {
  const facts = [holder];
  const inputs = readingFacts({ facts, lp });
  const reading = plainReading(inputs);
  const cells = safetyCells({ facts, lp, checked: true, recent: false });
  const aligned = alignVerdict(reading.headline, cells, lp);
  const receipt = buildVerdictReceipt({ mint, facts, lp, checkedAt: '2026-12-03T00:00:00.000Z' });
  return { reading, aligned, receipt };
}

test('the LP wallet share cites both accounts and keeps the same percentage on the receipt', () => {
  const poolHref = 'https://solscan.io/account/' + cpmm.pool;
  const reason = 'One wallet holds 29.03% of this pool’s LP shares.';
  const { reading, receipt } = verdict({ status: 'withdrawable', href, poolHref, reason,
    ladder: { walletCount: 1, burned: '70.97', locked: '0', wallets: '29.03', largest: '29.03' } });
  assert.deepEqual(reading.reasons.find(row => row.title === reason).links, [href, poolHref]);
  assert.equal(reading.heroFigure.value, '29.03');
  assert.equal(receipt.figure, reading.heroFigure.value);
  assert.equal(receipt.checks.find(row => row.id === 'lp').title, reason);
});

test('a trending pool pin cannot change the pool, LP, or verdict shared by home, /t/, and the receipt', async () => {
  const body = { data: [gecko(cpmm.pool, '1200'), gecko(clmm.pool, '900000')] };
  const pinned = selectMintMarket(body, mint, 'GeckoTerminal', cpmm.pool);
  const open = selectMintMarket(body, mint, 'GeckoTerminal');
  assert.equal(pinned.pool, cpmm.pool);
  assert.equal(open.pool, clmm.pool);
  const fetched = await fetchMintMarket(mint, async url => {
    return Response.json(String(url).includes('dexscreener') ? [] : body);
  }, () => at, { pool: cpmm.pool, sleep: async () => {} });
  assert.equal(fetched.kind, 'market');
  assert.equal(fetched.pool, clmm.pool);
  const nft = await readPoolLp(fetched.pool, async () => ({
    context: { slot: clmm.slot }, value: { owner: clmm.owner, data: [clmm.data, 'base64'] },
  }));
  assert.equal(nft.status, 'not-verified');
  assert.equal(nft.reason, 'Liquidity positions are NFTs; not checked');
  const canonical = verdict(nft);
  assert.equal(canonical.aligned.headline, 'Some concerns');
  assert.equal(canonical.receipt.headline, canonical.aligned.headline);
  assert.equal(JSON.stringify(canonical.receipt).includes('100% of the LP can be withdrawn'), false);
  assert.match(JSON.stringify(canonical.receipt), /Concentrated-liquidity pool \(NFT positions\)/);
  const withdrawable = {
    status: 'withdrawable', reason: 'Held by wallets.', href: 'https://solscan.io/account/' + cpmm.pool, slot: 4,
    ladder: { burned: '0', locked: '0', wallets: '100', largest: '40' },
  };
  const pinnedVerdict = verdict(withdrawable);
  assert.equal(pinnedVerdict.aligned.headline, 'High concern');
  assert.equal(pinnedVerdict.reading.heroFigure.title, withdrawable.reason);
  assert.equal(pinnedVerdict.reading.heroFigure.value, null);
  assert.equal(pinnedVerdict.receipt.figure, null);
  assert.equal(pinnedVerdict.receipt.headline, pinnedVerdict.aligned.headline);
  const home = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  assert.equal(home.includes('pool={selected?.pool}'), false);
  const route = readFileSync(new URL('../app/api/mint-market-snapshot/route.ts', import.meta.url), 'utf8');
  assert.equal(route.includes("mint + ':' + pool"), false);
});
