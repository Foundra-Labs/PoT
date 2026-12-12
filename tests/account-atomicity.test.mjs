import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';

const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  export const env = {};
  export const fixture = { store: null };
  export function getStore() { return fixture.store; }
  export async function session() { return null; }
`);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (['cloudflare:workers', './runtime', './access'].includes(specifier)) return { url: fixtureUrl, shortCircuit: true };
  return next(specifier, context);
} });
const { accountForWallet, linkAccountWallet, saveAccountName } = await import('../lib/proof/accounts.ts');
const { fixture } = await import(fixtureUrl);
hooks.deregister();

const primary = 'So11111111111111111111111111111111111111112';
const linked = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
function database(t) {
  const db = sqliteAdapter();
  db.database.exec('CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL)');
  fixture.store = new EvidenceStore(db);
  t.after(() => db.database.close());
  return { db: db.database, store: fixture.store };
}

test('account creation rolls back its profile if writing the wallet association fails', async t => {
  const { db } = database(t);
  db.exec("CREATE TRIGGER fail_wallet BEFORE INSERT ON system_state WHEN NEW.key LIKE 'account:wallet:%' BEGIN SELECT RAISE(ABORT,'association unavailable'); END");
  await assert.rejects(accountForWallet(primary), /association unavailable/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'account:%'").get().n, 0);
  db.exec('DROP TRIGGER fail_wallet');
  const account = await accountForWallet(primary);
  assert.equal((await accountForWallet(primary)).id, account.id);
});

test('linking a wallet commits its profile and association together, including after a retry', async t => {
  const { db, store } = database(t);
  const account = await accountForWallet(primary);
  db.exec("CREATE TRIGGER fail_wallet BEFORE INSERT ON system_state WHEN NEW.key LIKE 'account:wallet:%' BEGIN SELECT RAISE(ABORT,'association unavailable'); END");
  await assert.rejects(linkAccountWallet(account.id, linked), /association unavailable/);
  assert.deepEqual((await store.getState('account:profile:' + account.id)).wallets, [primary]);
  assert.equal(await store.getState('account:wallet:' + linked), null);
  db.exec('DROP TRIGGER fail_wallet');
  await linkAccountWallet(account.id, linked);
  assert.equal((await accountForWallet(linked)).id, account.id);
  assert.deepEqual((await store.getState('account:profile:' + account.id)).wallets, [primary, linked]);
});

test('an expired or replaced identity lease cannot link a wallet or change a display name', async t => {
  const { db, store } = database(t);
  const account = await accountForWallet(primary);
  const read = store.getState.bind(store);
  let replacement = 'expired';
  store.getState = async key => {
    const value = await read(key);
    if (key === 'account:profile:' + account.id) {
      if (replacement === 'expired') db.prepare('UPDATE leases SET expires=0 WHERE name=?').run('account-profile:' + account.id);
      else db.prepare('UPDATE leases SET owner=? WHERE name=?').run('replacement-owner', 'account-profile:' + account.id);
    }
    return value;
  };
  await assert.rejects(linkAccountWallet(account.id, linked), error => error.status === 409);
  assert.deepEqual((await read('account:profile:' + account.id)).wallets, [primary]);
  assert.equal(await read('account:wallet:' + linked), null);
  replacement = 'replaced';
  await assert.rejects(saveAccountName({ account, address: primary, admin: false }, 'Late update'), error => error.status === 409);
  assert.equal((await read('account:profile:' + account.id)).displayName, '');
});

test('a new account cannot be created after its wallet lease expires', async t => {
  const { db, store } = database(t);
  const read = store.getState.bind(store);
  let checks = 0;
  store.getState = async key => {
    const value = await read(key);
    if (key === 'account:wallet:' + primary && ++checks === 2) db.prepare('UPDATE leases SET expires=0 WHERE name=?').run('account-wallet:' + primary);
    return value;
  };
  await assert.rejects(accountForWallet(primary), error => error.status === 409);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'account:%'").get().n, 0);
});
