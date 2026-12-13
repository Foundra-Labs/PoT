import {env} from 'cloudflare:workers';
import {EvidenceStore} from './store.mjs';
import {openSecret} from './private-vault.mjs';
export async function configuredRpc(bindings: Cloudflare.Env = env) {
  if (bindings.POT_RPC_URL) return bindings.POT_RPC_URL;
  if (!bindings.DB || !bindings.POT_SETTINGS_KEY) return null;
  const row = await new EvidenceStore(bindings.DB).getState('secret:helius-rpc');
  return row ? openSecret(row, bindings.POT_SETTINGS_KEY) : null;
}
export async function rpcConnectionStatus(){const configured=Boolean(await configuredRpc());const row=env.DB?await new EvidenceStore(env.DB).getState('secret:helius-rpc'):null;return{configured,checkedAt:row?.checkedAt||null,slot:row?.slot||null};}
