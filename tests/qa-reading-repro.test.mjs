import assert from 'node:assert/strict';
import test from 'node:test';
import { plainReading } from '../lib/proof/scanner-summary.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const clear = 'No major flags found in checked evidence';
const nothing = 'Nothing concerning in what we checked';

function notGreen(reading, label) {
  assert.notEqual(reading.headline, clear, label);
  assert.notEqual(reading.heroFigure.tone, 'safe', label);
  assert.notEqual(reading.heroFigure.sentence, nothing, label);
}

test('a RugCheck-only flag is not an all-clear', () => {
  const onlyRug = plainReading([{ title: 'RugCheck reported a flag', alert: true, href: 'https://rugcheck.xyz/tokens/' + mint }]);
  notGreen(onlyRug, 'onlyRugAlert');
  assert.equal(onlyRug.headline, 'Not enough evidence');
  assert.equal(onlyRug.reasons[0].proof, 'third-party');
  assert.equal(onlyRug.reasons[0].thirdParty, 'RugCheck');
});

test('RugCheck danger beside a failed mint read is not an all-clear', () => {
  const mixed = plainReading([
    { title: 'Mint account read failed', level: 'unknown', href: 'https://solscan.io/token/' + mint },
    { title: 'RugCheck: Danger - top holder owns 90%', alert: true, source: 'RugCheck', href: 'https://rugcheck.xyz/tokens/' + mint },
  ]);
  notGreen(mixed, 'rugDangerPlusUnknownChain');
  assert.equal(mixed.reasons.some(row => row.proof === 'third-party' && row.thirdParty === 'RugCheck'), true);
});

test('a clean verdict keeps an on-chain reason beside RugCheck danger', () => {
  const account = 'https://solscan.io/account/' + mint;
  const clean = plainReading([
    { title: 'No mint or freeze authority is set', alert: false, href: account },
    { title: 'RugCheck: Danger - top holder owns 90%', alert: true, source: 'RugCheck', href: 'https://rugcheck.xyz/tokens/' + mint },
    { title: 'RugCheck flag A', source: 'RugCheck' },
    { title: 'GoPlus flag B', source: 'GoPlus' },
  ]);
  assert.equal(clean.headline, clear);
  assert.equal(clean.reasons.some(row => row.proof !== 'third-party' && row.title === 'No mint or freeze authority is set'), true);
  const low = plainReading([
    { title: 'Mint authority is active', alert: true, href: account },
    { title: 'RugCheck: Danger - top holder owns 90%', alert: true, source: 'RugCheck', href: 'https://rugcheck.xyz/tokens/' + mint },
    { title: 'GoPlus flag B', source: 'GoPlus' },
    { title: 'CoinGecko holders: top 10 hold 30%', source: 'CoinGecko' },
  ]);
  assert.equal(low.headline, 'Some concerns');
  assert.equal(low.reasons.some(row => row.proof !== 'third-party' && row.title === 'Mint authority is active'), true);
});

test('a high-concern reading keeps an on-chain reason when third-party rows are present', () => {
  const crowd = plainReading([
    { title: 'Mint authority is active', alert: true, href: 'https://solscan.io/account/' + mint },
    { title: 'Freeze authority is active', alert: true, href: 'https://solscan.io/account/' + mint },
    { title: 'RugCheck flag A', source: 'RugCheck' },
    { title: 'GoPlus flag B', source: 'GoPlus' },
    { title: 'CoinGecko holders: top 10 hold 30%', source: 'CoinGecko' },
  ]);
  assert.equal(crowd.headline, 'High concern');
  assert.equal(crowd.reasons.some(row => row.proof !== 'third-party'), true);
  assert.equal(crowd.reasons.some(row => row.proof === 'third-party'), true);
});
