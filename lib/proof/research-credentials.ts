import { env } from 'cloudflare:workers';
import { openSecret, validSettingsKey } from './private-vault.mjs';
import { getStore } from './runtime';

export type ResearchProvider = 'x' | 'grok';
const config = env as unknown as Record<string, string | undefined>;
export const researchKey = (provider: ResearchProvider) => 'secret:research:' + provider;
export const researchScope = (provider: ResearchProvider) => 'research-' + provider;

export function runtimeResearch(provider: ResearchProvider) {
  return provider === 'x'
    ? { key:config.POT_X_BEARER_TOKEN, model:undefined }
    : { key:config.POT_XAI_API_KEY, model:config.POT_GROK_MODEL };
}

export async function researchCredential(provider: ResearchProvider) {
  const runtime = runtimeResearch(provider);
  if (runtime.key && (provider === 'x' || runtime.model)) return runtime;
  if (!env.DB || !validSettingsKey(env.POT_SETTINGS_KEY)) return null;
  try {
    const saved = await getStore().getState(researchKey(provider));
    if (!saved || (provider === 'grok' && typeof saved.model !== 'string')) return null;
    return {key:await openSecret(saved, env.POT_SETTINGS_KEY, researchScope(provider)), model:saved.model as string | undefined};
  } catch { return null; }
}
