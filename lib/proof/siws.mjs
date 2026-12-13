// Sign-In With Solana. The message is built here. A client-supplied message is never used.
import { shareOrigin } from './site-origins.mjs';
import { canonicalJson, sha256 } from './store.mjs';
import { verifyWalletSignature, walletAddress } from './wallet.mjs';
import { rateSalt } from './request-security.mjs';

const STATEMENT = 'Sign in to Proof of Touch. This moves no funds. We never ask for your seed phrase or private key.';

export function linkStatement(handle) {
  return 'Link this wallet to X account @' + handle + '. Only sign if you started this from that account.';
}
export const SIWS_TTL = 5 * 60 * 1000;

export function siwsDomain(origin = shareOrigin()) {
  return new URL(origin).host;
}

export function siwsMessage({ domain, address, uri, nonce, issuedAt, expirationTime, purpose = 'signin', accountId = '', handle = '' }) {
  const statement = purpose === 'link'
    ? (/^[A-Za-z0-9_]{1,15}$/.test(handle) ? linkStatement(handle) : 'Link this wallet to your Proof of Touch account. This moves no funds.')
    : STATEMENT;
  const lines = [
    domain + ' wants you to sign in with your Solana account:',
    address,
    '',
    statement,
    '',
    'URI: ' + uri,
    'Version: 1',
    'Chain ID: mainnet',
    'Nonce: ' + nonce,
    'Issued At: ' + issuedAt,
    'Expiration Time: ' + expirationTime,
  ];
  if (purpose === 'link' && accountId) lines.push('Resources:', '- ' + accountId);
  return lines.join('\n');
}

function nonceBytes() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function newSessionToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function reject(code, status = 400) {
  return Object.assign(new Error('Sign-in was rejected.'), { status, code });
}

export function siwsPurpose(value) {
  if (value === undefined || value === 'signin') return 'signin';
  if (value === 'link') return 'link';
  throw reject('purpose');
}

export async function capWalletChallenge(store, env, address, now = Date.now()) {
  const key = 'auth-rate:v1:wallet-challenge-address:' + await sha256(rateSalt(env) + '\n' + address);
  const window = Math.floor(now / 60_000);
  const at = new Date(now).toISOString();
  const result = await store.run(`INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=json_object('window',?,'used',
      CASE WHEN json_extract(system_state.value_json,'$.window')=? THEN json_extract(system_state.value_json,'$.used')+1 ELSE 1 END), updated_at=?
    WHERE json_extract(system_state.value_json,'$.window')<>? OR json_extract(system_state.value_json,'$.used')<?`,
    key, JSON.stringify({ window, used: 1 }), at, window, window, at, window, 8);
  if (result.meta.changes !== 1) throw reject('rate', 429);
}

export async function issueWalletChallenge(store, { address, purpose = 'signin', accountId = '', handle = '', linkHash = '', origin = shareOrigin(), now = Date.now() }) {
  const checked = walletAddress(address);
  const use = siwsPurpose(purpose);
  if (use === 'link' && !/^[0-9a-f-]{36}$/i.test(accountId)) throw reject('purpose', 401);
  const domain = siwsDomain(origin);
  const nonce = nonceBytes();
  const issuedAt = new Date(now).toISOString();
  const expires = now + SIWS_TTL;
  const expirationTime = new Date(expires).toISOString();
  const message = siwsMessage({ domain, address: checked, uri: origin, nonce, issuedAt, expirationTime, purpose: use, accountId, handle });
  const row = {
    address: checked, purpose: use, origin, domain, expires, issuedAt, expirationTime, message,
    ...(use === 'link' ? { accountId, handle, linkHash } : {}),
  };
  await store.putState('challenge:' + nonce, row);
  return {
    nonce,
    message,
    input: {
      domain, address: checked, statement: use === 'link'
        ? (/^[A-Za-z0-9_]{1,15}$/.test(handle) ? linkStatement(handle) : 'Link this wallet to your Proof of Touch account. This moves no funds.')
        : STATEMENT,
      uri: origin, version: '1', chainId: 'mainnet', nonce, issuedAt, expirationTime,
      ...(use === 'link' ? { resources: [accountId] } : {}),
    },
  };
}

function signatureBytes(value) {
  if (!Array.isArray(value) || value.length !== 64 || value.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw reject('signature');
  }
  return value;
}

export async function consumeWalletChallenge(store, { address, nonce, signature, signedMessage, purpose, origin = shareOrigin(), now = Date.now() }) {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) throw reject('replay');
  const bytes = signatureBytes(signature);
  const key = 'challenge:' + nonce;
  const raw = await store.first('SELECT value_json FROM system_state WHERE key=?', key);
  if (!raw?.value_json) throw reject('replay');
  let row = null;
  try { row = JSON.parse(raw.value_json); } catch { row = null; }
  const deleted = await store.run('DELETE FROM system_state WHERE key=? AND value_json=?', key, raw.value_json);
  if (deleted.meta.changes !== 1 || !row) throw reject('replay');
  if (row.origin !== origin || row.domain !== siwsDomain(origin)) throw reject('origin');
  if (!Number.isFinite(row.expires) || row.expires <= now) throw reject('expired');
  if (row.purpose !== siwsPurpose(purpose)) throw reject('purpose');
  let claimed = '';
  try { claimed = walletAddress(address); } catch { throw reject('key'); }
  if (claimed !== row.address) throw reject('key');
  if (typeof signedMessage === 'string' && signedMessage !== row.message) throw reject('message');
  if (typeof row.message !== 'string' || row.message.length > 2000) throw reject('message');
  if (!await verifyWalletSignature(row.address, row.message, bytes)) throw reject('key');
  return row;
}
