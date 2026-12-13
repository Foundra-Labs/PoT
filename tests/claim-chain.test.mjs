import assert from 'node:assert/strict';
import test from 'node:test';
import { chainFromEvidence, claimsForMint, classifyClaims, compareClaims } from '../lib/proof/claim-chain.mjs';
import { shillTiming } from '../lib/proof/shill-timing.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const href = 'https://solscan.io/account/' + mint;
const creator = 'So11111111111111111111111111111111111111112';
const sale = '5'.repeat(88);
const post = claims => ({ url: 'https://x.com/i/web/status/100000000000000001', claims });

test('claim labels stay on the known set and ignore surrounding hype', () => {
  assert.deepEqual(classifyClaims('LFG the LP burned, mint revoked, dev didn\'t sell, no team wallets').map(row => row.id),
    ['lp-burned', 'mint-revoked', 'dev-held', 'no-team']);
  assert.deepEqual(classifyClaims('probably a scam, team is dumping'), []);
  for (const line of ['LP not burned yet', 'is the LP burned?', 'burn the LP pls', 'mint authority NOT revoked',
    "LP wasn't burned", 'LP wasn’t burned', 'LP isnt burned', "Mint isn't renounced", "mint authority hasn't been revoked",
    'No LP burned', 'LP burned (not really)', 'LP burned no', 'LP burned, not']) {
    assert.deepEqual(classifyClaims(line), [], line);
  }
  assert.deepEqual(classifyClaims('dev never sold').map(row => row.id), ['dev-held']);
  assert.deepEqual(classifyClaims("dev won't sell").map(row => row.id), ['dev-held']);
  assert.deepEqual(classifyClaims('dev will never sell lol').map(row => row.id), ['dev-held']);
  assert.deepEqual(classifyClaims('LP burned ✅').map(row => row.id), ['lp-burned']);
  assert.deepEqual(classifyClaims('LP is burned, dev holds 0').map(row => row.id), ['lp-burned']);
  for (const line of ['LP burned - not', 'LP burned; no', 'LP burned… jk not', 'LP burned... jk not', 'LP burned lol jk', 'LP burned (jk)', '(jk)']) {
    assert.deepEqual(classifyClaims(line), [], line);
  }
  assert.deepEqual(classifyClaims('not rugging'), []);
  assert.deepEqual(classifyClaims('LP burned, not rugging').map(row => row.id), ['lp-burned']);
  assert.deepEqual(classifyClaims('LP burned $JK').map(row => row.id), ['lp-burned']);
  const other = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  assert.deepEqual(claimsForMint('LP burned. See ' + mint, mint), []);
  assert.deepEqual(claimsForMint('LP burned ' + mint, mint).map(row => row.id), ['lp-burned']);
  assert.deepEqual(claimsForMint('LP burned for ' + other + '... ' + mint + ' is new', mint), []);
  assert.deepEqual(claimsForMint('LP burned for ' + other + '… ' + mint + ' is new', mint), []);
  assert.deepEqual(claimsForMint('LP burned ' + mint + '... jk not', mint), []);
  assert.deepEqual(claimsForMint('LP burned ' + mint + ' jk', mint), []);
  assert.deepEqual(claimsForMint('LP burned ' + mint + ' $JK', mint).map(row => row.id), ['lp-burned']);
  assert.deepEqual(claimsForMint('$JK LP burned ' + mint, mint).map(row => row.id), ['lp-burned']);
  assert.deepEqual(claimsForMint('LP burned ' + mint + '. Later the chart moved. just kidding', mint).map(row => row.id), ['lp-burned']);
});

