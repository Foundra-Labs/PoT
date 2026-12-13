import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { renderCaseHtml } from '../lib/proof/case-page.mjs';
import { sha256 } from '../lib/proof/store.mjs';
import { HOLDER_EXCLUSIONS, classifyOwner, compactSignaturePages, earliestSignature, fetchSupplySnapshot, pumpBondingCurve, supplyFromReads } from '../lib/proof/supply-read.mjs';

const mint = encode58(new Uint8Array(32).fill(3));
const ownerA = encode58(new Uint8Array(32).fill(4));
const ownerB = encode58(new Uint8Array(32).fill(5));
const burn = HOLDER_EXCLUSIONS.find(row => row.label === 'burn').address;
const pool = HOLDER_EXCLUSIONS.find(row => row.label === 'pumpswap').address;
const account = fill => encode58(new Uint8Array(32).fill(fill));
const signature = encode58(new Uint8Array(64).fill(9));

function token(owner, amount) {
  return { data: { parsed: { type: 'account', info: { owner, mint, tokenAmount: { amount } } } } };
}

function snapshot(extra = {}) {
  return {
    mintAccount: { context: { slot: 50 }, value: { data: { parsed: { type: 'mint', info: { supply: '1000', decimals: 6 } } } } },
    tokenSupply: { context: { slot: 50 }, value: { amount: '1000', decimals: 6 } },
    largest: { context: { slot: 51 }, value: [
      { address: account(8), amount: '100', decimals: 6 },
      { address: account(9), amount: '40', decimals: 6 },
      { address: account(10), amount: '25', decimals: 6 },
      { address: account(11), amount: '5', decimals: 6 },
    ] },
    owners: { context: { slot: 52 }, value: [token(ownerA, '100'), token(ownerA, '40'), token(burn, '25'), token(pool, '5')] },
    signatures: { pageSize: 2, complete: true, pages: [[{ signature: encode58(new Uint8Array(64).fill(8)), slot: 80 }], [{ signature, slot: 11 }]] },
    ...extra,
  };
}

test('holders group by owner and leave burn and program balances out', () => {
  const supply = supplyFromReads(mint, snapshot());
  const current = supply.windows.find(row => row.id === 'current-holdings');
  const observed = current.denominators.find(row => row.id === 'observed-holder-supply');
  assert.equal(observed.value, '170');
  assert.equal(observed.owners.length, 3);
  assert.equal(observed.owners.find(row => row.owner === ownerA).accounts.length, 2);
  assert.deepEqual(observed.owners.map(row => row.label).sort(), ['burn', 'pumpswap', 'unlabeled']);
  const excluding = current.denominators.find(row => row.id === 'excluding-program-owned');
  assert.equal(excluding.value, '140');
  assert.equal(current.coverage.programOwnedUnits, '30');
  assert.equal(current.coverage.resolvedOwners, 3);
  assert.equal(current.coverage.accountsExamined, 4);
  assert.equal(current.coverage.unresolvedUnits, '0');
  const mintSupply = current.denominators.find(row => row.id === 'mint-supply');
  assert.equal(mintSupply.value, '1000');
  assert.equal(mintSupply.method, 'getAccountInfo');
  assert.equal(mintSupply.contextSlot, 50);
  assert.equal(mintSupply.confirmingMethod, 'getTokenSupply');
  assert.equal(mintSupply.confirmingContextSlot, 50);
  assert.equal(current.denominators.find(row => row.id === 'circulating').value, null);
});

test('a missing owner stays unresolved and a short signature page is the creation slot', () => {
  const reads = snapshot();
  reads.owners.value[1] = null;
  const current = supplyFromReads(mint, reads).windows.find(row => row.id === 'current-holdings');
  const observed = current.denominators.find(row => row.id === 'observed-holder-supply');
  assert.equal(observed.value, '130');
  assert.equal(current.denominators.find(row => row.id === 'excluding-program-owned').value, '100');
  assert.equal(current.coverage.unresolvedUnits, '40');
  assert.equal(observed.owners.length, 3);
  const creation = supplyFromReads(mint, reads).windows.find(row => row.id === 'creation-slot');
  assert.equal(creation.anchor.signature, signature);
  assert.equal(creation.anchor.slot, 11);
  assert.equal(creation.anchor.method, 'getSignaturesForAddress');
  assert.equal(creation.denominators.every(row => row.value === null), true);
  const capped = snapshot({ signatures: { pageSize: 1, complete: false, pages: [[{ signature, slot: 11 }]] } });
  assert.equal(earliestSignature(capped.signatures.pages, 1), null);
  assert.equal(supplyFromReads(mint, capped).windows[0].anchor.status, 'unknown');
  assert.equal(supplyFromReads(mint, capped).windows[0].anchor.value, null);
});

