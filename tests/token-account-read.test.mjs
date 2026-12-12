import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normaliseTokenAccountRead, readTokenAccounts } from '../lib/proof/token-account-read.mjs';
import { reclaimableRent } from '../lib/proof/wallet-health.mjs';

const fixture = name => JSON.parse(readFileSync(new URL('./fixtures/agave-token-account/' + name, import.meta.url), 'utf8'));
const currentToken = fixture('current-owner-token.json');
const currentToken2022 = fixture('current-owner-token2022.json');
const currentLargest = fixture('current-largest.json');
const v5Token = fixture('v5-owner-token.json');
const v5Token2022 = fixture('v5-owner-token2022.json');
const v5Largest = fixture('v5-largest.json');

function info(result, index = 0) {
  return result.value[index].account.data.parsed.info;
}

test('current token-account responses keep their recorded shape', () => {
  assert.equal(normaliseTokenAccountRead('getTokenAccountsByOwner', currentToken), currentToken);
  assert.equal(normaliseTokenAccountRead('getTokenAccountsByOwner', currentToken2022), currentToken2022);
  assert.equal(normaliseTokenAccountRead('getTokenLargestAccounts', currentLargest), currentLargest);
  assert.equal(currentLargest.value[0].uiAmount, 497549669.500119);
  assert.equal(currentLargest.value[0].uiAmountString, '497549669.500119');
  const empty = { context: { slot: 1 }, value: [] };
  assert.equal(normaliseTokenAccountRead('getTokenLargestAccounts', empty), empty);
});

test('base64 token and token-2022 accounts decode to the recorded raw amount', () => {
  for (const [current, v5, program] of [
    [currentToken, v5Token, 'spl-token'],
    [currentToken2022, v5Token2022, 'spl-token-2022'],
  ]) {
    const normalised = normaliseTokenAccountRead('getTokenAccountsByOwner', v5);
    const recorded = info(current);
    const decoded = info(normalised);
    assert.equal(normalised.context.slot, v5.contextSlot);
    assert.equal(normalised.value[0].account.data.program, program);
    assert.equal(decoded.mint, recorded.mint);
    assert.equal(decoded.owner, recorded.owner);
    assert.equal(decoded.state, recorded.state);
    assert.equal(decoded.tokenAmount.amount, recorded.tokenAmount.amount);
    assert.equal(decoded.closeAuthority, recorded.closeAuthority);
    assert.equal(Object.hasOwn(decoded.tokenAmount, 'decimals'), false);
    assert.equal(Object.hasOwn(decoded.tokenAmount, 'uiAmount'), false);
  }
});

test('a renamed slot and a uiAmountString restore the recorded raw amount', () => {
  const normalised = normaliseTokenAccountRead('getTokenLargestAccounts', v5Largest);
  assert.equal(normalised.context.slot, v5Largest.contextSlot);
  assert.equal(normalised.value[0].amount, currentLargest.value[0].amount);
  assert.equal(normalised.value[0].uiAmountString, currentLargest.value[0].uiAmountString);
  assert.equal(Object.hasOwn(normalised.value[0], 'uiAmount'), false);
  assert.equal(normalised.value[1].amount, currentLargest.value[0].amount);
  assert.equal(normalised.value[1].uiAmountString, '497549669.500119');
});

test('a removed or deprecated read is source unavailable and a rate limit is unchanged', async () => {
  const removed = new Error('Onchain read getTokenLargestAccounts failed (RPC_-32601).');
  removed.code = -32601;
  await assert.rejects(readTokenAccounts(async () => { throw removed; }, 'getTokenLargestAccounts', []), error => error.message === 'source unavailable' && error.code === 'unavailable');
  await assert.rejects(readTokenAccounts(async () => { throw new Error('getTokenAccountsByOwner is deprecated'); }, 'getTokenAccountsByOwner', []), error => error.message === 'source unavailable');
  const limited = new Error('Onchain read getTokenLargestAccounts failed (HTTP_429).');
  limited.code = 'HTTP_429';
  await assert.rejects(readTokenAccounts(async () => { throw limited; }, 'getTokenLargestAccounts', []), error => error === limited);
  await assert.rejects(readTokenAccounts(async () => ({ value: [{ account: { owner: v5Token.value[0].account.owner, data: ['****', 'base64'] } }] }), 'getTokenAccountsByOwner', []), error => error.message === 'source unavailable');
  const empty = { context: { slot: 1 }, value: [] };
  assert.equal(await readTokenAccounts(async () => empty, 'getTokenAccountsByOwner', []), empty);
});

