import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { healthVerdict, thirdPartyLine } from '../lib/proof/token-health.mjs';
import { mintAccountEvidence } from '../lib/proof/wallet-health.mjs';
import { KNOWN_ISSUERS } from '../lib/proof/known-issuers.mjs';

const mint = encode58(new Uint8Array(32).fill(8));
const freeze = encode58(new Uint8Array(32).fill(4));
const minter = encode58(new Uint8Array(32).fill(5));
const holder = encode58(new Uint8Array(32).fill(6));
const burn = encode58(new Uint8Array(32).fill(7));
const lp = encode58(new Uint8Array(32).fill(3));
const creator = encode58(new Uint8Array(32).fill(2));
const pool = encode58(new Uint8Array(32).fill(1));

function base(patch = {}) {
  return {
    mint,
    mintAccount: { ok: true, slot: 90, mintAuthority: null, freezeAuthority: null, extensions: [] },
    holders: {
      ok: true, slot: 91, supply: '1000',
      excluded: [{ owner: burn, why: 'burn address' }, { owner: lp, why: 'LP token account' }],
      included: [{ owner: holder, amount: '100' }],
    },
    liquidity: { ok: true, amount: '$80,000', pool, lpAccount: lp, lpStatus: 'burned', slot: 92 },
    creator: { ok: true, wallet: creator, holding: '100 raw units', sold: false, slot: 93 },
    age: { ok: true, signature: 'sig', slot: 10, ageSeconds: 3 * 86400 },
    ...patch,
  };
}

