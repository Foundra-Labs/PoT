import {env} from 'cloudflare:workers';
import {configuredRpc} from './rpc-config';
import {readRpc} from './rpc-transport.mjs';
import {holderSample, sampledAccountCreations} from './daily-conditions.mjs';

export async function dailyHolders(mints:string[], signal:AbortSignal) {
  let records:unknown = null;
  if (mints.length) try {
    const response = await fetch('https://api.jup.ag/tokens/v2/search?' + new URLSearchParams({query:mints.join(',')}), {
      signal, redirect:'manual', credentials:'omit', headers:{accept:'application/json',
        ...(env.POT_JUPITER_API_KEY?{'x-api-key':env.POT_JUPITER_API_KEY}:{})}
    });
    if (response.ok) records=await response.json();
  } catch { /* An unavailable holder statistic stays missing. */ }
  return holderSample(mints,records,Date.now()/1000);
}

export async function dailyAccounts(signal:AbortSignal) {
  const primary=await configuredRpc().catch(()=>null);
  const endpoints=[...new Set([primary,'https://solana-rpc.publicnode.com','https://api.mainnet-beta.solana.com'].filter(Boolean))];
  const rpc=(method:string,params:unknown[])=>readRpc(method,params,{endpoints,signal,timeoutMs:2200,maxAttempts:1});
  const tip=await rpc('getSlot',[{commitment:'finalized'}]);
  if (!Number.isSafeInteger(tip)||tip<2) return null;
  const slots=await rpc('getBlocks',[tip-2,tip,{commitment:'finalized'}]);
  if (!Array.isArray(slots)) return null;
  const recent=[...new Set<number>(slots.filter(slot=>Number.isSafeInteger(slot)&&slot<=tip&&slot>=tip-2))].sort((a,b)=>b-a).slice(0,2);
  const results=[];
  for (const slot of recent) {
    if (signal.aborted) break;
    const block=await rpc('getBlock',[slot,{encoding:'jsonParsed',commitment:'finalized',transactionDetails:'full',rewards:false,maxSupportedTransactionVersion:1}]).catch(()=>null);
    if (block) results.push({slot,block});
  }
  return sampledAccountCreations(results,Date.now()/1000);
}

