import { env } from 'cloudflare:workers';
import { getStore } from './runtime';
import { session } from './access';
import { walletAddress } from './wallet.mjs';
import { isOperatorWallet } from './account-security.mjs';
import { canonicalJson, sha256 } from './store.mjs';
import { validXIdentity } from './x-auth.mjs';

export type WalletAccount = {
  id: string; displayName: string; primaryWallet: string; wallets: string[]; createdAt: string; updatedAt: string;
  xUserId?: string; xHandle?: string;
};
const accountKey = (id: string) => 'account:profile:' + id;
const walletKey = (address: string) => 'account:wallet:' + address;
const xKey = (xUserId: string) => 'account:x:' + xUserId;
const changed = () => Object.assign(new Error('The account changed or its update expired. Please try again.'), { status: 409 });
const nextUpdatedAt = (previous: string) => new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();

// D1 batches are transactional. Check both snapshots and leases before the first
// write; complete the matching wallet mapping in that same transaction. The second
// statement deliberately uses the new profile as its gate so expiry between SQL
// statements cannot leave only half of an association committed.
async function commitBinding(store: ReturnType<typeof getStore>, owner: string, address: string,
  account: WalletAccount, previous: WalletAccount | null = null, mapping: { id: string } | null = null) {
  const profile = accountKey(account.id), wallet = walletKey(address), value = canonicalJson(account);
  if (previous && value === canonicalJson(previous)) throw changed();
  const profileLease = previous ? ' AND EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())' : '';
  const writes = await store.db.batch([
    store.db.prepare(`INSERT INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())
      ${profileLease} AND (SELECT value_json FROM system_state WHERE key=?) IS ?
      AND (SELECT value_json FROM system_state WHERE key=?) IS ?
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`)
      .bind(profile, value, account.updatedAt, 'account-wallet:' + address, owner,
        ...(previous ? ['account-profile:' + account.id, owner] : []),
        profile, previous ? canonicalJson(previous) : null, wallet, mapping ? canonicalJson(mapping) : null),
    store.db.prepare(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE (SELECT value_json FROM system_state WHERE key=?)=?`)
      .bind(wallet, canonicalJson({ id: account.id }), account.updatedAt, profile, value),
  ]);
  if (writes[0].meta.changes !== 1) throw changed();
}

/** Read a verified association without creating a profile from a navigation request. */
export async function existingAccountForWallet(address: string): Promise<WalletAccount | null> {
  walletAddress(address);
  const store = getStore();
  const mapping = await store.getState(walletKey(address));
  if (!mapping?.id) return null;
  const account = await store.getState(accountKey(mapping.id));
  if (!account?.wallets?.includes(address)) throw new Error('Account association is unavailable.');
  return account;
}

export async function accountForWallet(address: string): Promise<WalletAccount> {
  walletAddress(address);
  const store = getStore(), owner = crypto.randomUUID(), lock = 'account-wallet:' + address;
  const prior = await store.getState(walletKey(address));
  if (prior?.id) {
    const account = await store.getState(accountKey(prior.id));
    if (!account?.wallets?.includes(address)) throw new Error('Account association is unavailable.');
    return account;
  }
  if (!await store.acquire(lock, owner, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
  try {
    const mapping = await store.getState(walletKey(address));
    if (mapping?.id) {
      const account = await store.getState(accountKey(mapping.id));
      if (!account?.wallets?.includes(address)) throw new Error('Account association is unavailable.');
      return account;
    }
    const now = new Date().toISOString();
    const account: WalletAccount = { id: crypto.randomUUID(), displayName: isOperatorWallet(address, env) ? '@ProofOfTouch' : '', primaryWallet: address, wallets: [address], createdAt: now, updatedAt: now };
    await commitBinding(store, owner, address, account);
    return account;
  } finally { await store.release(lock, owner); }
}

export async function linkAccountWallet(accountId: string, address: string) {
  walletAddress(address);
  const store = getStore(), owner = crypto.randomUUID(), locks = ['account-wallet:' + address, 'account-profile:' + accountId];
  const acquired: string[] = [];
  try {
    for (const lock of locks) {
      if (!await store.acquire(lock, owner, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
      acquired.push(lock);
    }
    let mapping = await store.getState(walletKey(address));
    if (mapping?.id && mapping.id !== accountId) {
      const otherLock = 'account-profile:' + mapping.id;
      if (!await store.acquire(otherLock, owner, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
      acquired.push(otherLock);
      return await absorbEmptyAccount(store, accountId, mapping.id, 'wallet');
    }
    const account = await store.getState(accountKey(accountId)) as WalletAccount | null;
    if (!account) throw new Error('Sign in again before linking a wallet.');
    if (account.wallets.includes(address) && mapping?.id === accountId) return account;
    if (!account.wallets.includes(address) && account.wallets.length >= 6) throw new Error('This account has reached six linked wallets.');
    const updated = {
      ...account,
      wallets: [...new Set([...account.wallets, address])],
      primaryWallet: account.primaryWallet || address,
      updatedAt: nextUpdatedAt(account.updatedAt),
    };
    await commitBinding(store, owner, address, updated, account, mapping);
    return updated;
  } finally { for (const lock of acquired.reverse()) await store.release(lock, owner); }
}

export async function existingAccountForX(xUserId: string): Promise<WalletAccount | null> {
  if (!/^\d{1,20}$/.test(xUserId)) return null;
  const store = getStore();
  const mapping = await store.getState(xKey(xUserId));
  if (!mapping?.id) return null;
  const account = await store.getState(accountKey(mapping.id)) as WalletAccount | null;
  if (!account?.xUserId || account.xUserId !== xUserId) throw new Error('Account association is unavailable.');
  return account;
}

export async function accountFromSession(signed: { kind?: string; address?: string; xUserId?: string; accountId?: string } | null) {
  if (!signed) return null;
  if (signed.kind === 'x') {
    if (!signed.xUserId || !signed.accountId) return null;
    const account = await existingAccountForX(signed.xUserId);
    return account && account.id === signed.accountId ? account : null;
  }
  if (signed.kind === 'wallet') {
    if (!signed.address || !signed.accountId) return null;
    const account = await existingAccountForWallet(signed.address);
    return account && account.id === signed.accountId ? account : null;
  }
  if (!signed.address) return null;
  return existingAccountForWallet(signed.address);
}

export const BOTH_PURCHASES = "Both accounts have purchases, so they can't be merged automatically.";
export const WALLET_HAS_PURCHASES = 'This wallet already has purchases. Sign in with this wallet, then tap Link X.';
const USDC_LATE_MS = 24 * 60 * 60 * 1000;

function purchaseError(kind: 'wallet' | 'x') {
  return kind === 'x'
    ? Object.assign(new Error(BOTH_PURCHASES), { xError: 'purchases' as const })
    : Object.assign(new Error(BOTH_PURCHASES), { code: 'wallet-purchases' });
}

function xLinkError(code: 'conflict' | 'different' | 'profile' | 'purchases') {
  const message = code === 'conflict'
    ? 'This X account is already linked to another sign-in.'
    : code === 'different'
      ? 'This account is already linked to a different X account.'
      : code === 'purchases'
        ? BOTH_PURCHASES
        : 'X did not return an account.';
  return Object.assign(new Error(message), { xError: code });
}

function purchasePrefixes(accountId: string) {
  return ['pricing-receipt:', 'scan-credit:', 'scan-month:'].map(prefix => prefix + accountId + ':');
}

function unpaidOrderCounts(order: { expires?: number; asset?: string } | null, now: number) {
  const expires = Number(order?.expires);
  if (!Number.isFinite(expires)) return true;
  const limit = order?.asset === 'USDC' ? expires + USDC_LATE_MS : expires;
  return now <= limit;
}

export async function accountHasPurchases(store: ReturnType<typeof getStore>, accountId: string, now = Date.now()) {
  for (const start of purchasePrefixes(accountId)) {
    const row = await store.first('SELECT 1 n FROM system_state WHERE key>=? AND key<? LIMIT 1', start, start.slice(0, -1) + ';');
    if (row) return true;
  }
  const orders = await store.all(
    `SELECT value_json FROM system_state WHERE key>=? AND key<? AND json_extract(value_json,'$.accountId')=?`,
    'pricing-order:', 'pricing-order;', accountId);
  for (const row of orders) {
    let order: { expires?: number; asset?: string } | null = null;
    try { order = JSON.parse(row.value_json); } catch { order = null; }
    if (unpaidOrderCounts(order, now)) return true;
  }
  return false;
}

function signInCount(account: WalletAccount) {
  return (account.xUserId ? 1 : 0) + (account.wallets?.length || 0);
}

/** Keep the account that has purchases. If neither does, the session account is the survivor. */
async function absorbEmptyAccount(store: ReturnType<typeof getStore>, sessionId: string, otherId: string, kind: 'wallet' | 'x', handle = '') {
  const sessionHas = await accountHasPurchases(store, sessionId);
  const otherHas = await accountHasPurchases(store, otherId);
  if (sessionHas && otherHas) throw purchaseError(kind);
  if (kind === 'wallet' && otherHas && !sessionHas) {
    const guard = crypto.randomUUID();
    const watch = 'chain-scan:' + otherId;
    if (!await store.acquire(watch, guard, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
    try {
      const sessionStill = await accountHasPurchases(store, sessionId);
      const otherStill = await accountHasPurchases(store, otherId);
      if (sessionStill && otherStill) throw purchaseError(kind);
      if (otherStill && !sessionStill) throw Object.assign(new Error(WALLET_HAS_PURCHASES), { code: 'wallet-has-purchases' });
    } finally { await store.release(watch, guard); }
  }
  const sessionNow = await accountHasPurchases(store, sessionId);
  const otherNow = await accountHasPurchases(store, otherId);
  if (sessionNow && otherNow) throw purchaseError(kind);
  if (kind === 'wallet' && otherNow && !sessionNow) throw Object.assign(new Error(WALLET_HAS_PURCHASES), { code: 'wallet-has-purchases' });
  const survivorId = otherNow && !sessionNow ? otherId : sessionId;
  const emptyId = survivorId === sessionId ? otherId : sessionId;
  const owner = crypto.randomUUID();
  const lease = 'chain-scan:' + emptyId;
  if (!await store.acquire(lease, owner, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
  try {
    const sessionStill = await accountHasPurchases(store, sessionId);
    const otherStill = await accountHasPurchases(store, otherId);
    if (sessionStill && otherStill) throw purchaseError(kind);
    if ((otherStill && !sessionStill ? otherId : sessionId) !== survivorId) {
      throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
    }
    const survivor = await store.getState(accountKey(survivorId)) as WalletAccount | null;
    const empty = await store.getState(accountKey(emptyId)) as WalletAccount | null;
    if (!survivor || !empty) throw new Error('Sign in again before linking a wallet.');
    if (empty.xUserId && survivor.xUserId && empty.xUserId !== survivor.xUserId) throw xLinkError('conflict');
    const wallets = [...new Set([...(survivor.wallets || []), ...(empty.wallets || [])])];
    if (wallets.length > 6) throw new Error('This account has reached six linked wallets.');
    const xUserId = survivor.xUserId || empty.xUserId;
    const updated: WalletAccount = {
      ...survivor,
      wallets,
      primaryWallet: survivor.primaryWallet || empty.primaryWallet || wallets[0] || '',
      xUserId,
      xHandle: kind === 'x' && handle ? handle : (survivor.xUserId ? survivor.xHandle : empty.xHandle),
      updatedAt: nextUpdatedAt(survivor.updatedAt),
    };
    const stamp = new Date().toISOString();
    const write = (key: string, value: unknown) => store.db.prepare(
      `INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)
       ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`).bind(key, canonicalJson(value), stamp);
    const statements = [write(accountKey(survivorId), updated)];
    for (const item of empty.wallets || []) statements.push(write(walletKey(item), { id: survivorId }));
    if (empty.xUserId) statements.push(write(xKey(empty.xUserId), { id: survivorId }));
    if (survivor.xUserId && survivor.xUserId !== empty.xUserId) statements.push(write(xKey(survivor.xUserId), { id: survivorId }));
    statements.push(store.db.prepare('DELETE FROM system_state WHERE key=?').bind(accountKey(emptyId)));
    await store.db.batch(statements);
    return updated;
  } finally { await store.release(lease, owner); }
}

export async function unlinkSignIn(accountId: string, which: { kind: 'x' | 'wallet'; address?: string }) {
  const store = getStore();
  const account = await store.getState(accountKey(accountId)) as WalletAccount | null;
  if (!account) throw new Error('Sign in again before linking a wallet.');
  if (signInCount(account) <= 1) throw Object.assign(new Error('Keep at least one way to sign in.'), { code: 'last-sign-in' });
  if (which.kind === 'x') {
    if (!account.xUserId) return account;
    const xUserId = account.xUserId;
    const updated = { ...account, xUserId: undefined, xHandle: undefined, updatedAt: nextUpdatedAt(account.updatedAt) };
    await store.putState(accountKey(accountId), updated);
    await store.run('DELETE FROM system_state WHERE key=?', xKey(xUserId));
    return updated;
  }
  const address = which.address || '';
  if (!account.wallets.includes(address)) return account;
  const wallets = account.wallets.filter(item => item !== address);
  const updated = {
    ...account,
    wallets,
    primaryWallet: account.primaryWallet === address ? (wallets[0] || '') : account.primaryWallet,
    updatedAt: nextUpdatedAt(account.updatedAt),
  };
  await store.putState(accountKey(accountId), updated);
  await store.run('DELETE FROM system_state WHERE key=?', walletKey(address));
  return updated;
}

async function commitXLink(store: ReturnType<typeof getStore>, owner: string, xUserId: string,
  account: WalletAccount, previous: WalletAccount | null, mapping: { id: string } | null) {
  const profile = accountKey(account.id), x = xKey(xUserId), value = canonicalJson(account);
  const profileLease = previous ? ' AND EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())' : '';
  const writes = await store.db.batch([
    store.db.prepare(`INSERT INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())
      ${profileLease} AND (SELECT value_json FROM system_state WHERE key=?) IS ?
      AND (SELECT value_json FROM system_state WHERE key=?) IS ?
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`)
      .bind(profile, value, account.updatedAt, 'account-x:' + xUserId, owner,
        ...(previous ? ['account-profile:' + account.id, owner] : []),
        profile, previous ? canonicalJson(previous) : null, x, mapping ? canonicalJson(mapping) : null),
    store.db.prepare(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE (SELECT value_json FROM system_state WHERE key=?)=?`)
      .bind(x, canonicalJson({ id: account.id }), account.updatedAt, profile, value),
  ]);
  if (writes[0].meta.changes !== 1) throw changed();
}