test('each health rule cites an account or transaction and orders Avoid before info', () => {
  const frozen = healthVerdict(base({ mintAccount: { ok: true, slot: 90, mintAuthority: null, freezeAuthority: freeze, extensions: [] } }));
  assert.equal(frozen.level, 'Avoid');
  assert.match(frozen.reasons[0].text, /Freeze authority/);
  assert.equal(frozen.reasons[0].account, freeze);
  assert.equal(frozen.reasons[0].href, 'https://solscan.io/account/' + freeze);

  const mintable = healthVerdict(base({ mintAccount: { ok: true, slot: 90, mintAuthority: minter, freezeAuthority: null, extensions: [] } }));
  assert.equal(mintable.level, 'Caution');
  assert.match(mintable.reasons.find(row => row.account === minter).text, /Mint authority/);

  for (const [name, level] of [['transferHook', 'Avoid'], ['permanentDelegate', 'Avoid'], ['defaultFrozen', 'Avoid'], ['transferFee', 'Caution']]) {
    const verdict = healthVerdict(base({ mintAccount: { ok: true, slot: 90, mintAuthority: null, freezeAuthority: null, extensions: [name], extensionAccounts: { [name]: minter } } }));
    assert.equal(verdict.level, level, name);
    assert.equal(verdict.reasons.some(row => row.text.includes('Token-2022')), true, name);
  }

  const concentrated = healthVerdict(base({ holders: { ok: true, slot: 91, supply: '1000', excluded: [{ owner: burn, why: 'burn address' }], included: [{ owner: holder, amount: '600' }] } }));
  assert.equal(concentrated.level, 'Avoid');
  assert.equal(concentrated.summary, 'Avoid: one wallet holds 60% of supply');
  assert.match(concentrated.reasons.find(row => row.account === holder).text, /60\.00%/);
  assert.match(concentrated.reasons.find(row => row.account === burn).text, /Excluded/);

  const sold = healthVerdict(base({ creator: { ok: true, wallet: creator, holding: '0', sold: true, sellSignature: 'sellsig', slot: 94 } }));
  assert.equal(sold.level, 'Caution');
  assert.equal(sold.reasons.find(row => row.signature === 'sellsig').href, 'https://solscan.io/tx/sellsig');

  const young = healthVerdict(base());
  assert.equal(young.level, 'Healthy');
  assert.match(young.summary, /^Healthy/);
  assert.match(young.reasons.find(row => row.signature === 'sig').text, /3 days old/);
  assert.match(healthVerdict(base({ age: { ok: true, signature: 'sig', slot: 10, ageSeconds: 30 * 60 } })).reasons.find(row => row.signature === 'sig').text, /30 minutes old/);
  assert.match(healthVerdict(base({ age: { ok: true, signature: 'sig', slot: 10, ageSeconds: 5 * 3600 } })).reasons.find(row => row.signature === 'sig').text, /5 hours old/);
  const dustPool = healthVerdict(base({ liquidity: { ok: true, amount: '$1.2', pool, lpAccount: lp, lpStatus: 'burned', slot: 92 } }));
  assert.equal(dustPool.level, 'Avoid');
  assert.match(dustPool.reasons.find(row => row.text.includes('Pool liquidity')).text, /\$1\.2, near zero/);
  assert.equal(dustPool.reasons.find(row => row.text.includes('Pool liquidity')).severity, 'avoid');

  const unread = healthVerdict(base({ mintAccount: { ok: false, read: 'getAccountInfo' } }));
  assert.equal(unread.level, 'Unverified');
  assert.match(unread.summary, /getAccountInfo/);
  assert.equal(unread.reasons[0].signature, null);

  const holdersDown = healthVerdict(base({ holders: { ok: false, read: 'getTokenLargestAccounts' }, liquidity: { ok: false, read: 'pool lookup' }, creator: { ok: false, read: 'first transaction' }, age: { ok: false, read: 'getTransactionsForAddress' } }));
  assert.equal(holdersDown.level, 'Healthy');
  assert.equal(holdersDown.reasons.filter(row => row.severity === 'failed').length, 1);
  assert.match(holdersDown.reasons.find(row => row.severity === 'failed').text, /Not read: Holder sample, Pool liquidity, Creator wallet, First mint transaction/);
  const frozenUnread = healthVerdict(base({
    mintAccount: { ok: true, slot: 90, mintAuthority: null, freezeAuthority: freeze, extensions: [] },
    holders: { ok: false, read: 'getTokenLargestAccounts' },
  }));
  assert.equal(frozenUnread.level, 'Avoid');
  const usdc = Object.keys(KNOWN_ISSUERS).find(key => KNOWN_ISSUERS[key].symbol === 'USDC');
  const issuer = healthVerdict(base({
    mint: usdc,
    mintAccount: { ok: true, slot: 90, mintAuthority: minter, freezeAuthority: freeze, extensions: [] },
  }));
  assert.equal(issuer.level, 'Known issuer');
  assert.equal(issuer.summary, 'Known issuer: issuer-controlled by Circle');
  assert.match(issuer.reasons[0].text, /Freeze and mint authority held by Circle/);
  assert.notEqual(issuer.summary, issuer.reasons[0].text);
  assert.equal(issuer.reasons.some(row => row.severity === 'avoid'), false);
  const issuerUnread = healthVerdict(base({
    mint: usdc,
    mintAccount: { ok: true, slot: 90, mintAuthority: minter, freezeAuthority: freeze, extensions: [] },
    holders: { ok: false, read: 'getTokenLargestAccounts' },
    liquidity: { ok: true, amount: '$1', pool, lpStatus: 'not read', lpRead: 'LP mint account' },
    creator: { ok: false, read: 'first transaction' },
    age: { ok: false, read: 'getTransactionsForAddress' },
  }));
  assert.equal(issuerUnread.reasons.some(row => /Holder sample|Not read/.test(row.text)), false);
  const issuerHolders = healthVerdict(base({
    mint: usdc,
    mintAccount: { ok: true, slot: 90, mintAuthority: minter, freezeAuthority: freeze, extensions: [] },
    holders: { ok: false, read: 'getTokenLargestAccounts' },
    coinGeckoHolders: 'Rank 1 holds 40%.',
  }));
  assert.match(issuerHolders.reasons.map(row => row.text).join(' '), /CoinGecko: Rank 1 holds 40%/);
  assert.equal(issuerHolders.reasons.find(row => row.text.includes('Rank 1')).href, null);
  const unlocked = healthVerdict(base({ liquidity: { ok: true, amount: '$80,000', pool, lpStatus: 'not read', lpRead: 'LP mint account' } }));
  const lpLock = unlocked.reasons.find(row => row.text.includes('LP lock'));
  assert.equal(lpLock.severity, 'caution');
  assert.equal(lpLock.text, 'LP lock could not be confirmed.');

  assert.equal(thirdPartyLine({}), '');
  const line = thirdPartyLine({ PumpData: { label: 'opening record only' } });
  assert.match(line, /not an on-chain verdict/);
  assert.equal(JSON.stringify(young.reasons).includes('RugCheck'), false);
});

const SYSTEM_PUBKEY = '11111111111111111111111111111111';

