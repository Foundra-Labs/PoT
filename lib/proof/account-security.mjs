import { decode58 } from './core.mjs';
import { verifyWalletSignature } from './wallet.mjs';
import { canonicalJson } from './store.mjs';

function walletBytes(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const bytes = decode58(text);
  if (bytes.length !== 32) throw new Error('Enter a valid Solana wallet public address.');
  return bytes;
}

// Exact 32-byte key match. Whitespace around the configured address is ignored.
// A different key, a prefix, or a missing allowlist is not admin.
export function isOperatorWallet(address, env) {
  return isDevWallet(address, env?.POT_DEMO === '1' ? env.POT_ALPHA_ADMIN_WALLET : env?.POT_DEV_WALLET);
}

export function isDevWallet(address, configured) {
  try {
    if (!configured || !String(configured).trim()) return false;
    const left = walletBytes(configured), right = walletBytes(address);
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= left[i] ^ right[i];
    return diff === 0;
  } catch { return false; }
}

export function adminAccessProblem(status, body) {
  if (status === 401 && body?.error === 'staging_session_expired') {
    return { kind: 'staging', message: 'Staging sign-in expired, reload to sign in again' };
  }
  if (status === 401) return { kind: 'signin', message: typeof body?.error === 'string' && body.error ? body.error : 'Sign in with the dev wallet to open the admin panel. The wallet signs a message, not a transaction.' };
  if (status === 403) return { kind: 'wallet', message: typeof body?.error === 'string' && body.error ? body.error : 'This wallet has member access. Select your dev wallet in your wallet app, then verify the new sign-in. Buying credits will not unlock the admin panel.' };
  return null;
}

/** Consume one domain-bound proof. Linking additionally requires the initiating signed-in wallet. */
export async function consumeWalletProof(store, { nonce, signature, origin, currentWallet = null }, now = Date.now()) {
  if (typeof nonce !== 'string' || !/^[a-f0-9-]{36}$/i.test(nonce) || !Array.isArray(signature) || signature.length !== 64 ||
      !signature.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new Error('Invalid sign-in response.');
  const key = 'challenge:' + nonce, challenge = await store.getState(key);
  if (!challenge || challenge.origin !== origin || !Number.isFinite(challenge.expires) || challenge.expires <= now ||
      typeof challenge.message !== 'string' || challenge.message.length > 2000 || !['signin', 'link'].includes(challenge.purpose) ||
      (challenge.purpose === 'link' && (!currentWallet || challenge.requestingWallet !== currentWallet)) ||
      !await verifyWalletSignature(challenge.address, challenge.message, signature)) throw new Error('Expired or invalid wallet proof.');
  const consumed = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, canonicalJson(challenge));
  if (consumed.meta.changes !== 1) throw new Error('This wallet proof has already been used.');
  return challenge;
}
