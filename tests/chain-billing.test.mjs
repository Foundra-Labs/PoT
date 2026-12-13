import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { quoteScan, scanTiers } from '../lib/proof/chain-plan.mjs';
import { scanTerms, chainBillingState, migrateLastChainJob, completedChainJob, beginChainJob,
  completeChainJob, insertLeasedCreditReceipt, settleLeasedInvoice } from '../lib/proof/chain-billing.mjs';

const today = '2026-11-27';
const result = (chain = 'solana', token = 'token') => ({ chain, tokens: [{ mint: token, pool: 'pool' }], checkedAt: '2026-11-27T10:00:00Z' });
const request = (chains = ['solana'], maxCredits = 3, id = crypto.randomUUID()) => ({ id, chains, maxCredits });

async function fixture(t, legacy = { freeUsed: true, day: today, used: 0, spent: 0 }, account = 'account-a') {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL)');
  const execute = (sql, args) => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } });
  const db = {
    prepare(sql) { return { bind(...args) { return { sql, args,
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      async run() { return execute(sql, args); },
    }; } }; },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const replies = statements.map(({ sql, args }) => execute(sql, args)); sqlite.exec('COMMIT'); return replies; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const store = new EvidenceStore(db), owner = crypto.randomUUID(), key = 'chain-scan:' + account;
  await store.putState(key, legacy);
  await store.putState('scan-credit:' + account + ':existing-purchase', 100);
  assert.equal(await store.acquire(key, owner, 300), true);
  t.after(() => sqlite.close());
  return { sqlite, store, owner, key, account };
}

async function begin(f, input, tier = scanTiers[0], day = today) {
  const snapshot = await chainBillingState(f.store, f.account, day);
  const terms = scanTerms(input);
  const quote = quoteScan(tier, snapshot.state, 100 - snapshot.state.spent, terms.chains.length, day);
  const pending = await beginChainJob(f.store, snapshot, f.owner, input.id, terms, quote);
  return { snapshot, pending, terms };
}

async function finish(f, input, results = input.chains.map(chain => result(chain)), tier = scanTiers[0], day = today) {
  const work = await begin(f, input, tier, day);
  return completeChainJob(f.store, work.snapshot, f.owner, work.pending, results);
}

test('spend authorization rejects coercion, fractions, nonfinite and unsafe values', () => {
  for (const value of [undefined, null, false, true, '', '0', '3', 'bad', {}, [], -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => scanTerms({ ...request(), maxCredits: value }), error => error.status === 400);
  }
  assert.equal(scanTerms(request(['solana'], 0)).maxCredits, 0);
  assert.equal(scanTerms(request(['solana'], Number.MAX_SAFE_INTEGER)).maxCredits, Number.MAX_SAFE_INTEGER);
});

test('durable replay after another scan returns the original report without debiting again', async t => {
  const f = await fixture(t, { freeUsed: true, day: today, used: 0, spent: 7 });
  const first = request(), second = request();
  const original = await finish(f, first, [result('solana', 'first-token')]);
  await finish(f, second, [result('solana', 'second-token')]);
  const replay = await completedChainJob(f.store, f.account, first.id, scanTerms(first), f.owner);
  assert.deepEqual(replay.results, original.results);
  assert.equal(replay.cost, 1);
  assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 9);
  assert.equal((await f.store.getState(f.key)).spent, 7, 'new debits never rewrite the legacy spent counter');
  assert.equal(await f.store.getState('scan-credit:' + f.account + ':existing-purchase'), 100);
});

test('job IDs bind the chain set and maximum spend before work and after completion', async t => {
  const f = await fixture(t), input = request(['solana', 'bsc'], 2);
  const work = await begin(f, input);
  for (const changed of [{ ...input, maxCredits: 3 }, { ...input, maxCredits: 1 }, { ...input, chains: ['solana', 'robinhood'] }]) {
    await assert.rejects(begin(f, changed), error => error.status === 409);
  }
  await completeChainJob(f.store, work.snapshot, f.owner, work.pending, input.chains.map(chain => result(chain)));
  await assert.rejects(completedChainJob(f.store, f.account, input.id, scanTerms({ ...input, maxCredits: 3 }), f.owner), error => error.status === 409);
  const replay = await completedChainJob(f.store, f.account, input.id, scanTerms({ ...input, chains: ['bsc', 'solana'] }), f.owner);
  assert.equal(replay.cost, 2, 'chain order does not alter a requested set');
});

