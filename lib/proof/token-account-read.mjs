import { decode58, encode58 } from './core.mjs';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const READS = new Set(['getTokenAccountsByOwner', 'getTokenLargestAccounts']);
const ACCOUNT_LEN = 165;
const RAW = /^\d{1,30}$/;
// Agave v5 removes these scan methods (-32601). A deprecated failure uses the same outcome.
const REMOVED = new Set([-32601, '-32601', 'RPC_-32601', 410, 'HTTP_410']);

function sourceUnavailable() {
  const error = new Error('source unavailable');
  error.code = 'unavailable';
  return error;
}

function removedError(error) {
  const code = error?.code;
  if (REMOVED.has(code)) return true;
  const message = String(error?.message || '');
  return /RPC_-32601/.test(message) || /\bdeprecated\b/i.test(message) || /method not found/i.test(message);
}

function pubkey(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  try { return decode58(value).length === 32; }
  catch { return false; }
}

function u32(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] * 0x1000000);
}

function u16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u64(bytes, offset) {
  let value = 0n;
  for (let index = 7; index >= 0; index -= 1) value = (value << 8n) + BigInt(bytes[offset + index]);
  return value.toString();
}

function encodeBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function rawFromUi(row) {
  const decimals = row?.decimals;
  const text = row?.uiAmountString;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  if (typeof text !== 'string' || !/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > decimals) return null;
  return (whole + fraction.padEnd(decimals, '0')).replace(/^0+(?=\d)/, '');
}

