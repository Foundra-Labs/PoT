import assert from 'node:assert/strict';
import test from 'node:test';
import { decode58, encode58, inspectTransaction, PUMP_PROGRAM } from '../lib/proof/core.mjs';
import { clearCreatorFundingCache, CREATOR_FUNDING_MAX_CALLS, readPublicCreatorFunding } from '../lib/proof/creator-funding.mjs';
import { scanRoleFunding } from '../lib/proof/engine.mjs';

const key = byte => encode58(new Uint8Array(32).fill(byte));
const creator = key(4);
const funder = key(8);
const mint = key(9);
const prior = key(10);
const signature = '1'.repeat(64);
const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

function transferTx({ signer = false, mintAuthority = '' } = {}) {
  return {
    blockTime: 1_000,
    transaction: {
      message: {
        accountKeys: [{ pubkey: funder, signer: true }, { pubkey: creator, signer }],
        instructions: [
          { program: 'system', programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: funder, destination: creator, lamports: 50_000_000 } } },
          { programId: token, parsed: { type: 'initializeMint2', info: { mint: prior, mintAuthority } } },
        ],
      },
    },
    meta: { err: null, innerInstructions: [] },
  };
}

function rpcFor(signatures, tx = transferTx()) {
  const calls = [];
  const rpc = async (method) => {
    calls.push(method);
    if (method === 'getSignaturesForAddress') return signatures;
    if (method === 'getTransaction') return tx;
    throw new Error('unexpected ' + method);
  };
  return { rpc, calls };
}

const launch = { launch: { mint, creator }, payer: creator, time: '2024-01-02T00:00:00.000Z' };

test('scanRoleFunding returns the funder and prior mint, and stops at the call cap', async () => {
  const many = Array.from({ length: 10 }, (_, index) => ({ signature: String(index + 1).padStart(64, '1'), blockTime: 1_000, err: null }));
  const { rpc, calls } = rpcFor(many);
  const result = await scanRoleFunding({ async run() {}, async append() {} }, rpc, launch, { persist: false });
  assert.equal(result.funders.length, 2);
  assert.equal(result.funders[0].source, funder);
  assert.equal(result.funders[0].href, 'https://solscan.io/tx/' + many[0].signature);
  assert.equal(result.funders[0].account, 'https://solscan.io/account/' + funder);
  assert.equal(result.priorMints.length, 0);
  assert.equal(calls.filter(method => method === 'getTransaction').length, 2);
  assert.ok(result.calls <= CREATOR_FUNDING_MAX_CALLS);
  assert.ok(calls.length <= CREATOR_FUNDING_MAX_CALLS);
});

function pumpCreateData(creatorAddress) {
  const out = [214, 144, 76, 236, 95, 139, 49, 180];
  for (const text of ['Example', 'EX', 'https://example.com/metadata.json']) {
    const bytes = new TextEncoder().encode(text);
    out.push(bytes.length, 0, 0, 0, ...bytes);
  }
  out.push(...decode58(creatorAddress), 0, 0, 0, 0);
  return encode58(out);
}

function pumpCreate({ signer }) {
  return {
    blockTime: 1_000,
    transaction: {
      message: {
        accountKeys: [
          { pubkey: funder, signer: true },
          { pubkey: creator, signer },
          { pubkey: prior, signer: false },
        ],
        instructions: [{ programId: PUMP_PROGRAM, accounts: [prior], data: pumpCreateData(creator) }],
      },
    },
    meta: { err: null, innerInstructions: [] },
  };
}

test('an unsigned Pump create does not count as the creator\'s prior mint', async () => {
  const many = [{ signature, blockTime: 1_000, err: null }];
  const unsignedTx = pumpCreate({ signer: false });
  const decoded = inspectTransaction(unsignedTx, signature);
  assert.equal(decoded.launch.creator, creator);
  assert.equal(decoded.launch.mint, prior);
  assert.equal(decoded.signers.includes(creator), false);
  const unsigned = rpcFor(many, unsignedTx);
  const missed = await scanRoleFunding(null, unsigned.rpc, launch, { persist: false });
  assert.equal(missed.priorMints.length, 0);
  const signed = rpcFor(many, pumpCreate({ signer: true }));
  const found = await scanRoleFunding(null, signed.rpc, launch, { persist: false });
  assert.equal(found.priorMints.length, 1);
  assert.equal(found.priorMints[0].mint, prior);
  assert.equal(found.priorMints[0].href, 'https://solscan.io/token/' + prior);
});

test('a prior mint counts only when the creator signed the initialize transaction', async () => {
  const many = [{ signature, blockTime: 1_000, err: null }];
  const signed = rpcFor(many, transferTx({ signer: true }));
  const bySignature = await scanRoleFunding(null, signed.rpc, launch, { persist: false });
  assert.equal(bySignature.priorMints[0].mint, prior);
  assert.equal(bySignature.priorMints[0].href, 'https://solscan.io/token/' + prior);
  const named = rpcFor(many, transferTx({ mintAuthority: creator }));
  const stranger = await scanRoleFunding(null, named.rpc, launch, { persist: false });
  assert.equal(stranger.priorMints.length, 0);
});

test('the public creator read is cached, and a failed read stays a plain reason', async () => {
  clearCreatorFundingCache();
  const many = [{ signature, blockTime: 1_000, err: null }];
  const { rpc, calls } = rpcFor(many, transferTx({ signer: true }));
  const now = () => 1_700_000_000_000;
  const first = await readPublicCreatorFunding({ rpc, tx: launch, now });
  assert.equal(first.status, 'ok');
  assert.equal(first.funders[0].href, 'https://solscan.io/tx/' + signature);
  assert.equal(first.priorMints[0].href, 'https://solscan.io/token/' + prior);
  const used = calls.length;
  const second = await readPublicCreatorFunding({ rpc, tx: launch, now: () => now() + 30_000 });
  assert.equal(second.status, 'ok');
  assert.equal(calls.length, used);
  clearCreatorFundingCache();
  const failed = await readPublicCreatorFunding({
    rpc: async () => { throw new Error('rpc down https://secret.example'); },
    tx: launch,
    now,
  });
  assert.deepEqual(failed, { status: 'unavailable', reason: 'source unavailable' });
  assert.equal(JSON.stringify(failed).includes('secret'), false);
  let failures = 0;
  const again = await readPublicCreatorFunding({
    rpc: async () => { failures += 1; throw new Error('still down'); },
    tx: launch,
    now,
  });
  assert.equal(again.reason, 'source unavailable');
  assert.equal(failures, 1);
  const retried = await readPublicCreatorFunding({
    rpc: async () => { failures += 1; throw new Error('still down'); },
    tx: launch,
    now: () => now() + 1_000,
  });
  assert.equal(retried.status, 'unavailable');
  assert.equal(failures, 2);
});