test('identical job IDs in different accounts cannot read each other’s reports', async t => {
  const f = await fixture(t), input = request();
  await finish(f, input);
  assert.equal(await completedChainJob(f.store, 'account-b', input.id, scanTerms(input), f.owner), null);
});

test('legacy last-result migration preserves existing balances and binds later replay terms separately', async t => {
  const input = request(['solana', 'bsc'], 3);
  const legacy = { freeUsed: true, day: today, used: 4, spent: 8,
    last: { id: input.id, cost: 2, results: input.chains.map(chain => result(chain, 'historical')) } };
  const f = await fixture(t, legacy);
  const snapshot = await chainBillingState(f.store, f.account, today);
  assert.equal(await migrateLastChainJob(f.store, snapshot, f.owner), true);
  const archived = await completedChainJob(f.store, f.account, input.id, scanTerms(input), f.owner);
  assert.equal(archived.cost, 2);
  assert.equal(archived.debit, 0);
  assert.equal(archived.terms.maxCredits, null, 'do not invent the missing historical authorization');
  assert.equal(archived.replayTerms.maxCredits, 3);
  assert.equal(await migrateLastChainJob(f.store, await chainBillingState(f.store, f.account, today), f.owner), false);
  await finish(f, request());
  const current = await chainBillingState(f.store, f.account, today);
  assert.equal(current.state.spent, 9);
  assert.equal(current.state.used, 4);
  await assert.rejects(completedChainJob(f.store, f.account, input.id, scanTerms({ ...input, maxCredits: 4 }), f.owner), error => error.status === 409);
  assert.deepEqual((await completedChainJob(f.store, f.account, input.id, scanTerms(input), f.owner)).results, legacy.last.results);
});

test('empty and failed chains consume neither credits nor the one-time free scan', async t => {
  const f = await fixture(t, { freeUsed: false, day: '', used: 0, spent: 0 });
  const input = request(['solana', 'bsc']);
  const job = await finish(f, input, [{ chain: 'solana', tokens: [] }, { chain: 'bsc', tokens: [], error: 'Feed unavailable' }]);
  assert.equal(job.cost, 0);
  assert.equal(job.free, 0);
  assert.match(job.results[0].error, /No usable token results/);
  assert.equal((await chainBillingState(f.store, f.account, today)).state.freeUsed, false);
  assert.equal((await completedChainJob(f.store, f.account, input.id, scanTerms(input), f.owner)).cost, 0);
});

test('a partial failure uses quoted included/free allowances before paid credits', async t => {
  const f = await fixture(t, { freeUsed: false, day: today, used: 32, spent: 0 });
  const input = request(['solana', 'bsc', 'robinhood']);
  const job = await finish(f, input, [result('solana'), result('bsc'), { chain: 'robinhood', tokens: [], error: 'Unavailable' }], scanTiers[3]);
  assert.equal(job.included, 1);
  assert.equal(job.free, 1);
  assert.equal(job.cost, 0);
  const current = await chainBillingState(f.store, f.account, today);
  assert.equal(current.state.used, 33);
  assert.equal(current.state.freeUsed, true);
  assert.equal((await chainBillingState(f.store, f.account, '2026-11-28')).state.used, 0);
});

test('a pending retry cannot raise the first accepted quote when an allowance expires', async t => {
  const f = await fixture(t, { freeUsed: true, day: today, used: 0, spent: 0 }), input = request(['solana'], 1);
  await begin(f, input, scanTiers[3]);
  await assert.rejects(begin(f, input, scanTiers[0]), /updated quote/);
  assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 0);
});

test('expired or replaced leases cannot commit a report debit', async t => {
  for (const replacement of ['expired', 'another-owner']) {
    const f = await fixture(t), input = request(), work = await begin(f, input);
    if (replacement === 'expired') f.sqlite.prepare('UPDATE leases SET expires=unixepoch()-1 WHERE name=?').run(f.key);
    else f.sqlite.prepare('UPDATE leases SET owner=? WHERE name=?').run(replacement, f.key);
    await assert.rejects(completeChainJob(f.store, work.snapshot, f.owner, work.pending, [result()]), error => error.status === 409);
    assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 0);
    assert.equal((await f.store.getState(work.pending.key)).status, 'pending');
  }
});

