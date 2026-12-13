import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { encode58 } from '../lib/proof/core.mjs';
import { coinGeckoBuyerHints } from '../lib/proof/coingecko-onchain.mjs';
import { EARLY_BUYER_LIMIT, FUNDING_WINDOW_SECONDS, MIN_FUND_LAMPORTS, assembleBuyers, buyerReasons, loadBuyerEvidence } from '../lib/proof/buyers-insiders.mjs';
import { healthVerdict } from '../lib/proof/token-health.mjs';

const mint = encode58(new Uint8Array(32).fill(8));
const pool = encode58(new Uint8Array(32).fill(1));
const vault = encode58(new Uint8Array(32).fill(3));
const creator = encode58(new Uint8Array(32).fill(2));
const buyerA = encode58(new Uint8Array(32).fill(4));
const buyerB = encode58(new Uint8Array(32).fill(5));
const supply = 10_000n;
const boughtA = 1_500n;
const boughtB = 500n;
const holdA = 400n;
const holdB = 0n;
const still = holdA + holdB;
const sold = (boughtA - holdA) + (boughtB - holdB);
const share = amount => (Number((amount * 10000n) / supply) / 100).toFixed(2) + '%';

function tokenTx({ signature, slot, blockTime, signer, ownerDeltas }) {
  const keys = [{ pubkey: signer, signer: true }];
  const before = [];
  const after = [];
  for (const row of ownerDeltas) {
    if (row.before != null) before.push({ mint, owner: row.owner, uiTokenAmount: { amount: String(row.before), decimals: 0 } });
    if (row.after != null) after.push({ mint, owner: row.owner, uiTokenAmount: { amount: String(row.after), decimals: 0 } });
  }
  return { signature, slot, blockTime, transaction: { signatures: [signature], message: { accountKeys: keys, instructions: [] } }, meta: { preTokenBalances: before, postTokenBalances: after } };
}

function evidence(patch = {}) {
  const buyTime = 1_700_000_000;
  const transactions = [
    tokenTx({ signature: 'create-sig', slot: 100, blockTime: buyTime - 60, signer: creator, ownerDeltas: [{ owner: creator, before: 0, after: supply }] }),
    tokenTx({ signature: 'sig-a', slot: 120, blockTime: buyTime, signer: buyerA, ownerDeltas: [{ owner: vault, before: supply, after: supply - boughtA }, { owner: buyerA, before: 0, after: boughtA }] }),
    tokenTx({ signature: 'sig-b', slot: 120, blockTime: buyTime + 1, signer: buyerB, ownerDeltas: [{ owner: vault, before: supply - boughtA, after: supply - boughtA - boughtB }, { owner: buyerB, before: 0, after: boughtB }] }),
  ];
  return assembleBuyers({
    mint, supply, creator, pool, poolSlot: 100, poolSignature: 'create-sig', transactions,
    balances: { ok: true, byWallet: { [buyerA]: String(holdA), [buyerB]: String(holdB) } },
    fundingRows: [
      { wallet: buyerA, funder: creator, signature: 'fund-a', slot: 110, blockTime: buyTime - 60, lamports: MIN_FUND_LAMPORTS },
      { wallet: buyerB, funder: creator, signature: 'fund-b', slot: 111, blockTime: buyTime - FUNDING_WINDOW_SECONDS - 1, lamports: MIN_FUND_LAMPORTS },
      { wallet: buyerA, funder: creator, signature: 'dust', slot: 112, blockTime: buyTime - 10, lamports: MIN_FUND_LAMPORTS - 1 },
    ],
    coinGecko: { tradeSignatures: ['sig-a'], holderAddresses: [buyerA], holderPercents: { [buyerA]: '99.9' } },
    ...patch,
  });
}

