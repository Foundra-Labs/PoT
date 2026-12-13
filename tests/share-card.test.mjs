import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { FOUNDRA_MARK_PNG } from '../lib/proof/foundra-mark.mjs';
import { mintShareLines, noteNoPool, noPoolBlocked, NO_POOL_MS, renderMintShareCard, shareCardCacheControl, shareCardLines } from '../lib/proof/share-card.mjs';
import { readPoolLp } from '../lib/proof/mint-market-snapshot.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const receiptId = 'cd'.repeat(32);

test('the share card uses the real logo file and only the reading text', () => {
  const file = readFileSync(new URL('../public/foundra-mark.png', import.meta.url));
  assert.equal(Buffer.from(FOUNDRA_MARK_PNG, 'base64').equals(file), true);
  const facts = [
    { id: 'mint-authority', title: 'Mint authority is active', href: 'https://solscan.io/account/' + mint, alert: true },
    { id: 'holder-top', title: 'Top 3 token accounts hold 10.00% of mint supply', href: 'https://solscan.io/token/' + mint + '#holders', alert: false },
  ];
  const lines = shareCardLines({
    headline: 'Some concerns',
    reasons: facts.map(fact => fact.title),
    receiptId,
  });
  assert.match(lines.join('\n'), /SOME CONCERNS/);
  assert.match(lines.join('\n'), /RECEIPT/);
  assert.match(lines.join('\n'), new RegExp(receiptId.slice(0, 16).toUpperCase()));
  assert.equal(lines.some(line => /[^A-Z0-9 .:%-]/.test(line)), false);
  const percent = mintShareLines({
    facts: [{ title: 'Top 3 token accounts hold 10.00% of mint supply', alert: true, href: 'https://solscan.io/token/' + mint + '#holders' }],
    receiptId,
  });
  assert.match(percent.join('\n'), /10\.00%/);
  assert.equal(renderMintShareCard({
    facts: [{ title: 'Top 3 token accounts hold 10.00% of mint supply', alert: true, href: 'https://solscan.io/token/' + mint + '#holders' }],
  })[0], 137);
  const png = renderMintShareCard({ facts, receiptId });
  assert.equal(png[0], 137);
  assert.equal(png[1], 80);
  assert.equal(png.length > 1000, true);
  const missed = renderMintShareCard({ facts: null, unavailable: true });
  assert.match(shareCardLines({ headline: 'Not enough evidence', reasons: [], unavailable: true }).join('\n'), /SOURCE UNAVAILABLE/);
  assert.equal(missed[0], 137);
  const unverified = mintShareLines({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }],
    lp: { status: 'not-verified', reason: 'LP mint supply is not fully held by the incinerator.', href: 'https://solscan.io/account/' + mint },
    lpChecked: true,
  });
  assert.match(unverified.join('\n'), /NOT ENOUGH EVIDENCE/);
  assert.equal(unverified.join('\n').includes('NO MAJOR FLAGS'), false);
  assert.equal(unverified.some(line => line.includes('SOURCE UNAVAILABLE')), false);
  assert.equal(unverified.some(line => line.includes('LP NOT CHECKED')), true);
  const unchecked = mintShareLines({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }],
  });
  assert.equal(unchecked.join('\n').includes('NO MAJOR FLAGS'), false);
  assert.equal(unchecked.join('\n').includes('SOME CONCERNS'), false);
  assert.match(unchecked.join('\n'), /LP NOT CHECKED/);
  const failedLp = mintShareLines({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }],
    lp: { status: 'not-verified', unavailable: 'source unavailable', reason: 'The LP mint account could not be read.' },
  });
  assert.match(failedLp.join('\n'), /LP NOT CHECKED/);
  assert.equal(failedLp.join('\n').includes('NO MAJOR FLAGS'), false);
  assert.equal(shareCardCacheControl(true), 'no-store');
  const pools = new Map();
  noteNoPool(pools, mint, 1_000);
  assert.equal(noPoolBlocked(pools, mint, 1_000 + NO_POOL_MS - 1), true);
  assert.equal(noPoolBlocked(pools, mint, 1_000 + NO_POOL_MS), false);
  const capped = new Map();
  noteNoPool(capped, 'a', 1, NO_POOL_MS, 2);
  noteNoPool(capped, 'b', 1, NO_POOL_MS, 2);
  noteNoPool(capped, 'c', 1, NO_POOL_MS, 2);
  assert.equal(capped.has('a'), false);
  assert.equal(capped.size, 2);
  const withdrawn = mintShareLines({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }],
    lp: { status: 'withdrawn', reason: 'Liquidity withdrawn. The LP supply is gone and the pool reserve and both vaults are empty.', href: 'https://solscan.io/account/' + mint },
  });
  assert.equal(withdrawn.join('\n').includes('NO MAJOR FLAGS'), false);
  assert.match(withdrawn.join('\n'), /SOME CONCERNS|HIGH CONCERN/);
  assert.equal(shareCardCacheControl(false), 'public, max-age=300, s-maxage=300');
  assert.equal(shareCardCacheControl(false).includes('stale-while-revalidate'), false);
  assert.equal(shareCardCacheControl(true), 'no-store');
});

test('an unread PumpSwap vault does not count as a checked LP', async () => {
  const santa = JSON.parse(readFileSync(new URL('./fixtures/lp-santa-pool.json', import.meta.url), 'utf8'));
  const lp = await readPoolLp(santa.pool, async (method, params) => {
    if (method === 'getAccountInfo' && params[0] === santa.pool) return { context: { slot: santa.slot }, value: { owner: santa.owner, data: [santa.data, 'base64'] } };
    if (method === 'getAccountInfo') return { context: { slot: santa.lpMintSlot }, value: { data: { parsed: { type: 'mint', info: { supply: '0' } } } } };
    if (method === 'getMultipleAccounts') return { value: [null, null] };
    throw new Error(method);
  });
  assert.equal(lp.unavailable, 'source unavailable');
  const lines = mintShareLines({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }],
    lp,
  });
  assert.match(lines.join('\n'), /LP NOT CHECKED/);
  assert.equal(lines.join('\n').includes('NO MAJOR FLAGS'), false);
});
