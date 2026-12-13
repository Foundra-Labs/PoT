import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { launchReceiptKey } from '../lib/proof/launch-funding.mjs';
import { readLaunchArchive } from '../lib/proof/launch-receipt-archive.mjs';
import { clearCreatorFundingCache } from '../lib/proof/creator-funding.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const db = sqliteAdapter();
const store = new EvidenceStore(db);
const creator = encode58(new Uint8Array(32).fill(4));
const prior = encode58(new Uint8Array(32).fill(9));
const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
globalThis.creatorFundingArchive = { calls: [], mode: 'down', page: null, tx: null, leaseHeld: false, fundingWhileLeased: false };
const stub = source => 'data:text/javascript,' + encodeURIComponent(source);
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('rpc-transport.mjs')) {
      return {
        url: stub(`export async function readRpc(method){
          const box = globalThis.creatorFundingArchive;
          box.calls.push(method);
          if ((method === 'getSignaturesForAddress' || method === 'getTransaction') && box.leaseHeld) box.fundingWhileLeased = true;
          if (method === 'getTransactionsForAddress') return box.page;
          if (method === 'getTokenAccountsByOwner') return { value: [], context: { slot: 1 } };
          if (box.mode === 'down') throw new Error('rpc down');
          if (method === 'getSignaturesForAddress') return box.signatures;
          if (method === 'getTransaction') return box.tx;
          throw new Error(method);
        }`),
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
});
const { getPublicLaunchReceipt } = await import('../lib/proof/public-launch-read.mjs');
hook.deregister();

function page(mint) {
  const created = Math.floor(Date.now() / 1000) - 3600;
  return {
    data: [{
      slot: 100,
      transactionIndex: 1,
      blockTime: created,
      meta: { err: null, innerInstructions: [{ instructions: [{ programId: token, parsed: { type: 'initializeMint2', info: { mint } } }] }] },
      transaction: { signatures: ['1'.repeat(87)], message: { accountKeys: [{ pubkey: creator, signer: true }], instructions: [] } },
    }],
  };
}

test('creator funding is attached to the response and kept out of the archive', async () => {
  clearCreatorFundingCache();
  const box = globalThis.creatorFundingArchive;
  const acquire = store.acquire.bind(store);
  const release = store.release.bind(store);
  store.acquire = async (...args) => {
    const ok = await acquire(...args);
    if (ok) box.leaseHeld = true;
    return ok;
  };
  store.release = async (...args) => {
    const result = await release(...args);
    box.leaseHeld = false;
    return result;
  };
  const mint = encode58(new Uint8Array(32).fill(11));
  box.calls = [];
  box.mode = 'down';
  box.page = page(mint);
  const first = await getPublicLaunchReceipt(store, mint, 'https://rpc.example', async () => {});
  assert.equal(first.kind, 'receipt');
  assert.equal(first.creatorFunding.status, 'unavailable');
  assert.equal(first.creatorFunding.reason, 'source unavailable');
  const saved = await store.getState(launchReceiptKey(mint));
  assert.equal(Object.hasOwn(saved, 'creatorFunding'), false);
  const archived = await readLaunchArchive(store, first.id);
  assert.equal(Object.hasOwn(archived.payload.receipt, 'creatorFunding'), false);
  const before = box.calls.filter(method => method === 'getSignaturesForAddress').length;
  const second = await getPublicLaunchReceipt(store, mint, 'https://rpc.example', async () => {});
  assert.equal(second.creatorFunding.status, 'unavailable');
  assert.equal(box.calls.filter(method => method === 'getSignaturesForAddress').length, before + 1);

  clearCreatorFundingCache();
  const other = encode58(new Uint8Array(32).fill(12));
  box.mode = 'ok';
  box.page = page(other);
  box.signatures = [{ signature: '2'.repeat(64), blockTime: Math.floor(Date.now() / 1000) - 7200, err: null }];
  box.tx = {
    blockTime: Math.floor(Date.now() / 1000) - 7200,
    transaction: {
      message: {
        accountKeys: [{ pubkey: creator, signer: true }],
        instructions: [{ programId: token, parsed: { type: 'initializeMint2', info: { mint: prior, mintAuthority: creator } } }],
      },
    },
    meta: { err: null, innerInstructions: [] },
  };
  const funded = await getPublicLaunchReceipt(store, other, 'https://rpc.example', async () => {});
  assert.equal(funded.creatorFunding.status, 'ok');
  assert.equal(funded.creatorFunding.priorMints[0].mint, prior);
  const stored = await store.getState(launchReceiptKey(other));
  assert.equal(Object.hasOwn(stored, 'creatorFunding'), false);
  const used = box.calls.filter(method => method === 'getSignaturesForAddress').length;
  const cached = await getPublicLaunchReceipt(store, other, 'https://rpc.example', async () => {});
  assert.equal(cached.creatorFunding.priorMints[0].mint, prior);
  assert.equal(box.calls.filter(method => method === 'getSignaturesForAddress').length, used);
  assert.equal(box.fundingWhileLeased, false);
  assert.equal(box.calls.includes('getSignaturesForAddress'), true);
  db.database.close();
});