function evidenceHrefs(value, found = []) {
  if (Array.isArray(value)) {
    for (const item of value) evidenceHrefs(item, found);
    return found;
  }
  if (!value || typeof value !== 'object') return found;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'href' && typeof item === 'string') found.push(item);
    else evidenceHrefs(item, found);
  }
  return found;
}

test('a default or system-program authority links the mint', () => {
  const verdict = healthVerdict(base({
    mintAccount: {
      ok: true, slot: 90, mintAuthority: SYSTEM_PUBKEY, freezeAuthority: SYSTEM_PUBKEY,
      extensions: ['permanentDelegate', 'mintCloseAuthority'],
      extensionAccounts: { permanentDelegate: SYSTEM_PUBKEY, mintCloseAuthority: SYSTEM_PUBKEY },
    },
    holders: {
      ok: true, slot: 91, supply: '1000',
      excluded: [{ owner: SYSTEM_PUBKEY, why: 'program-owned account' }],
      included: [{ owner: holder, amount: '100' }],
    },
    liquidity: { ok: true, amount: '$80,000', pool: SYSTEM_PUBKEY, lpAccount: SYSTEM_PUBKEY, lpStatus: 'held', slot: 92 },
    creator: { ok: true, wallet: SYSTEM_PUBKEY, holding: '100 raw units', sold: false, slot: 93 },
    buyers: {
      ok: true, mint, wallets: [], events: [], sampled: 1, supply: '1000',
      balances: { ok: true, byWallet: {} }, funding: { ok: true, rows: [] },
      pool: { address: SYSTEM_PUBKEY, signature: null, slot: 92 },
    },
  }));
  assert.equal(verdict.reasons.find(row => row.text === 'Mint authority is set to the System Program, so no more supply can be minted.').href, 'https://solscan.io/token/' + mint);
  assert.equal(verdict.reasons.find(row => row.text === 'Freeze authority is set to the System Program, so no accounts can be frozen.').href, 'https://solscan.io/token/' + mint);
  assert.equal(verdict.reasons.find(row => row.text === 'The permanent delegate is set to the System Program, so it cannot move tokens.').href, 'https://solscan.io/token/' + mint);
  assert.equal(verdict.reasons.find(row => row.text === 'The mint close authority is set to the System Program, so the mint cannot be closed.').href, 'https://solscan.io/token/' + mint);
  assert.equal(verdict.reasons.find(row => row.text === 'Mint authority and freeze authority are both revoked.').href, 'https://solscan.io/token/' + mint);
  assert.equal(verdict.reasons.some(row => /still active/.test(row.text)), false);
  assert.equal(verdict.reasons.find(row => row.text.startsWith('LP tokens are held')).href, 'https://solscan.io/token/' + mint);
  assert.equal(evidenceHrefs(verdict).some(href => href.includes('/' + SYSTEM_PUBKEY)), false);

  const live = healthVerdict(base({
    mintAccount: { ok: true, slot: 90, mintAuthority: minter, freezeAuthority: null, extensions: [] },
  }));
  assert.equal(live.reasons.find(row => row.text.startsWith('Mint authority is still active')).href, 'https://solscan.io/account/' + minter);
  assert.equal(live.reasons.find(row => row.text === 'LP tokens are burned.').href, 'https://solscan.io/account/' + lp);
});

test('JxxWsvm9 mint and freeze authorities set to the system program read as revoked', () => {
  const observed = 'JxxWsvm9jHt4ah7DT9NuLyVLYZcZLUdPD93PcPQ71Ka';
  const read = mintAccountEvidence({ supply: '1', mintAuthority: SYSTEM_PUBKEY, freezeAuthority: null, extensions: [] }, 4);
  assert.equal(read.mintAuthority, null);
  assert.equal(read.freezeAuthority, null);
  const verdict = healthVerdict({
    mint: observed,
    scope: ['mint'],
    mintAccount: { ok: true, slot: 4, supply: '1', mintAuthority: SYSTEM_PUBKEY, freezeAuthority: null, extensions: [] },
  });
  const revoked = verdict.reasons.filter(row => row.text === 'Mint authority and freeze authority are both revoked.');
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].href, 'https://solscan.io/token/' + observed);
  assert.equal(verdict.reasons.find(row => row.text === 'Mint authority is set to the System Program, so no more supply can be minted.').href, 'https://solscan.io/token/' + observed);
  assert.equal(verdict.reasons.some(row => /still active/.test(row.text)), false);
  assert.equal(evidenceHrefs(verdict).every(href => href === 'https://solscan.io/token/' + observed), true);
});