test('bundle, funding, and held-versus-sold figures come from the fixture amounts', () => {
  const reasons = buyerReasons(evidence());
  const bundle = reasons.find(row => row.text.includes('same slot'));
  assert.equal(bundle.severity, 'caution');
  assert.match(bundle.text, /^2 wallets bought in the same slot/);
  assert.match(bundle.text, new RegExp(share(still).replace('.', '\\.')));
  assert.match(bundle.text, new RegExp(share(sold).replace('.', '\\.')));
  assert.equal(bundle.slot, 120);
  assert.equal(bundle.signature, 'sig-a');
  assert.equal(bundle.href, 'https://solscan.io/tx/sig-a');
  const funded = reasons.find(row => row.text.includes('funded by the creator'));
  assert.match(funded.text, /^1 early buyer was funded by the creator within 30 minutes/);
  assert.equal(funded.signature, 'fund-a');
  assert.equal(funded.slot, 110);
  assert.equal(funded.account, creator);
  const cohort = reasons.find(row => row.text.startsWith('Early buyers still hold'));
  assert.equal(cohort.text, 'Early buyers still hold ' + share(still) + ' of supply and have sold ' + share(sold) + '.');
  assert.equal(JSON.stringify(reasons).includes('99.9'), false);
  assert.match(reasons.find(row => row.text.startsWith('CoinGecko')).text, /on-chain token changes/);
  assert.equal(reasons.every(row => !row.text.includes('\n') && row.slot != null && row.href), true);
  assert.equal(EARLY_BUYER_LIMIT, 8);
  const dustSupply = 1_000_000_000n;
  const dust = buyerReasons(assembleBuyers({
    mint, supply: dustSupply, creator, pool, poolSlot: 100, poolSignature: 'create-sig',
    transactions: [
      tokenTx({ signature: 'sig-a', slot: 120, blockTime: 1_700_000_000, signer: buyerA, ownerDeltas: [{ owner: vault, before: dustSupply, after: dustSupply - 1n }, { owner: buyerA, before: 0, after: 1 }] }),
      tokenTx({ signature: 'sig-b', slot: 120, blockTime: 1_700_000_001, signer: buyerB, ownerDeltas: [{ owner: vault, before: dustSupply - 1n, after: dustSupply - 2n }, { owner: buyerB, before: 0, after: 1 }] }),
    ],
    balances: { ok: true, byWallet: { [buyerA]: '0', [buyerB]: '0' } },
    fundingRows: [],
  }));
  const dustLine = dust.find(row => row.text.includes('same slot'));
  assert.match(dustLine.text, /under 0\.01% of supply/);
  assert.equal(dustLine.text.includes('0.00%'), false);
  assert.equal(Number((2n * 10000n) / dustSupply), 0);
});

test('a mint with no send, a late funder, and a failed balance read do not invent a share', () => {
  const onlyMint = assembleBuyers({
    mint, supply, creator, pool, poolSlot: 100, poolSignature: 'create-sig',
    transactions: [tokenTx({ signature: 'create-sig', slot: 100, blockTime: 10, signer: creator, ownerDeltas: [{ owner: creator, before: 0, after: supply }] })],
  });
  assert.equal(onlyMint.wallets.length, 0);
  assert.match(buyerReasons(onlyMint)[0].text, /No buy was found/);
  const unread = buyerReasons({ ...evidence(), balances: { ok: false, read: 'getTokenAccountsByOwner' } });
  assert.equal(unread.some(row => /\d+\.\d\d%/.test(row.text)), false);
  assert.match(unread.find(row => row.severity === 'failed').text, /Early-buyer balances read failed \(getTokenAccountsByOwner\)/);
  const verdict = healthVerdict({
    mint,
    mintAccount: { ok: true, slot: 90, mintAuthority: null, freezeAuthority: null, extensions: [] },
    holders: { ok: true, slot: 91, supply: '1000', excluded: [], included: [{ owner: buyerA, amount: '100' }] },
    liquidity: { ok: true, amount: '$80,000', pool, lpAccount: vault, lpStatus: 'burned', slot: 92 },
    creator: { ok: true, wallet: creator, holding: '100 raw units', sold: false, slot: 93 },
    age: { ok: true, signature: 'sig', slot: 10, ageSeconds: 3 * 86400 },
    buyers: { ok: false, check: 'Early buyers', read: 'getTransaction' },
  });
  assert.equal(verdict.level, 'Healthy');
  assert.match(verdict.reasons.find(row => row.severity === 'failed').text, /Not read: Early buyers/);
  assert.equal(verdict.reasons.some(row => row.severity === 'avoid'), false);
});

