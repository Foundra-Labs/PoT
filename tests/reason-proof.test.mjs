import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { healthVerdict } from '../lib/proof/token-health.mjs';
import { plainReading, readingFacts } from '../lib/proof/scanner-summary.mjs';
import { reasonIsProven, withProof } from '../lib/proof/reason-proof.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const wallet = 'So11111111111111111111111111111111111111112';
const pool = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const href = 'https://solscan.io/token/' + mint;

function everyReason(rows, label) {
  assert.ok(rows.length > 0, label);
  for (const row of rows) {
    assert.equal(reasonIsProven(withProof(row)), true, label + ' ' + (row.title || row.text));
    const proven = withProof(row);
    if (proven.proof === 'third-party') {
      assert.equal(proven.href, null);
      assert.match(proven.thirdParty, /RugCheck|CoinGecko|GeckoTerminal|PumpData|GoPlus|DexScreener/);
    } else {
      assert.match(proven.href, /^https:\/\/solscan\.io\/(?:tx|account|token)\//);
      assert.equal(proven.thirdParty, '');
    }
  }
}

test('every verdict reason is an evidence link or a third-party label', () => {
  const chain = plainReading(readingFacts({
    facts: [
      { title: 'Mint authority is active', alert: true, href: 'https://solscan.io/account/' + wallet },
      { title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint },
    ],
    lp: { status: 'withdrawable', reason: 'LP is withdrawable', href: 'https://solscan.io/account/' + pool },
  }));
  everyReason(chain.reasons, 'plain');
  const rug = plainReading([
    { title: 'Mint authority is active', alert: true, href: 'https://solscan.io/account/' + wallet },
    { title: 'RugCheck reported a mutable metadata flag', alert: true, source: 'RugCheck', href: 'https://rugcheck.xyz/tokens/' + mint },
  ]);
  everyReason(rug.reasons, 'rug');
  const flagged = rug.reasons.find(row => row.thirdParty === 'RugCheck');
  assert.ok(flagged);
  assert.equal(flagged.href, null);
  assert.equal(flagged.proof, 'third-party');
  assert.equal(rug.headline, 'Some concerns');
  const onlyRug = plainReading([{ title: 'RugCheck reported a flag', alert: true, href: 'https://rugcheck.xyz/tokens/' + mint }]);
  assert.equal(onlyRug.headline, 'Not enough evidence');
  assert.notEqual(onlyRug.headline, 'No major flags found in checked evidence');
  assert.notEqual(onlyRug.heroFigure.tone, 'safe');
  assert.notEqual(onlyRug.heroFigure.sentence, 'Nothing concerning in what we checked');
  assert.equal(onlyRug.reasons[0].proof, 'third-party');
  assert.equal(onlyRug.reasons[0].href, null);

  const verdict = healthVerdict({
    mint,
    mintAccount: { ok: true, slot: 10, supply: '1000', mintAuthority: wallet, freezeAuthority: null, extensions: [] },
    holders: { ok: true, slot: 10, supply: '1000', included: [{ owner: wallet, amount: '600' }], excluded: [] },
    liquidity: { ok: true, amount: '$12', pool, usd: 12, lpStatus: 'held', lpAccount: wallet },
    scope: ['mint', 'holders', 'liquidity'],
  });
  everyReason(verdict.reasons, 'health');
  const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const gecko = healthVerdict({
    mint: usdc,
    scope: ['mint', 'holders'],
    mintAccount: { ok: true, slot: 9, mintAuthority: wallet, freezeAuthority: null, extensions: [] },
    coinGeckoHolders: 'Rank 1 holds 40%.',
    holders: { ok: false, read: 'getTokenLargestAccounts' },
  });
  const named = gecko.reasons.find(row => row.text.includes('CoinGecko'));
  assert.equal(withProof(named).proof, 'third-party');
  assert.equal(withProof(named).thirdParty, 'CoinGecko');
  assert.equal(withProof(named).href, null);

  const card = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
  assert.match(card, /third-party · \{reason\.thirdParty\}/);
  assert.match(card, /reason\.href \? <a className="pot-link"/);
});
