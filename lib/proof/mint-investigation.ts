import { otherMintsForTicker } from './cashtag-collisions';
import { researchCredential } from './research-credentials';
import { readActivity } from './terminal.mjs';
import { matchingTrade } from './buyer-evidence.mjs';
import { findTokenPosts, reserveProviderCall } from './social-live';
import { summarizeTokenPosts, tokenPostQueries } from './x-search';
import { buildXEvidence, type ObservedChainEvent } from './x-evidence';
import { cachedTransaction } from './wallet-live';
import { sha256 } from './store.mjs';
import { getStore } from './runtime';

export const grokConfigured = async () => Boolean(await researchCredential('grok'));

export async function investigatePosts(mint: string, symbol: string | undefined, includeTicker: boolean, observed: ObservedChainEvent[] = []) {
  const cashtag = includeTicker ? tokenPostQueries(mint, symbol).cashtag : null;
  const collisionTask = cashtag ? otherMintsForTicker(mint, cashtag) : Promise.resolve(undefined);
  const search = await findTokenPosts(mint, symbol, includeTicker);
  const summary = summarizeTokenPosts(search);
  const rows: {id:string; at:string; match:string; claim:string; signature?:string; verification:string}[] = [];
  const transactions = new Map<string, Awaited<ReturnType<typeof cachedTransaction>>>();
  for (const post of search.posts) {
    const row = { id: post.id, at: post.createdAt, match: post.match };
    const claim = post.tradeClaim;
    if (!claim) {
      rows.push({ ...row, claim: post.match === 'address' ? 'Mint reference' : 'Ticker reference',
        verification: post.match === 'address' ? 'No unambiguous wallet, direction and transaction claim could be extracted.' : 'Mint unresolved.' });
      continue;
    }
    const description = claim.wallet + ' · ' + claim.side;
    if (!transactions.has(claim.signature) && transactions.size < 3) {
      transactions.set(claim.signature, await cachedTransaction(claim.signature).catch(() => null));
    }
    const tx = transactions.get(claim.signature);
    const events = tx?.transaction?.signatures?.[0] === claim.signature ?
      readActivity([{signature: claim.signature, tx}], {wallet: claim.wallet, mint}).events : [];
    rows.push({ ...row, claim: description, signature: claim.signature,
      verification: matchingTrade(events, mint, claim) ? 'Finalized trade matches mint, direction and wallet.' :
        tx ? 'No matching decoded trade in this finalized transaction.' :
        transactions.has(claim.signature) ? 'Finalized transaction unavailable.' : 'Outside the three-signature check.' });
  }
  const ran = search.status !== 'unconfigured';
  const collisions = ran && cashtag ? (await collisionTask) ?? null : null;
  const evidence = buildXEvidence({ mint, search, cashtag: ran ? cashtag : null, collisions: ran ? collisions : undefined, observed });
  return { summary, rows, cashtag, from: search.from ?? null, to: search.to ?? null,
    tickerFrom: search.tickerFrom ?? null, tickerTo: search.tickerTo ?? null, tickerStale: search.tickerStale ?? false,
    collisions, evidence };
}
export type SocialEvidence = Awaited<ReturnType<typeof investigatePosts>>;

// Limit Grok to choosing a next evidence gap. Verification remains deterministic.
const gaps = {
  search: 'Expand the exact-mint search window.',
  signature: 'Find a finalized signature that specifies the claimed wallet and direction.',
  coverage: 'Inspect more finalized blocks for trading activity.',
  none: 'No follow-up gap selected for this sample.',
} as const;

export async function analyzeEvidence(mint: string, chain: unknown, social: SocialEvidence) {
  const credential = await researchCredential('grok');
  if (!credential?.model) return { status: 'unconfigured' as const };
  const store = getStore();
  const model = credential.model;
  const key = 'mint-grok:v1:' + await sha256({model, mint, chain, from:social.from, to:social.to});
  const cached = await store.getState(key);
  if (cached) return cached;
  const owner = crypto.randomUUID(), lock = key + ':lock';
  if (!await store.acquire(lock, owner, 30)) return { status: 'unavailable' as const };
  try {
    const prior = await store.getState(key);
    if (prior) return prior;
    await reserveProviderCall('grok');
    const response = await fetch('https://api.x.ai/v1/responses', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: {'Content-Type':'application/json', Authorization:'Bearer ' + credential.key},
      body: JSON.stringify({
        model, store: false, max_output_tokens: 256,
        input: [
          {role:'system', content:'Choose the highest-priority evidence gap from these codes only: search, signature, coverage, none. Return only its code. Never use outside data.'},
          {role:'user', content:JSON.stringify({mint, chain, exactCoverage:social.summary.exactCoverage,
            exactCount:social.summary.exactCount, references:social.rows.filter(row=>row.match==='address').map(({id,verification})=>({id,verification}))})},
        ],
      }),
    });
    if (!response.ok) throw Error('Grok unavailable');
    const body = await response.json() as {usage?: unknown; output?: {type:string; content?: {type:string; text?:string}[]}[]};
    const code = body.output?.find(row=>row.type==='message')?.content?.find(row=>row.type==='output_text')?.text?.trim();
    await store.putState('mint-provider-reads:' + crypto.randomUUID(), {provider:'grok', usage:body.usage ?? null, at:new Date().toISOString()});
    const result = code && Object.hasOwn(gaps, code) ?
      { status:'available', gap:gaps[code as keyof typeof gaps], model, at:new Date().toISOString() } : { status:'unavailable' };
    if (result.status === 'available') await store.putState(key, result);
    return result;
  } catch { return { status: 'unavailable' as const }; }
  finally { await store.release(lock, owner); }
}