test('an undecodable row fails the whole read', () => {
  const mixed = {
    context: currentToken.context,
    value: [currentToken.value[0], { account: { owner: v5Token.value[0].account.owner, data: ['****', 'base64'] } }],
  };
  assert.equal(normaliseTokenAccountRead('getTokenAccountsByOwner', mixed), null);
  const numeric = {
    context: { slot: currentLargest.context.slot },
    value: [
      currentLargest.value[0],
      { address: currentLargest.value[0].address, amount: 1.5, decimals: 6 },
    ],
  };
  assert.equal(normaliseTokenAccountRead('getTokenLargestAccounts', numeric), null);
  const owned = { value: [{ account: { data: { parsed: { info: { tokenAmount: { amount: 12, decimals: 6 } } } } } }] };
  assert.equal(normaliseTokenAccountRead('getTokenAccountsByOwner', owned), null);
});

function bytesFrom(encoded) {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function emptyBase(encoded) {
  const base = bytesFrom(encoded).slice(0, 165);
  base.fill(0, 64, 72);
  return base;
}

function withTlv(base, tlv) {
  const bytes = new Uint8Array(166 + tlv.length);
  bytes.set(base.subarray(0, 165));
  bytes[165] = 2;
  bytes.set(tlv, 166);
  return bytes;
}

function ownerPage(bytes) {
  const source = v5Token2022.value[0];
  return {
    contextSlot: v5Token2022.contextSlot,
    value: [{
      pubkey: source.pubkey,
      account: { lamports: source.account.lamports, owner: source.account.owner, data: [bytesToBase64(bytes), 'base64'] },
    }],
  };
}

test('the 170-byte immutable owner account decodes cleanly', () => {
  const normalised = normaliseTokenAccountRead('getTokenAccountsByOwner', v5Token2022);
  const decoded = info(normalised);
  assert.equal(normalised.value[0].account.data.space, 170);
  assert.deepEqual(decoded.extensions, [{ extension: 'immutableOwner' }]);
  assert.equal(decoded.tokenAmount.amount, info(currentToken2022).tokenAmount.amount);
  assert.equal(decoded.mint, info(currentToken2022).mint);
});

test('a withheld transfer fee is excluded from reclaimable rent', () => {
  const recorded = bytesFrom(v5Token2022.value[0].account.data[0]);
  recorded.fill(0, 64, 72);
  const open = normaliseTokenAccountRead('getTokenAccountsByOwner', ownerPage(recorded));
  const openRent = reclaimableRent(open.value, info(open).owner);
  assert.equal(openRent.status, 'ok');
  assert.equal(openRent.accounts, 1);
  const tlv = new Uint8Array(12);
  tlv[0] = 2;
  tlv[2] = 8;
  tlv[4] = 12;
  const page = ownerPage(withTlv(emptyBase(v5Token2022.value[0].account.data[0]), tlv));
  const normalised = normaliseTokenAccountRead('getTokenAccountsByOwner', page);
  const decoded = info(normalised);
  assert.equal(decoded.tokenAmount.amount, '0');
  assert.deepEqual(decoded.extensions, [{ extension: 'transferFeeAmount', state: { withheldAmount: '12' } }]);
  const rent = reclaimableRent(normalised.value, decoded.owner);
  assert.equal(rent.status, 'none');
  assert.equal(rent.lamports, undefined);
});

test('a confidential transfer account is parsed and left out of reclaimable rent', () => {
  const tlv = new Uint8Array(4 + 295);
  tlv[0] = 5;
  tlv[2] = 295 & 255;
  tlv[3] = 295 >> 8;
  const page = ownerPage(withTlv(emptyBase(v5Token2022.value[0].account.data[0]), tlv));
  const normalised = normaliseTokenAccountRead('getTokenAccountsByOwner', page);
  const decoded = info(normalised);
  assert.equal(decoded.extensions[0].extension, 'confidentialTransferAccount');
  assert.equal(typeof decoded.extensions[0].state.availableBalance, 'string');
  assert.notEqual(decoded.extensions[0].state.availableBalance, '0');
  const rent = reclaimableRent(normalised.value, decoded.owner);
  assert.equal(rent.status, 'none');
});

test('a malformed token-2022 TLV fails closed', () => {
  const page = ownerPage(withTlv(emptyBase(v5Token2022.value[0].account.data[0]), new Uint8Array([2, 0, 8, 0, 1])));
  const normalised = normaliseTokenAccountRead('getTokenAccountsByOwner', page);
  const decoded = info(normalised);
  assert.equal(decoded.extensions, 'extensions-unknown');
  const rent = reclaimableRent(normalised.value, decoded.owner);
  assert.equal(rent.status, 'none');
  assert.equal(rent.lamports, undefined);
});
