// One paid health check spends one scan credit after the free daily 3. A live Pro pass covers the check instead.
import { chainBillingState } from './chain-billing.mjs';

export async function accountIdForHealth(store, signed) {
  if (!signed) return '';
  if (signed.kind === 'x' && /^[0-9a-f-]{36}$/i.test(signed.accountId || '')) return signed.accountId;
  if (typeof signed.address !== 'string') return '';
  try {
    const mapping = await store.getState('account:wallet:' + signed.address);
    return typeof mapping?.id === 'string' && /^[0-9a-f-]{36}$/i.test(mapping.id) ? mapping.id : '';
  } catch { return ''; }
}

export async function passActive(store, accountId, now = Date.now()) {
  if (!/^[0-9a-f-]{36}$/i.test(accountId || '')) return false;
  const prefix = 'scan-month:' + accountId + ':';
  const row = await store.first('SELECT MAX(CAST(value_json AS INTEGER)) expires FROM system_state WHERE key>=? AND key<?', prefix, prefix.slice(0, -1) + ';');
  return Number(row?.expires) > now;
}

/** Insert a −1 receipt only while the paid balance is at least 1. The chain-scan lease keeps this serial with ranked reports. */
export async function takeHealthCredit(store, accountId, now = Date.now()) {
  if (!/^[0-9a-f-]{36}$/i.test(accountId || '')) return false;
  const owner = crypto.randomUUID();
  const lease = 'chain-scan:' + accountId;
  if (!await store.acquire(lease, owner, 30)) return false;
  try {
    const day = new Date(now).toISOString().slice(0, 10);
    const snapshot = await chainBillingState(store, accountId, day);
    const prefix = 'scan-credit:' + accountId + ':';
    const end = prefix.slice(0, -1) + ';';
    const key = prefix + 'health:' + crypto.randomUUID();
    const result = await store.run(
      `INSERT INTO system_state(key,value_json,updated_at)
       SELECT ?, '-1', ? WHERE (
         SELECT COALESCE(SUM(CAST(value_json AS INTEGER)),0) FROM system_state WHERE key>=? AND key<?
       ) - ? >= 1`,
      key, new Date(now).toISOString(), prefix, end, snapshot.state.spent);
    return result.meta.changes === 1 ? key : '';
  } finally {
    await store.release(lease, owner);
  }
}

/** Put back the exact debit from a health check that did not finish. */
export async function refundHealthCredit(store, accountId, key) {
  if (typeof key !== 'string' || !key.startsWith('scan-credit:' + accountId + ':health:')) return false;
  if (!/^scan-credit:[0-9a-f-]{36}:health:[0-9a-f-]{36}$/i.test(key)) return false;
  const owner = crypto.randomUUID();
  const lease = 'chain-scan:' + accountId;
  if (!await store.acquire(lease, owner, 30)) return false;
  try {
    const removed = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, '-1');
    return removed.meta.changes === 1;
  } finally {
    await store.release(lease, owner);
  }
}

export async function coverHealthCheck(store, accountId, now = Date.now()) {
  if (await passActive(store, accountId, now)) return { ok: true, spent: '' };
  const spent = await takeHealthCredit(store, accountId, now);
  return spent ? { ok: true, spent } : { ok: false, spent: '' };
}