async function withXLocks(xUserId: string, accountId: string | null, work: (store: ReturnType<typeof getStore>, owner: string) => Promise<WalletAccount>) {
  const store = getStore(), owner = crypto.randomUUID();
  const locks = accountId ? ['account-profile:' + accountId, 'account-x:' + xUserId].sort() : ['account-x:' + xUserId];
  const acquired: string[] = [];
  try {
    for (const lock of locks) {
      if (!await store.acquire(lock, owner, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
      acquired.push(lock);
    }
    return await work(store, owner);
  } finally { for (const lock of acquired.reverse()) await store.release(lock, owner); }
}

/** Attach an X id to a wallet account, or refresh the handle on the account that already has it. */
export async function linkXAccount(accountId: string, xUserId: string, handle: string) {
  if (!validXIdentity(xUserId, handle)) throw xLinkError('profile');
  return withXLocks(xUserId, accountId, async (store, owner) => {
    let mapping = await store.getState(xKey(xUserId)) as { id: string } | null;
    let account = await store.getState(accountKey(accountId)) as WalletAccount | null;
    if (mapping?.id && mapping.id !== accountId) {
      const otherLock = 'account-profile:' + mapping.id;
      if (!await store.acquire(otherLock, owner, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
      try {
        return await absorbEmptyAccount(store, accountId, mapping.id, 'x', handle);
      } finally { await store.release(otherLock, owner); }
    }
    if (!account) account = await store.getState(accountKey(accountId)) as WalletAccount | null;
    if (!account) throw xLinkError('profile');
    if (account.xUserId && account.xUserId !== xUserId) throw xLinkError('different');
    if (mapping?.id === accountId && account.xUserId === xUserId && account.xHandle === handle) return account;
    const updated = { ...account, xUserId, xHandle: handle, updatedAt: nextUpdatedAt(account.updatedAt) };
    await commitXLink(store, owner, xUserId, updated, account, mapping?.id ? mapping : null);
    return updated;
  });
}

export async function resumeXAccount(xUserId: string, handle: string) {
  if (!validXIdentity(xUserId, handle)) throw xLinkError('profile');
  try {
    const existing = await existingAccountForX(xUserId);
    if (existing) return existing.xHandle === handle ? existing : linkXAccount(existing.id, xUserId, handle);
  } catch (error) {
    if ((error as { xError?: string }).xError) throw error;
    throw xLinkError('profile');
  }
  try {
    return await withXLocks(xUserId, null, async (store, owner) => {
      const mapping = await store.getState(xKey(xUserId)) as { id: string } | null;
      if (mapping?.id) {
        const account = await store.getState(accountKey(mapping.id)) as WalletAccount | null;
        if (!account || account.xUserId !== xUserId) throw xLinkError('profile');
        return account;
      }
      const now = new Date().toISOString();
      const account: WalletAccount = {
        id: crypto.randomUUID(), displayName: '', primaryWallet: '', wallets: [],
        createdAt: now, updatedAt: now, xUserId, xHandle: handle,
      };
      await commitXLink(store, owner, xUserId, account, null, null);
      return account;
    });
  } catch (error) {
    const existing = await existingAccountForX(xUserId).catch(() => null);
    if (existing) return existing;
    throw error;
  }
}

export async function walletActor(request: Request) {
  const signed = await session(request);
  if (!signed) return null;
  if (signed.kind === 'x') {
    const account = await accountFromSession(signed);
    if (!account) return null;
    return { address: '', account, admin: false, x: { id: signed.xUserId as string, handle: account.xHandle || signed.xHandle as string } };
  }
  const account = await accountForWallet(signed.address);
  return { address: signed.address as string, account, admin: isOperatorWallet(signed.address, env) };
}

export async function walletAdmin(request: Request) {
  const signed = await session(request);
  if (!signed || signed.kind === 'x') return false;
  return isOperatorWallet(signed.address, env);
}

export async function saveAccountName(actor: NonNullable<Awaited<ReturnType<typeof walletActor>>>, value: unknown) {
  if (typeof value !== 'string' || value.trim().length > 40 || /[\u0000-\u001f]/.test(value)) throw new Error('Use a display name of up to 40 characters.');
  const store = getStore(), owner = crypto.randomUUID(), lock = 'account-profile:' + actor.account.id;
  if (!await store.acquire(lock, owner, 30)) throw Object.assign(new Error('Account update in progress. Try again.'), { status: 429 });
  try {
    const latest = await store.getState(accountKey(actor.account.id)) as WalletAccount | null;
    const x = 'x' in actor ? actor.x : undefined;
    const owns = x ? latest?.xUserId === x.id : Boolean(latest?.wallets.includes(actor.address));
    if (!latest || !owns) throw changed();
    const updated = { ...latest, displayName: value.trim(), updatedAt: nextUpdatedAt(latest.updatedAt) };
    const written = await store.run(`UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND value_json=?
      AND EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())`,
      canonicalJson(updated), updated.updatedAt, accountKey(latest.id), canonicalJson(latest), lock, owner);
    if (written.meta.changes !== 1) throw changed();
    return updated;
  } finally { await store.release(lock, owner); }
}

const LINK_TTL = 10 * 60 * 1000;
const linkKey = (hash: string) => 'account-link:' + hash;

function linkTokenBytes(token: string) {
  return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token);
}

export async function tokenWalletHasPurchases(store: ReturnType<typeof getStore>, tokenAccountId: string, address: string) {
  const mapping = await store.getState(walletKey(address)) as { id?: string } | null;
  if (!mapping?.id || mapping.id === tokenAccountId) return false;
  if (!(await accountHasPurchases(store, mapping.id))) return false;
  return !(await accountHasPurchases(store, tokenAccountId));
}

export async function retargetSession(fromId: string, toId: string) {
  if (!fromId || fromId === toId) return;
  const store = getStore();
  const rows = await store.all('SELECT key, value_json FROM system_state WHERE key>=? AND key<?', 'session:', 'session;');
  for (const row of rows) {
    let value: { accountId?: string } | null = null;
    try { value = JSON.parse(row.value_json); } catch { value = null; }
    if (value?.accountId === fromId) await store.putState(row.key, { ...value, accountId: toId });
  }
}

export async function issueLinkToken(store: ReturnType<typeof getStore>, accountId: string, now = Date.now()) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const expires = now + LINK_TTL;
  await store.putState(linkKey(await sha256(token)), { accountId, expires });
  return { token, expires };
}

export async function readLinkToken(store: ReturnType<typeof getStore>, token: string, now = Date.now()) {
  if (!linkTokenBytes(token)) return { error: 'replay' as const };
  const row = await store.getState(linkKey(await sha256(token))) as { accountId?: string; expires?: number } | null;
  if (!row?.accountId) return { error: 'replay' as const };
  if (!Number.isFinite(row.expires) || (row.expires as number) <= now) return { error: 'expired' as const };
  return { accountId: row.accountId, expires: row.expires as number };
}

export async function consumeLinkToken(store: ReturnType<typeof getStore>, token: string, accountId = '', now = Date.now()) {
  if (!linkTokenBytes(token)) throw Object.assign(new Error('replay'), { code: 'replay', status: 400 });
  const key = linkKey(await sha256(token));
  const raw = await store.first('SELECT value_json FROM system_state WHERE key=?', key) as { value_json?: string } | null;
  if (!raw?.value_json) throw Object.assign(new Error('replay'), { code: 'replay', status: 400 });
  let row: { accountId?: string; expires?: number } | null = null;
  try { row = JSON.parse(raw.value_json); } catch { row = null; }
  if (!row?.accountId) throw Object.assign(new Error('replay'), { code: 'replay', status: 400 });
  if (!Number.isFinite(row.expires) || (row.expires as number) <= now) throw Object.assign(new Error('expired'), { code: 'expired', status: 400 });
  if (accountId && accountId !== row.accountId) throw Object.assign(new Error('account'), { code: 'account', status: 400 });
  const deleted = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, raw.value_json);
  if (deleted.meta.changes !== 1) throw Object.assign(new Error('replay'), { code: 'replay', status: 400 });
  return row.accountId;
}
