import { isMintAddress } from './mint-quick-check.mjs';
import { isSignature } from './scan-payment.mjs';

export function validCardId(value) {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

function once(params) {
  const keys = [...params.keys()];
  return keys.length === new Set(keys).size;
}

/** Briefing, paged holdings, revoke construction or verification, or a stored card. */
export function validWalletHealthQuery(params) {
  if (!once(params)) return false;
  const keys = [...params.keys()];
  if (params.has('id') || params.has('card') || params.has('red') || params.has('amber') || params.has('green') || params.has('delegates')) {
    if (!validCardId(params.get('id') || '')) return false;
    const allowed = new Set(['id', 'share']);
    if (keys.some(key => !allowed.has(key))) return false;
    const share = params.get('share');
    return share == null || share === '1';
  }
  if (!isMintAddress(params.get('address') || '')) return false;
  if (params.has('preview')) {
    return params.get('preview') === '1' && keys.length === 2 && keys.includes('address');
  }
  if (params.has('signature')) {
    return keys.length === 4 && params.get('revoke') === '1' &&
      isMintAddress(params.get('account')) && isSignature(params.get('signature'));
  }
  const allowed = new Set(['address', 'offset', 'account', 'revoke', 'share']);
  if (keys.some(key => !allowed.has(key))) return false;
  const share = params.get('share');
  if (share != null && share !== '1') return false;
  const offset = params.get('offset');
  if (offset != null && !/^\d{1,4}$/.test(offset)) return false;
  const revoke = params.get('revoke');
  if (revoke != null && revoke !== '1') return false;
  const account = params.get('account');
  if (account != null && !isMintAddress(account)) return false;
  if (revoke === '1' && !account) return false;
  return true;
}

/** Free health checks follow the signed session only. An unsigned address is not a key. */
export function healthCheckWallet(signed) {
  return typeof signed?.address === 'string' ? signed.address : '';
}

/** A shareable wallet page accepts only a base58 Solana address. Anything else is blank. */
export function walletPageAddress(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return isMintAddress(text) ? text : '';
}

export function walletPageHref(value) {
  const address = walletPageAddress(value);
  return address ? '/wallet?address=' + encodeURIComponent(address) : '/wallet';
}

/** The health read runs only after the address is a base58 Solana address. */
export function walletHealthReadPath(value) {
  const address = walletPageAddress(value);
  return address ? '/api/wallet-health?address=' + encodeURIComponent(address) : '';
}
