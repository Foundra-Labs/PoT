import test from 'node:test';
import assert from 'node:assert/strict';
import { publicProfileData, publicWalletSnapshot, publicLedgerEntry } from '../lib/proof/wallet-profile-privacy.mjs';

const wallet = 'So11111111111111111111111111111111111111112';
const provider = { address: 'example postal address', wallet, bio: 'example location',
  location: { coordinates: [12, 34] }, contact: 'person@example.invalid' };
const legacy = { address: wallet, attribution: { status: 'platform-reported', data: provider }, transfers: [] };

test('provider profiles expose a validated wallet key only', () => {
  for (const field of ['walletAddress', 'address', 'wallet']) {
    assert.deepEqual(publicProfileData({ ...provider, [field]: wallet }), { walletAddress: wallet });
  }
  assert.deepEqual(publicProfileData({ walletAddress: { city: 'example' }, address: 'example' }), { walletAddress: null });
});

test('old wallet snapshots are safe to export without changing the stored original', () => {
  const clean = publicWalletSnapshot(legacy);
  assert.deepEqual(clean.attribution, { status: 'platform-reported', data: { walletAddress: wallet } });
  assert.deepEqual(clean.transfers, legacy.transfers);
  assert.equal(legacy.attribution.data, provider);
  assert.deepEqual(publicWalletSnapshot(clean), clean);
});

test('withheld ledger bodies retain their hashes, while unchanged bodies are verifiable', () => {
  const entry = { kind: 'wallet-snapshot', hash: 'hash', previous_hash: 'previous', sequence: 2, body_json: JSON.stringify(legacy) };
  assert.deepEqual(publicLedgerEntry(entry), { ...entry, body_json: null, body_withheld: true });
  assert.equal(publicLedgerEntry({ ...entry, body_json: '{' }).body_withheld, true);
  const safe = { ...entry, body_json: JSON.stringify(publicWalletSnapshot(legacy)) };
  assert.equal(publicLedgerEntry(safe), safe);
  const receipt = { ...entry, kind: 'receipt' };
  assert.equal(publicLedgerEntry(receipt), receipt);
});