test('a concurrent completion invalidates an older balance snapshot instead of overdrawing it', async t => {
  const f = await fixture(t, { freeUsed: true, day: today, used: 0, spent: 99 });
  const one = await begin(f, request()), two = await begin(f, request());
  const outcomes = await Promise.allSettled([
    completeChainJob(f.store, one.snapshot, f.owner, one.pending, [result('solana', 'one')]),
    completeChainJob(f.store, two.snapshot, f.owner, two.pending, [result('solana', 'two')]),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 100);
  await assert.rejects(begin(f, request()), error => error.status === 402);
});

test('a late failing attempt cannot overwrite a result completed by the replacement lease owner', async t => {
  const f = await fixture(t), input = request(), older = await begin(f, input);
  const originalOwner = f.owner;
  f.owner = crypto.randomUUID();
  f.sqlite.prepare('UPDATE leases SET owner=? WHERE name=?').run(f.owner, f.key);
  const newest = await finish(f, input, [result('solana', 'completed-once')]);
  const late = await completeChainJob(f.store, older.snapshot, originalOwner, older.pending, [{ chain: 'solana', tokens: [], error: 'Old failure' }]);
  assert.deepEqual(late.results, newest.results);
  assert.equal(late.cost, 1);
  assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 1);
});

test('a failed database completion stores neither a completed report nor a debit, and its retry charges once', async t => {
  const f = await fixture(t), input = request(), work = await begin(f, input);
  f.sqlite.exec("CREATE TRIGGER fail_completion BEFORE UPDATE ON system_state WHEN json_extract(NEW.value_json,'$.status')='completed' BEGIN SELECT RAISE(ABORT,'database failure'); END");
  await assert.rejects(completeChainJob(f.store, work.snapshot, f.owner, work.pending, [result()]), /database failure/);
  assert.equal((await f.store.getState(work.pending.key)).status, 'pending');
  assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 0);
  f.sqlite.exec('DROP TRIGGER fail_completion');
  await finish(f, input);
  assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 1);
});

test('an unexpected legacy balance change fences an in-flight report completion', async t => {
  const f = await fixture(t), input = request(), work = await begin(f, input);
  await f.store.putState(f.key, { freeUsed: true, day: today, used: 0, spent: 5 });
  await assert.rejects(completeChainJob(f.store, work.snapshot, f.owner, work.pending, [result()]), error => error.status === 409);
  assert.equal((await chainBillingState(f.store, f.account, today)).state.spent, 5);
});

test('manual payment receipts remain idempotent and reject an expired lease', async t => {
  const f = await fixture(t), receipt = 'scan-credit:' + f.account + ':new-signature';
  assert.equal(await insertLeasedCreditReceipt(f.store, f.key, f.owner, receipt, 3), true);
  assert.equal(await insertLeasedCreditReceipt(f.store, f.key, f.owner, receipt, 3), false);
  f.sqlite.prepare('UPDATE leases SET expires=0 WHERE name=?').run(f.key);
  await assert.rejects(insertLeasedCreditReceipt(f.store, f.key, f.owner, receipt + '-other', 3), error => error.status === 409);
  assert.equal(await f.store.getState(receipt + '-other'), null);
});

test('verified invoice receipt and removal are atomic, fenced and recoverable after a failed batch', async t => {
  const f = await fixture(t), invoiceKey = 'scan-invoice:' + f.account + ':wallet:single', reference = 'invoice-reference';
  const receiptKey = 'scan-credit:' + f.account + ':paid-signature';
  const args = { leaseName: f.key, owner: f.owner, invoiceKey, reference, receiptKey, value: 3 };
  await f.store.putState(invoiceKey, { reference, lamports: 15000000 });
  f.sqlite.exec("CREATE TRIGGER fail_invoice_delete BEFORE DELETE ON system_state WHEN OLD.key LIKE 'scan-invoice:%' BEGIN SELECT RAISE(ABORT,'delete failed'); END");
  await assert.rejects(settleLeasedInvoice(f.store, args), /delete failed/);
  assert.equal(await f.store.getState(receiptKey), null);
  assert.ok(await f.store.getState(invoiceKey));
  f.sqlite.exec('DROP TRIGGER fail_invoice_delete');
  f.sqlite.prepare('UPDATE leases SET owner=? WHERE name=?').run('replacement', f.key);
  await assert.rejects(settleLeasedInvoice(f.store, args), error => error.status === 409);
  assert.equal(await f.store.getState(receiptKey), null);
  assert.ok(await f.store.getState(invoiceKey));
  args.owner = 'replacement';
  assert.equal(await settleLeasedInvoice(f.store, args), true);
  assert.equal(await f.store.getState(receiptKey), 3);
  assert.equal(await f.store.getState(invoiceKey), null);
  assert.equal(await settleLeasedInvoice(f.store, args), true);
  assert.equal(await f.store.getState(receiptKey), 3);
});
