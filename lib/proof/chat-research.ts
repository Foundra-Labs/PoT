import { session } from './access';
import { getStore } from './runtime';
import { sha256 } from './store.mjs';
import { workspaceEntitlement } from './scanner-entitlements';

type Pair = {code:string; expires:number; wallet?:string};
const url = 'https://proofoftouch.com/setup/chat?link=';
const prefix = 'chat-mint-link:';
const day = 24 * 60 * 60 * 1000;
const validLink = /^([a-f0-9]{64})\.([a-f0-9-]{36})$/;
const openPair = (pair: Pair | null) => Boolean(pair && pair.expires > Date.now());

export async function chatPair(request: Request) {
  const identity = request.headers.get('oai-authenticated-user-id');
  if (!identity || identity.length > 256) throw Error('Connect the Proof of Touch app in ChatGPT to use investigations.');
  const hash = await sha256(identity), key = prefix + hash;
  const store = getStore();
  let pair: Pair | null = await store.getState(key);
  if (!openPair(pair)) {
    const next = {code:crypto.randomUUID(), expires:Date.now()+10*60_000};
    await store.run(`INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at
      WHERE CAST(json_extract(system_state.value_json,'$.expires') AS INTEGER) <= ?`,
      key,JSON.stringify(next),new Date().toISOString(),Date.now());
    pair = await store.getState(key);
  }
  if (!pair || !openPair(pair)) throw Error('Could not create a wallet authorization link. Try again.');
  return { wallet:pair.wallet, authorizationUrl:url+hash+'.'+pair.code, expiresAt:new Date(pair.expires).toISOString() };
}

export async function updateChatPair(request: Request, link: unknown, action?: unknown) {
  const parsed = typeof link === 'string' ? validLink.exec(link) : null;
  if (!parsed) return {status:'expired'};
  const [,hash,code] = parsed, key = prefix+hash;
  const store = getStore(), pair: Pair | null = await store.getState(key);
  if (!pair || pair.code!==code || !openPair(pair)) return {status:'expired'};
  const signed = await session(request);
  if (!signed?.address) return {status:'sign_in'};
  if (pair.wallet && pair.wallet!==signed.address) return {status:'different_wallet'};
  if (action === 'revoke' && pair.wallet) {
    await store.run('DELETE FROM system_state WHERE key=? AND value_json=?',key,JSON.stringify(pair));
    return {status:'revoked'};
  }
  if (pair.wallet) return {status:'connected',expiresAt:new Date(pair.expires).toISOString()};
  const access = await workspaceEntitlement(request,signed);
  if (!access.tools) return {status:'pass_required'};
  if (action !== 'approve') return {status:'ready'};
  const next = {...pair,expires:Math.min(Date.now()+day,signed.expires),wallet:signed.address};
  const result = await store.run('UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND value_json=?',
    JSON.stringify(next),new Date().toISOString(),key,JSON.stringify(pair));
  return result.meta.changes===1 ? {status:'connected',expiresAt:new Date(next.expires).toISOString()} : {status:'expired'};
}
