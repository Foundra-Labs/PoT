import { env } from 'cloudflare:workers';
import { walletAdmin } from '@/lib/proof/accounts';
import { sameOrigin } from '@/lib/proof/access';
import { sealSecret, validSettingsKey } from '@/lib/proof/private-vault.mjs';
import { researchCredential, researchKey, researchScope, runtimeResearch, type ResearchProvider } from '@/lib/proof/research-credentials';
import { getStore } from '@/lib/proof/runtime';
import { enforceRequestRate, readJsonBody } from '@/lib/proof/request-security.mjs';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'private, no-store'}});

async function statuses() {
  async function status(provider: ResearchProvider) {
    const runtime = runtimeResearch(provider);
    if (runtime.key && (provider === 'x' || runtime.model)) return {configured:true, runtime:true, model:runtime.model};
    const [saved, credential] = await Promise.all([getStore().getState(researchKey(provider)), researchCredential(provider)]);
    return {configured:Boolean(credential), runtime:false, model:credential?.model, checkedAt:credential ? saved?.checkedAt : null};
  }
  const [x, grok] = await Promise.all([status('x'), status('grok')]);
  return {ready:validSettingsKey(env.POT_SETTINGS_KEY), x, grok};
}

export async function GET(request: Request) {
  try {
    if (!await walletAdmin(request)) return reply({error:'Sign in with the configured dev wallet to manage research connections.'},403);
    return reply(await statuses());
  } catch { return reply({error:'Research connection settings are unavailable.'},503); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    if (!await walletAdmin(request)) return reply({error:'Only the verified dev wallet can save research connections.'},403);
    if (!validSettingsKey(env.POT_SETTINGS_KEY)) return reply({error:'Private settings storage is unavailable.'},503);
    const input = await readJsonBody(request,4096);
    const provider: ResearchProvider = input.provider;
    if (provider !== 'x' && provider !== 'grok') return reply({error:'Choose X or Grok.'},400);
    const runtime = runtimeResearch(provider);
    if (runtime.key && (provider === 'x' || runtime.model)) return reply({error:'This connection is managed by deployment settings.'},409);
    const key = typeof input.key === 'string' ? input.key.trim() : '';
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    if (!/^[\x21-\x7e]{16,1024}$/.test(key) || (provider === 'grok' && !/^grok-[a-zA-Z0-9.-]{1,100}$/.test(model)))
      return reply({error:provider === 'x' ? 'Enter the complete app-only Bearer Token.' : 'Enter the complete API key and a Grok model ID.'},400);
    const store = getStore();
    await enforceRequestRate(store,request,'research-connection',3,env);
    const endpoint = provider === 'x'
      ? 'https://api.x.com/2/tweets/search/recent?' + new URLSearchParams({query:'"hGenTvzmwK6VxwCsNXabhmrdiByCpENiyyxFyNYpump" -is:retweet', max_results:'10'})
      : 'https://api.x.ai/v1/models';
    let response: Response;
    try {
      response = await fetch(endpoint, {headers:{Authorization:'Bearer '+key}, redirect:'manual', signal:AbortSignal.timeout(8000)});
    } catch { return reply({error:'The provider did not respond. Try again shortly.'},503); }
    if (!response.ok) return reply({error:'The provider rejected the connection (HTTP '+response.status+'). Check credentials, API access and credits.'},422);
    const result = await response.json() as {data?: {id:string;aliases?:string[]}[]; meta?:{result_count?:number}};
    if (provider === 'grok' && !result.data?.some(entry=>entry.id===model || entry.aliases?.includes(model)))
      return reply({error:'That Grok model ID was absent from the models available to this key.'},422);
    if (provider === 'x' && !Array.isArray(result.data) && result.meta?.result_count !== 0)
      return reply({error:'X did not return a usable recent search result.'},422);
    const sealed = await sealSecret(key,env.POT_SETTINGS_KEY,researchScope(provider));
    await store.putState(researchKey(provider),{...sealed,...(provider === 'grok' ? {model} : {}),checkedAt:new Date().toISOString()});
    return reply(await statuses());
  } catch (error) {
    const status = (error as {status?:number})?.status;
    if (status === 403) return reply({error:'Open setup on this site to save a connection.'},403);
    if (status === 429) return reply({error:'Wait one minute before trying again.'},429);
    return reply({error:'The research connection could not be saved.'},status ?? 400);
  }
}