function decodeBase64(value) {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function confidentialState(data) {
  return {
    approved: data[0] === 1,
    pendingBalanceLo: encodeBase64(data.subarray(33, 97)),
    pendingBalanceHi: encodeBase64(data.subarray(97, 161)),
    availableBalance: encodeBase64(data.subarray(161, 225)),
    decryptableAvailableBalance: encodeBase64(data.subarray(225, 261)),
  };
}

function parseExtension(type, data) {
  if (type === 2 && data.length === 8) return { extension: 'transferFeeAmount', state: { withheldAmount: u64(data, 0) } };
  if (type === 5 && data.length === 295) return { extension: 'confidentialTransferAccount', state: confidentialState(data) };
  if (type === 7 && data.length === 0) return { extension: 'immutableOwner' };
  return null;
}

/** Walk the TLV after the account-type byte. A partial walk is not an empty extension list. */
function token2022Extensions(bytes) {
  if (bytes.length === ACCOUNT_LEN) return [];
  if (bytes[ACCOUNT_LEN] !== 2) return null;
  const extensions = [];
  let offset = ACCOUNT_LEN + 1;
  while (offset < bytes.length) {
    if (bytes.length - offset < 4) return 'extensions-unknown';
    const type = u16(bytes, offset);
    const length = u16(bytes, offset + 2);
    const start = offset + 4;
    if (length > bytes.length - start) return 'extensions-unknown';
    const parsed = parseExtension(type, bytes.subarray(start, start + length));
    if (!parsed) return 'extensions-unknown';
    extensions.push(parsed);
    offset = start + length;
  }
  return extensions;
}

function decodeTokenAccount(encoded, owner) {
  if (owner !== TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) return null;
  const bytes = decodeBase64(encoded);
  if (!bytes || bytes.length < ACCOUNT_LEN) return null;
  if (owner === TOKEN_PROGRAM && bytes.length !== ACCOUNT_LEN) return null;
  if (owner === TOKEN_2022_PROGRAM && bytes.length > ACCOUNT_LEN && bytes[ACCOUNT_LEN] !== 2) return null;
  const delegateTag = u32(bytes, 72);
  const nativeTag = u32(bytes, 109);
  const closeTag = u32(bytes, 129);
  const state = bytes[108];
  if ((delegateTag !== 0 && delegateTag !== 1) || (nativeTag !== 0 && nativeTag !== 1) || (closeTag !== 0 && closeTag !== 1)) return null;
  if (state !== 1 && state !== 2) return null;
  const info = {
    mint: encode58(bytes.subarray(0, 32)),
    owner: encode58(bytes.subarray(32, 64)),
    state: state === 1 ? 'initialized' : 'frozen',
    tokenAmount: { amount: u64(bytes, 64) },
    isNative: nativeTag === 1,
  };
  if (delegateTag === 1) {
    info.delegate = encode58(bytes.subarray(76, 108));
    info.delegatedAmount = { amount: u64(bytes, 121) };
  }
  if (nativeTag === 1) info.rentExemptReserve = { amount: u64(bytes, 113), decimals: 9 };
  if (closeTag === 1) info.closeAuthority = encode58(bytes.subarray(133, 165));
  if (owner === TOKEN_2022_PROGRAM && bytes.length > ACCOUNT_LEN) {
    const extensions = token2022Extensions(bytes);
    if (extensions == null) return null;
    if (extensions === 'extensions-unknown' || extensions.length) info.extensions = extensions;
  }
  return {
    program: owner === TOKEN_PROGRAM ? 'spl-token' : 'spl-token-2022',
    parsed: { info, type: 'account' },
    space: bytes.length,
  };
}

function normaliseOwned(row) {
  if (!row || typeof row !== 'object') return null;
  const data = row.account?.data;
  if (data && typeof data === 'object' && !Array.isArray(data) && data.parsed && typeof data.parsed === 'object') {
    const token = data.parsed.info?.tokenAmount;
    if (!token || typeof token !== 'object') return null;
    if (typeof token.amount === 'string' && RAW.test(token.amount)) return row;
    const amount = rawFromUi(token);
    if (!amount) return null;
    return {
      ...row,
      account: {
        ...row.account,
        data: { ...data, parsed: { ...data.parsed, info: { ...data.parsed.info, tokenAmount: { ...token, amount } } } },
      },
    };
  }
  if (Array.isArray(data) && data[1] === 'base64' && typeof data[0] === 'string') {
    const decoded = decodeTokenAccount(data[0], row.account?.owner);
    if (!decoded) return null;
    const decimals = Number.isInteger(row.decimals) ? row.decimals : row.account?.decimals;
    if (Number.isInteger(decimals) && decimals >= 0 && decimals <= 18) decoded.parsed.info.tokenAmount.decimals = decimals;
    return { ...row, account: { ...row.account, data: decoded } };
  }
  return null;
}

function normaliseLargest(row) {
  if (!row || typeof row !== 'object') return null;
  // A raw amount already on the row is today's payload, including a row a caller rejects.
  if (typeof row.amount === 'string' && RAW.test(row.amount) && typeof row.address === 'string') return row;
  if (!pubkey(row.address)) return null;
  const amount = rawFromUi(row);
  if (!amount) return null;
  return { ...row, amount };
}

function slotOf(result) {
  const current = result.context?.slot;
  if (Number.isSafeInteger(current) && current >= 0) return current;
  for (const slot of [result.context?.contextSlot, result.contextSlot, result.slot]) {
    if (Number.isSafeInteger(slot) && slot >= 0) return slot;
  }
  return null;
}

/** Return today's `{ context, value }` shape. Null means the read cannot be used. */
export function normaliseTokenAccountRead(method, result) {
  if (!READS.has(method) || !result || typeof result !== 'object' || Array.isArray(result) || !Array.isArray(result.value)) return null;
  const rows = [];
  let changed = false;
  for (const row of result.value) {
    const next = method === 'getTokenLargestAccounts' ? normaliseLargest(row) : normaliseOwned(row);
    if (next == null) return null;
    if (next !== row) changed = true;
    rows.push(next);
  }
  const slot = slotOf(result);
  const slotChanged = slot != null && !(Number.isSafeInteger(result.context?.slot) && result.context.slot >= 0);
  if (!changed && !slotChanged) return result;
  const next = { ...result, value: rows };
  if (slotChanged) next.context = { ...(result.context && typeof result.context === 'object' ? result.context : {}), slot };
  return next;
}

export async function readTokenAccounts(read, method, params, options) {
  let result;
  try {
    result = options === undefined ? await read(method, params) : await read(method, params, options);
  } catch (error) {
    if (removedError(error)) throw sourceUnavailable();
    throw error;
  }
  const normalised = normaliseTokenAccountRead(method, result);
  if (!normalised) throw sourceUnavailable();
  return normalised;
}
