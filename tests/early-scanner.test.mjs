import assert from 'node:assert/strict';
import test from 'node:test';
import { cheapAuthorityGate, earlyList, inEarlyWindow, mintInfoFromAccount, prepareEarlyPools, readEarlyCache, rememberEarly, resetEarlyCache, selectEarlyPicks } from '../lib/proof/early-scanner.mjs';

const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const pool = 'So11111111111111111111111111111111111111112';
const clear = { ok: true, slot: 10, mintAuthority: null, freezeAuthority: null, extensions: [] };
const row = (ageSeconds, extra = {}) => ({ mint, pool, symbol: 'USDC', name: 'USD Coin', ageSeconds, liquidity: 20000, ...extra });

test('early pools are 15 minutes through 48 hours old and each gate has a reason', () => {
  assert.equal(inEarlyWindow(15 * 60 - 1), false);
  assert.equal(inEarlyWindow(15 * 60), true);
  assert.equal(inEarlyWindow(48 * 3600), true);
  assert.equal(inEarlyWindow(48 * 3600 + 1), false);
  assert.equal(cheapAuthorityGate({ ...clear, freezeAuthority: mint }).pass, false);
  assert.match(cheapAuthorityGate({ ...clear, freezeAuthority: mint }).reason, /Freeze authority/);
  assert.equal(cheapAuthorityGate({ ...clear, extensions: ['transferHook'] }).pass, false);
  assert.equal(cheapAuthorityGate({ ...clear, extensions: ['permanentDelegate'] }).pass, false);
  assert.equal(cheapAuthorityGate({ ...clear, extensions: ['defaultFrozen'] }).pass, false);
  const caution = cheapAuthorityGate({ ...clear, mintAuthority: mint });
  assert.equal(caution.pass, true);
  assert.match(caution.reason, /Mint authority/);
  assert.equal(cheapAuthorityGate({ ...clear, extensions: ['transferFee'] }).pass, true);
  assert.match(cheapAuthorityGate(clear).reason, /both revoked/);
  const picked = selectEarlyPicks([row(2 * 3600), row(10 * 60), row(49 * 3600)], { [mint]: { ...clear, mintAuthority: mint } });
  assert.equal(picked.picks.length, 1);
  assert.match(picked.picks[0].reason, /2 hours old/);
  assert.match(picked.picks[0].reason, /Ranks for/);
  assert.equal(picked.picks[0].chip, 'active');
  assert.doesNotMatch(picked.picks[0].reason, /Mint authority is still active/);
  assert.equal(picked.picks[0].href, 'https://solscan.io/token/' + mint);
  assert.equal(picked.sentence, null);
  const blocked = selectEarlyPicks([row(3600)], { [mint]: { ...clear, freezeAuthority: mint } });
  assert.equal(blocked.picks.length, 0);
  assert.equal(earlyList(blocked).showTable, false);
  assert.match(earlyList(blocked).sentence, /authority check/);
  const unread = selectEarlyPicks([row(3600)], { [mint]: { ok: false, read: 'getAccountInfo' } });
  assert.match(unread.sentence, /getAccountInfo/);
  const missing = selectEarlyPicks([row(10)], {});
  assert.match(missing.sentence, /15 minutes and 48 hours/);
  assert.deepEqual(prepareEarlyPools([row(48 * 3600), row(20 * 60), row(100), row(3600, { liquidity: 1600 })]).map(item => item.ageSeconds), [48 * 3600, 20 * 60]);
  const second = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
  const dup = selectEarlyPicks([
    row(2 * 3600, { liquidity: 6000 }),
    row(3 * 3600, { pool: second, liquidity: 120000, volumeH1: 4000 }),
  ], { [mint]: clear });
  assert.equal(dup.picks.length, 1);
  assert.equal(dup.picks[0].pool, second);
  assert.match(dup.picks[0].reason, /Ranks for/);
  assert.match(dup.picks[0].reason, /2 pools/);
  assert.match(selectEarlyPicks([row(3600, { liquidity: 1600 })], { [mint]: clear }).sentence, /\$5,000/);
});

test('a parsed mint fixture keeps freeze authority and the shared cache is reused', () => {
  const parsed = mintInfoFromAccount({ context: { slot: 44 }, value: { data: { parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: mint, extensions: [{ extension: 'transferHook', state: { programId: pool } }] } } } } });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.slot, 44);
  assert.equal(parsed.freezeAuthority, mint);
  assert.deepEqual(parsed.extensions, ['transferHook']);
  resetEarlyCache();
  const body = { picks: [{ mint }], sentence: null };
  rememberEarly(body, 1000);
  assert.equal(readEarlyCache(1000 + 1000, null), body);
  assert.equal(readEarlyCache(1000 + 6 * 60 * 1000, null), null);
  assert.equal(readEarlyCache(9, { expires: 20, body }), body);
});
