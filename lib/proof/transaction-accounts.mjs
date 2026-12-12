// Solana balance indexes are static keys, then lookup-table writable, then readonly.
// jsonParsed responses may already append those loaded keys. Never append them twice.
// A null result means the account list is ambiguous and must not be used to attribute money.

const supportedVersions = new Set([undefined, 'legacy', 0, 1]);

function normalizeKey(key) {
  if (typeof key === 'string') {
    return key ? { pubkey: key, signer: false, writable: undefined, source: 'transaction' } : null;
  }
  if (!key || typeof key.pubkey !== 'string' || !key.pubkey) return null;
  if (key.signer !== undefined && typeof key.signer !== 'boolean') return null;
  if (key.writable !== undefined && typeof key.writable !== 'boolean') return null;
  if (key.source !== undefined && key.source !== 'transaction' && key.source !== 'lookupTable') return null;
  return {
    pubkey: key.pubkey,
    signer: key.signer === true,
    writable: typeof key.writable === 'boolean' ? key.writable : undefined,
    source: key.source || 'transaction',
  };
}

function pubkeyList(value) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item)) return null;
  return value;
}

// null: field absent. undefined: present but unusable.
function loadedLists(loaded) {
  if (loaded == null) return null;
  if (typeof loaded !== 'object' || Array.isArray(loaded)) return undefined;
  const writable = pubkeyList(loaded.writable);
  const readonly = pubkeyList(loaded.readonly);
  if (!writable || !readonly) return undefined;
  return { writable, readonly };
}

function unique(keys) {
  const seen = new Set();
  for (const key of keys) {
    if (seen.has(key.pubkey)) return null;
    seen.add(key.pubkey);
  }
  return keys;
}

function appendLoaded(staticKeys, lists) {
  const loaded = [...lists.writable, ...lists.readonly];
  if (!loaded.length) return unique(staticKeys);
  const present = new Set(staticKeys.map(key => key.pubkey));
  const overlap = loaded.filter(pubkey => present.has(pubkey));
  if (!overlap.length) {
    return unique([
      ...staticKeys,
      ...lists.writable.map(pubkey => ({ pubkey, signer: false, writable: true, source: 'lookupTable' })),
      ...lists.readonly.map(pubkey => ({ pubkey, signer: false, writable: false, source: 'lookupTable' })),
    ]);
  }
  if (overlap.length !== loaded.length || loaded.length > staticKeys.length) return null;
  const start = staticKeys.length - loaded.length;
  const tail = staticKeys.slice(start);
  // Already appended, in balance order, and not pretending a lookup account signed.
  if (tail.some(key => key.signer) || tail.some((key, index) => key.pubkey !== loaded[index])) return null;
  return unique(staticKeys);
}

/**
 * Full account list for a legacy, v0, or v1 transaction.
 * Returns null when lookup-table accounts cannot be aligned.
 * @param {any} tx
 */
export function resolvedAccountKeys(tx) {
  if (!supportedVersions.has(tx?.version)) return null;
  const message = tx?.transaction?.message;
  const raw = message?.accountKeys;
  if (!Array.isArray(raw)) return null;
  const staticKeys = [];
  const embedded = [];
  for (const key of raw) {
    const entry = normalizeKey(key);
    if (!entry) return null;
    if (entry.source === 'lookupTable') {
      if (entry.signer) return null;
      embedded.push(entry);
    } else if (embedded.length) {
      return null;
    } else staticKeys.push(entry);
  }
  const lists = loadedLists(tx.meta?.loadedAddresses);
  if (lists === undefined) return null;
  if (embedded.length) {
    if (lists) {
      const expected = [...lists.writable, ...lists.readonly];
      if (embedded.length !== expected.length || embedded.some((key, index) => key.pubkey !== expected[index])) return null;
    }
    return unique([...staticKeys, ...embedded]);
  }
  if (lists) return appendLoaded(staticKeys, lists);
  if (Array.isArray(message.addressTableLookups) && message.addressTableLookups.length > 0) return null;
  return unique(staticKeys);
}

/** Account keys aligned with meta.preBalances and meta.postBalances, or null. */
export function paymentAccountKeys(tx) {
  if (!tx?.meta || tx.meta.err !== null) return null;
  const keys = resolvedAccountKeys(tx);
  const pre = tx.meta.preBalances;
  const post = tx.meta.postBalances;
  if (!keys || !Array.isArray(pre) || !Array.isArray(post) || pre.length !== keys.length || post.length !== keys.length) return null;
  if (pre.some(value => !Number.isSafeInteger(value)) || post.some(value => !Number.isSafeInteger(value))) return null;
  return keys;
}

/** Pubkey string, parsed account, or a balance index into the resolved key list. */
export function accountAddress(keys, value) {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && typeof value.pubkey === 'string' && value.pubkey) return value.pubkey;
  if (Number.isInteger(value) && value >= 0 && keys && value < keys.length) return keys[value].pubkey;
  return undefined;
}