test('each claim is paired with the observation this check actually recorded', () => {
  const burned = compareClaims([post([{ id: 'lp-burned' }])], chainFromEvidence({
    lp: { status: 'burned', reason: 'held by the incinerator', href },
  }));
  assert.equal(burned[0].claim, 'LP burned');
  assert.match(burned[0].chain, /incinerator/);
  assert.equal(burned[0].evidenceHref, href);
  assert.match(burned[0].chain + burned[0].claim, /^(?!.*(?:scam|liar|fake))/);

  const active = compareClaims([post([{ id: 'mint-revoked' }])], chainFromEvidence({
    facts: [{ id: 'mint-authority', title: 'Mint authority is active', href }],
  }));
  assert.match(active[0].chain, /still has a mint authority/);

  const absent = compareClaims([post([{ id: 'mint-revoked' }])], chainFromEvidence({
    facts: [{ id: 'no-mint-freeze', title: 'No mint or freeze authority is set', href }],
  }));
  assert.match(absent[0].chain, /no mint authority/);

  const sold = compareClaims([post([{ id: 'dev-held' }])], chainFromEvidence({
    receipt: { kind: 'receipt', creator, launch: { signature: sale }, buyers: [{ wallet: creator, laterSale: { signature: sale } }] },
  }));
  assert.match(sold[0].chain, /later sale by the mint-creation fee payer/);
  assert.equal(sold[0].evidenceHref, 'https://solscan.io/tx/' + sale);

  const held = compareClaims([post([{ id: 'dev-held' }])], chainFromEvidence({
    receipt: { kind: 'receipt', creator, launch: { signature: sale }, buyers: [{ wallet: creator, laterSale: null }] },
  }));
  assert.equal(held[0].claim, 'Dev sell claim');
  assert.match(held[0].chain, /No later sale/);
  assert.doesNotMatch(held[0].chain, /will never|won't|promise/);
  const unsampled = compareClaims([post([{ id: 'dev-held' }])], chainFromEvidence({
    receipt: { kind: 'receipt', creator, launch: { signature: sale }, buyers: [{ wallet: mint, laterSale: null }] },
  }));
  assert.equal(unsampled[0].chain, 'creator sales not sampled');

  const team = compareClaims([post([{ id: 'no-team' }])], chainFromEvidence({
    facts: [{ id: 'holder-top', title: 'Top 10 token accounts hold 75.00% of mint supply', href }],
  }));
  assert.equal(team[0].chain, 'This check does not label team wallets.');
  assert.equal(team[0].evidenceHref, href);

  const missing = compareClaims([post([{ id: 'lp-burned' }, { id: 'mint-revoked' }, { id: 'dev-held' }])], chainFromEvidence({}));
  assert.deepEqual(missing.map(row => row.chain), ['source unavailable', 'source unavailable', 'source unavailable']);
});

test('shill timing uses the post clock and the sampled buy clocks', () => {
  const buyers = [
    { wallet: creator, buy: { signature: sale, time: '2026-12-03T00:00:00.000Z' } },
    { wallet: mint, buy: { signature: '6'.repeat(88), time: '2026-12-03T00:00:20.000Z' } },
  ];
  const after = shillTiming({ url: 'https://x.com/i/web/status/100000000000000002', createdAt: '2026-12-03T00:00:40.000Z' }, buyers);
  assert.equal(after.line, 'posted 40s after these 2 wallets bought');
  assert.equal(after.buys.length, 2);
  assert.equal(after.buys[0].href, 'https://solscan.io/tx/' + sale);
  const before = shillTiming({ url: 'https://x.com/i/web/status/100000000000000003', createdAt: '2026-12-03T00:00:00.000Z' }, [
    { wallet: creator, buy: { signature: sale, time: '2026-12-03T00:00:40.000Z' } },
  ]);
  assert.equal(before.line, 'posted 40s before the first sampled buy');
  const later = shillTiming({ url: 'https://x.com/i/web/status/100000000000000004', createdAt: '2026-12-03T02:14:00.000Z' }, [
    { wallet: creator, buy: { signature: sale, time: '2026-12-03T00:00:00.000Z' } },
  ]);
  assert.equal(later.line, 'posted 2h 14m after these 1 wallet bought');
  assert.equal(shillTiming({ url: 'https://x.com/i/web/status/1', createdAt: '2026-12-03T00:00:00.000Z' }, [{ wallet: creator, buy: { signature: sale } }]), null);
});