test('a token with one early buyer and no shared funding stays informational', () => {
  const buyTime = 1_700_000_000;
  const bought = 100n;
  const view = assembleBuyers({
    mint, supply, creator, pool, poolSlot: 100, poolSignature: 'create-sig',
    transactions: [tokenTx({ signature: 'sig-one', slot: 130, blockTime: buyTime, signer: buyerA, ownerDeltas: [{ owner: vault, before: supply, after: supply - bought }, { owner: buyerA, before: 0, after: bought }] })],
    balances: { ok: true, byWallet: { [buyerA]: '0' } },
    fundingRows: [],
  });
  const reasons = buyerReasons(view);
  assert.match(reasons[0].text, /^1 buyer was found/);
  assert.match(reasons.find(row => row.severity === 'info' && row.text.includes('same-slot')).text, /No same-slot buy/);
  assert.match(reasons.find(row => row.text.includes('shared funder')).text, /No early buyer was funded by the creator or a shared funder/);
  assert.equal(reasons.find(row => row.text.startsWith('Early buyers')).text, 'Early buyers have since sold everything.');
  assert.equal(reasons.some(row => row.text.includes('0.00%')), false);
  assert.equal(BigInt(view.wallets[0].rawAmount) > BigInt(view.balances.byWallet[buyerA]), true);
  const page = readFileSync(new URL('../components/token-health.tsx', import.meta.url), 'utf8');
  assert.equal(page.includes('<table'), false);
  assert.match(page, /health-severity/);
  assert.match(page, /Show all /);
  assert.match(page, /passed<\/p>/);
  assert.match(page, /slot /);
});

test('the loader traces each published share to the parsed transaction and token account', async () => {
  const buyTime = 1_700_000_000;
  const transactions = {
    'create-sig': tokenTx({ signature: 'create-sig', slot: 100, blockTime: buyTime - 60, signer: creator, ownerDeltas: [] }),
    'sig-a': tokenTx({ signature: 'sig-a', slot: 120, blockTime: buyTime, signer: buyerA, ownerDeltas: [{ owner: vault, before: String(supply), after: String(supply - boughtA) }, { owner: buyerA, before: '0', after: String(boughtA) }] }),
    'sig-b': tokenTx({ signature: 'sig-b', slot: 120, blockTime: buyTime + 1, signer: buyerB, ownerDeltas: [{ owner: vault, before: String(supply - boughtA), after: String(supply - boughtA - boughtB) }, { owner: buyerB, before: '0', after: String(boughtB) }] }),
    'fund-a': { signature: 'fund-a', slot: 110, blockTime: buyTime - 30, transaction: { signatures: ['fund-a'], message: { accountKeys: [], instructions: [{ program: 'system', parsed: { type: 'transfer', info: { source: creator, destination: buyerA, lamports: MIN_FUND_LAMPORTS } } }] } }, meta: {} },
  };
  const read = async (method, params) => {
    if (method === 'getTransaction') return transactions[params[0]];
    if (method === 'getSignaturesForAddress' && params[0] === buyerA) return [{ signature: 'fund-a', slot: 110, blockTime: buyTime - 30 }];
    if (method === 'getSignaturesForAddress') return [];
    if (method === 'getTokenAccountsByOwner') {
      const amount = params[0] === buyerA ? holdA : holdB;
      return { value: [{ account: { data: { parsed: { info: { tokenAmount: { amount: String(amount), uiAmount: 99.9 } } } } } }] };
    }
    throw new Error(method);
  };
  const loaded = await loadBuyerEvidence({
    mint, supply, creator, pool, read,
    readIndexed: async () => ({ data: [transactions['create-sig'], transactions['sig-a'], transactions['sig-b']] }),
    hints: coinGeckoBuyerHints(
      { data: { attributes: { holders: [{ address: buyerA, percentage: '99.9' }, { address: 'sell-only' }] } } },
      { data: [{ attributes: { kind: 'buy', tx_hash: 'sig-a' } }, { attributes: { kind: 'sell', tx_hash: 'ignore-me' } }] },
    ),
  });
  assert.equal(loaded.wallets.find(row => row.wallet === buyerA).rawAmount, String(boughtA));
  const reasons = buyerReasons(loaded);
  const cohort = reasons.find(row => row.text.startsWith('Early buyers'));
  assert.equal(cohort.text.includes(share(still)) && cohort.text.includes(share(sold)), true);
  assert.equal(JSON.stringify(reasons).includes('99.9'), false);
  assert.equal(reasons.find(row => row.text.includes('funded by the creator')).signature, 'fund-a');
  assert.deepEqual(loaded.coinGecko.tradeSignatures, ['sig-a']);
});