test('a recorded snapshot never contains the endpoint or an api key', async () => {
  const secret = 'super-secret-api-key-value';
  const rpcUrl = 'https://mainnet.helius-rpc.com/?api-key=' + secret;
  const calls = [];
  const snapshot = await fetchSupplySnapshot(mint, {
    rpcUrl, gapMs: 0, pageSize: 1, maxPages: 2, sleep: async () => {},
    request: async (method) => {
      calls.push(method);
      if (method === 'getAccountInfo') return { context: { slot: 1 }, value: { data: { parsed: { type: 'mint', info: { supply: '1', decimals: 0 } } } } };
      if (method === 'getTokenSupply') return { context: { slot: 1 }, value: { amount: '1', decimals: 0 } };
      if (method === 'getTokenLargestAccounts') return { context: { slot: 1 }, value: [] };
      if (method === 'getTransactionsForAddress') return { context: { slot: 9 }, value: { data: [{ signature, slot: 4 }] } };
      if (method === 'getSignaturesForAddress') return [];
      throw new Error('unexpected ' + method);
    },
  });
  const body = JSON.stringify(snapshot);
  assert.equal(body.includes(secret), false);
  assert.equal(body.includes(rpcUrl), false);
  assert.equal(body.includes('api-key'), false);
  assert.equal(body.includes('helius'), false);
  assert.equal(snapshot.earliest.method, 'getTransactionsForAddress');
  assert.equal(snapshot.earliest.signature, signature);
  assert.equal(calls.includes('getSignaturesForAddress'), false);
  await assert.rejects(() => fetchSupplySnapshot(mint, { rpcUrl: 'http://mainnet.helius-rpc.com/?api-key=' + secret, sleep: async () => {}, request: async () => ({}) }), /https/);
});

test('disagreement between mint account and token supply leaves mint supply unknown', () => {
  const reads = snapshot();
  reads.tokenSupply.value.amount = '999';
  const current = supplyFromReads(mint, reads).windows.find(row => row.id === 'current-holdings');
  assert.equal(current.denominators.find(row => row.id === 'mint-supply').value, null);
  for (const id of ['opening-window', 'later-accumulation']) {
    assert.equal(supplyFromReads(mint, reads).windows.find(row => row.id === id).denominators.every(row => row.value === null), true);
  }
});

test('program ids label pools and bonding curves, and other owners stay unlabeled', () => {
  const curve = pumpBondingCurve(mint);
  assert.equal(classifyOwner(curve, '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', mint).label, 'pump-bonding-curve');
  assert.equal(classifyOwner(ownerA, 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', mint).label, 'pumpswap');
  assert.equal(classifyOwner(ownerA, '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', mint).label, 'raydium-amm');
  assert.equal(classifyOwner(ownerA, 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', mint).label, 'meteora-dlmm');
  assert.equal(classifyOwner(HOLDER_EXCLUSIONS[0].address, null, mint).label, 'burn');
  assert.equal(classifyOwner(ownerB, '11111111111111111111111111111111', mint).label, 'system-account');
  assert.equal(classifyOwner(ownerB, encode58(new Uint8Array(32).fill(12)), mint).label, 'unlabeled');
  const reads = snapshot();
  reads.largest.value.push({ address: account(12), amount: '7', decimals: 6 });
  reads.owners.value.push({ data: { parsed: { type: 'account', info: { owner: ownerB, mint, tokenAmount: { amount: '7' } } } } });
  reads.ownerPrograms = { addresses: [ownerB], value: [{ owner: '11111111111111111111111111111111' }] };
  const current = supplyFromReads(mint, reads).windows.find(row => row.id === 'current-holdings');
  assert.equal(current.denominators.find(row => row.id === 'excluding-program-owned').value, '147');
  assert.equal(current.denominators.find(row => row.id === 'observed-holder-supply').owners.find(row => row.owner === ownerB).label, 'system-account');
});

test('a compact signature fixture keeps only the final page and a hash of the omitted pages', async () => {
  const pages = [
    [{ signature: encode58(new Uint8Array(64).fill(2)), slot: 30 }],
    [{ signature: encode58(new Uint8Array(64).fill(3)), slot: 20 }],
    [{ signature, slot: 11 }],
  ];
  const compact = await compactSignaturePages(pages, 2);
  assert.equal(compact.complete, true);
  assert.equal(compact.signature, signature);
  assert.deepEqual(compact.lastPage, pages[2]);
  assert.equal(compact.omittedPagesSha256, await sha256(pages.slice(0, 2)));
  assert.equal(JSON.stringify(compact).includes(pages[0][0].signature), false);
  const windows = supplyFromReads(mint, { earliest: compact });
  assert.equal(windows.windows[0].anchor.slot, 11);
  const html = renderCaseHtml({
    id: 'abr', title: 'ABR', imageAlt: 'card', heading: 'ABR', lede: 'Sample text.',
    description: [{ text: 'Sample text.' }], headline: [{ text: 'Sample text.' }],
    packet: {
      packetVersion: 2, packetDigest: 'ab'.repeat(32), subject: { mint }, original: { status: 'unknown', digest: null },
      coverage: { slot: null, slotStart: null, slotEnd: null }, figures: [], supply: windows,
    },
  }, 'https://proofoftouch.com');
  assert.match(html, /pump-bonding-curve|unlabeled|system-account|All resolved owners|excluding labeled program-owned|Earliest signature/);
});

test('a matching token supply at another slot keeps both context slots', () => {
  const reads = snapshot();
  reads.tokenSupply.context.slot = 57;
  const mintSupply = supplyFromReads(mint, reads).windows.find(row => row.id === 'current-holdings').denominators.find(row => row.id === 'mint-supply');
  assert.equal(mintSupply.value, '1000');
  assert.equal(mintSupply.contextSlot, 50);
  assert.equal(mintSupply.confirmingMethod, 'getTokenSupply');
  assert.equal(mintSupply.confirmingContextSlot, 57);
  assert.equal(mintSupply.signature, null);
});
