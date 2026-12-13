import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { emptySection } from '../lib/proof/wallet-sections.mjs';
import {
  AUTHORITY_SIG_CAP, AUTHORITY_SIG_PER_ACCOUNT, AUTHORITY_TX_CAP,
  readSetAuthorityChanges, setAuthorityChanges,
} from '../lib/proof/wallet-health.mjs';

const key = byte => encode58(new Uint8Array(32).fill(byte));
const owner = key(4);
const account = key(5);
const next = key(6);
const spl = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const signature = '2'.repeat(64);

function tx(programId, authorityType) {
  return {
    transaction: {
      message: {
        accountKeys: [{ pubkey: owner, signer: true }],
        instructions: [{
          programId,
          parsed: { type: 'setAuthority', info: { account, authorityType, newAuthority: next, authority: owner } },
        }],
      },
    },
    meta: { err: null, innerInstructions: [] },
  };
}

test('owner and close SetAuthority changes keep a signature link for both token programs', () => {
  const legacy = setAuthorityChanges(tx(spl, 'accountOwner'), signature, { address: account, programId: spl });
  const close = setAuthorityChanges(tx(token2022, 'closeAccount'), signature, { address: account, programId: token2022 });
  assert.equal(legacy[0].kind, 'owner');
  assert.equal(legacy[0].href, 'https://solscan.io/tx/' + signature);
  assert.equal(close[0].kind, 'close-change');
  assert.equal(close[0].href, 'https://solscan.io/tx/' + signature);
  assert.equal(setAuthorityChanges(tx(spl, 'mintTokens'), signature, { address: account, programId: spl }).length, 0);
  assert.equal(setAuthorityChanges(tx(spl, 'accountOwner'), signature, { address: key(9), programId: spl }).length, 0);
});

test('the authority scan is bounded and Clean requires a completed read', async () => {
  assert.equal(AUTHORITY_SIG_PER_ACCOUNT, 3);
  assert.equal(AUTHORITY_SIG_CAP, 12);
  assert.equal(AUTHORITY_TX_CAP, 8);
  const calls = [];
  const accounts = [{ address: account, programId: spl }, ...Array.from({ length: 19 }, (_, index) => ({ address: key(20 + index), programId: spl }))];
  const rpc = async (method, params) => {
    calls.push([method, params[1]?.limit || 0]);
    if (method === 'getSignaturesForAddress') {
      return [{ signature, err: null }];
    }
    return tx(spl, 'accountOwner');
  };
  const scan = await readSetAuthorityChanges(rpc, accounts);
  const listed = calls.filter(row => row[0] === 'getSignaturesForAddress');
  const fetched = calls.filter(row => row[0] === 'getTransaction');
  assert.ok(listed.length <= Math.ceil(AUTHORITY_SIG_CAP / AUTHORITY_SIG_PER_ACCOUNT));
  assert.ok(listed.every(row => row[1] <= AUTHORITY_SIG_PER_ACCOUNT));
  assert.ok(fetched.length <= AUTHORITY_TX_CAP);
  assert.equal(scan.changes[0].href, 'https://solscan.io/tx/' + signature);
  assert.notEqual(scan.status, 'ok');
  const ready = { priceStatus: 'ok', mintStatus: 'ok', listingStatus: 'hidden', airdropStatus: 'ok', coverage: [{ status: 'ok' }], checked: 2, total: 2, authorityStatus: 'ok' };
  assert.equal(emptySection(ready, 'authorities').label, 'Clean');
  assert.equal(emptySection(ready, 'authorities').text, 'No authority changes in recent transactions.');
  const inbound = setAuthorityChanges(tx(spl, 'accountOwner'), signature, { address: account, programId: spl, owner: next });
  assert.equal(inbound[0].inbound, true);
  assert.equal(setAuthorityChanges(tx(spl, 'accountOwner'), signature, { address: account, programId: spl, owner: key(8) })[0].inbound, false);
  assert.equal(emptySection({ ...ready, authorityStatus: 'partial', accountsChecked: 4 }, 'authorities').text, 'Checked newest 4 accounts');
  assert.equal(emptySection({ ...ready, authorityStatus: 'unavailable' }, 'authorities').text, 'Owner changes were not read');
  assert.notEqual(emptySection({ ...ready, authorityStatus: '' }, 'authorities').label, 'Clean');
  const page = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  const section = page.slice(page.indexOf('Owner and authority changes'), page.indexOf('Fake and impersonation tokens'));
  assert.doesNotMatch(section, /briefing\.delegates/);
  assert.match(section, /row\.inbound !== true \? 'red' : 'amber'/);
  assert.doesNotMatch(section, /source unavailable/);
  assert.match(section, /Checked newest \{briefing\.accountsChecked\} accounts/);
  const approvals = page.slice(page.indexOf("Active approvals ('"), page.indexOf('Owner and authority changes'));
  assert.match(approvals, /briefing\.delegates/);
  assert.match(approvals, />Revoke</);
});
