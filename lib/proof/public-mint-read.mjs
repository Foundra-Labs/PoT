import { storedFactsKey } from './explain-packet.mjs';
import { enforceAlphaDailyRate } from './request-security.mjs';

const freshMs = 60_000;

/** D1 coordinates cold reads across isolates. Older facts-only rows still feed receipts. */
export async function readPublicMint(store, mint, load, now = Date.now) {
  const key = storedFactsKey(mint);
  const readFresh = async () => {
    const row = await store.getState(key);
    const age = now() - Date.parse(row?.checkedAt ?? '');
    return row?.mint === mint && row.result?.kind === 'checked' &&
      row.result.checkedAt === row.checkedAt && age >= 0 && age < freshMs ? row.result : null;
  };
  const saved = await readFresh();
  if (saved) return saved;

  const lock = key + ':lock';
  const owner = crypto.randomUUID();
  if (!await store.acquire(lock, owner, 12)) return (await readFresh()) ?? { kind: 'busy' };
  try {
    const current = await readFresh();
    if (current) return current;
    await enforceAlphaDailyRate(store, now());
    const result = await load();
    if (result.kind === 'checked') {
      await store.putState(key, { mint, checkedAt: result.checkedAt, facts: result.facts, result }).catch(() => {});
    }
    return result;
  } finally {
    // Expired or renewed leases belong to their current owner.
    await store.run('DELETE FROM leases WHERE name=? AND owner=?', lock, owner).catch(() => {});
  }
}
