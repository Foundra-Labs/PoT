import {checkAlertBatch} from './setup-alerts';
import {reconcileScanPayments} from './scan-checkout';
import {directory} from './identity-live';
import {configuredRpc} from './rpc-config';
import {getStore,settings} from './runtime';
import {runTick} from './engine.mjs';
import {investigate,rpcRequest} from './live';
export async function tick(){await checkAlertBatch();await reconcileScanPayments();await directory();const config=settings();config.dedicatedRpc=Boolean(await configuredRpc());await getStore().run("DELETE FROM system_state WHERE ((key LIKE 'challenge:%' OR key LIKE 'session:%' OR key LIKE 'batch:%' OR key LIKE 'explorer:%' OR key LIKE 'terminal-session:%') AND json_extract(value_json,'$.expires') < ?) OR (key LIKE 'auth-rate:v1:%' AND updated_at < ?)",Date.now(),new Date(Date.now()-86400000).toISOString());return runTick({store:getStore(),config,rpc:(method:string,params:unknown[])=>rpcRequest(method,params,config.rpcUrl),scan:(input:string,onTransaction:(tx:any)=>Promise<void>)=>investigate(input,{rpcUrl:config.rpcUrl,onTransaction}),discoverProfiles:async()=>{const r=await fetch('https://api.dexscreener.com/token-profiles/latest/v1',{signal:AbortSignal.timeout(8000)});if(!r.ok)throw new Error('Discovery feed unavailable.');const data=await r.json();return Array.isArray(data)?data:[];}});}
