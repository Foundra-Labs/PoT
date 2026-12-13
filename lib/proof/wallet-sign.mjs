import { decode58 } from './core.mjs';

const SIGN_IN = 'solana:signIn';
const SIGN_MESSAGE = 'solana:signMessage';

export function userRejected(error) {
  const code = error && typeof error === 'object' ? error.code : undefined;
  const message = error instanceof Error ? error.message : typeof error?.message === 'string' ? error.message : '';
  return code === 4001 || /reject|cancel|declin/i.test(message);
}

function cancelled() {
  return Object.assign(new Error('Sign-in was cancelled.'), { code: 'cancelled' });
}

function bytes64(list) {
  if (!list || list.length !== 64) return null;
  const out = [];
  for (const byte of list) {
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) return null;
    out.push(byte);
  }
  return out;
}

/** 64-byte signatures from the shapes wallets actually return. */
export function signatureBytes(value) {
  if (value == null) return null;
  if (value instanceof Uint8Array) return bytes64(value);
  if (Array.isArray(value)) {
    if (value.length === 1 && value[0] && typeof value[0] === 'object') return signatureBytes(value[0].signature ?? value[0]);
    return bytes64(value);
  }
  if (typeof value === 'object') return signatureBytes(value.signature);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const decoded = decode58(trimmed);
    const as58 = bytes64(decoded);
    if (as58) return as58;
  } catch { /* Not base58. */ }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null;
  try {
    const binary = atob(trimmed);
    const raw = [];
    for (let index = 0; index < binary.length; index += 1) raw.push(binary.charCodeAt(index));
    return bytes64(raw);
  } catch { return null; }
}

function signedText(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  if (Array.isArray(value) && value.every(byte => Number.isInteger(byte))) return new TextDecoder().decode(Uint8Array.from(value));
  return '';
}

function canSign(wallet) {
  return Boolean(wallet?.features?.[SIGN_IN]?.signIn || wallet?.features?.[SIGN_MESSAGE]?.signMessage || wallet?.signIn || wallet?.signMessage);
}

async function signInOnce(wallet, input, address) {
  const feature = wallet?.features?.[SIGN_IN]?.signIn;
  if (typeof feature === 'function') {
    const out = await feature({ ...input, address });
    return Array.isArray(out) ? out[0] : out;
  }
  if (typeof wallet?.signIn === 'function') return wallet.signIn({ ...input, address });
  return null;
}

async function signMessageOnce(wallet, address, encoded) {
  const account = wallet?.accounts?.find(row => row.address === address) || wallet?.accounts?.[0];
  const feature = wallet?.features?.[SIGN_MESSAGE]?.signMessage;
  if (typeof feature === 'function' && account) {
    const out = await feature({ account, message: encoded });
    const signature = signatureBytes(out);
    if (signature) return signature;
  }
  if (typeof wallet?.signMessage === 'function') return signatureBytes(await wallet.signMessage(encoded, 'utf8'));
  return null;
}

/**
 * One sign-in. A rejected prompt stops. Any other signIn failure, or a
 * signedMessage that is not our challenge, falls through to signMessage once.
 */
export async function signSiwsOrMessage(wallet, { address, message, input, approveAgain } = {}) {
  const encoded = new TextEncoder().encode(message);
  let mismatch = false;
  if (wallet?.features?.[SIGN_IN]?.signIn || wallet?.signIn) {
    try {
      const out = await signInOnce(wallet, input || {}, address);
      if (out) {
        const signed = signedText(out.signedMessage);
        const signature = signatureBytes(out);
        if (out.signedMessage != null && signed !== message) mismatch = true;
        else if (signature) return signature;
      }
    } catch (error) {
      if (userRejected(error)) throw cancelled();
    }
  }
  if (mismatch) {
    const approved = typeof approveAgain === 'function' ? await approveAgain() : false;
    if (!approved) throw cancelled();
  }
  try {
    return await signMessageOnce(wallet, address, encoded);
  } catch (error) {
    if (userRejected(error)) throw cancelled();
    throw error;
  }
}

/** Phantom only through its own injection. A bare window.solana is not Phantom. */
export function phantomProvider(scope) {
  const injected = scope?.phantom?.solana;
  return injected && injected.isPhantom === true && canSign(injected) ? injected : null;
}

const legacyReaders = [
  ['Solflare', scope => scope?.solflare],
  ['Backpack', scope => scope?.backpack],
  ['OKX', scope => scope?.okxwallet?.solana],
  ['Coinbase', scope => scope?.coinbaseSolana],
  ['Brave', scope => scope?.braveSolana],
];

export function legacySigners(scope) {
  const found = [];
  const phantom = phantomProvider(scope);
  if (phantom) {
    if (!phantom.name) phantom.name = 'Phantom';
    found.push(phantom);
  }
  for (const [name, read] of legacyReaders) {
    const wallet = read(scope);
    if (!wallet || !canSign(wallet)) continue;
    if (!wallet.name) wallet.name = name;
    found.push(wallet);
  }
  return found;
}

export function mergeSigners(standard, legacy) {
  const names = new Set();
  const found = [];
  for (const wallet of [...(standard || []), ...(legacy || [])]) {
    const name = wallet?.name || '';
    if (!name || names.has(name) || !canSign(wallet)) continue;
    names.add(name);
    found.push(wallet);
  }
  return found;
}
