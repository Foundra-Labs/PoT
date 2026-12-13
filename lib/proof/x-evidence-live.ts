import { otherMintsForTicker } from './cashtag-collisions';
import { researchCredential } from './research-credentials';
import { getStore } from './runtime';
import { reserveProviderCall, findTokenPosts } from './social-live';
import { sha256 } from './store.mjs';
import { acceptEvidenceSummary, buildXEvidence, type GrokEvidenceSummary, type ObservedChainEvent, type XEvidenceTable } from './x-evidence';
import { tokenPostQueries } from './x-search';

export async function loadTokenXEvidence(mint: string, symbol: unknown, observed: ObservedChainEvent[] = []) {
  const cashtag = tokenPostQueries(mint, symbol).cashtag;
  const collisionTask = cashtag ? otherMintsForTicker(mint, cashtag) : Promise.resolve(undefined);
  const search = await findTokenPosts(mint, symbol, Boolean(cashtag));
  const ran = search.status !== 'unconfigured';
  const collisions = ran && cashtag ? await collisionTask : undefined;
  return { search, table: buildXEvidence({ mint, search, cashtag: ran ? cashtag : null, collisions, observed }) };
}

export async function grokEvidenceConfigured() {
  const credential = await researchCredential('grok');
  return Boolean(credential?.key && credential.model);
}

function summaryText(body: { output?: { type?: string; content?: { type?: string; text?: string }[] }[] }) {
  return body.output?.find(row => row.type === 'message')?.content?.find(row => row.type === 'output_text')?.text ?? '';
}

export async function summarizeXEvidence(table: XEvidenceTable): Promise<GrokEvidenceSummary> {
  const credential = await researchCredential('grok');
  if (!credential?.key || !credential.model) return { status: 'unconfigured' };
  if (!table.rows.length) return { status: 'skipped', reason: 'No posts were retrieved to summarize.' };
  const model = credential.model;
  const store = getStore();
  const key = 'x-evidence-grok:v1:' + await sha256({ model, statement: table.coverage.statement, rows: table.rows.map(row => [row.id, row.matchType, row.link.signature, row.collision?.reason ?? '']) });
  const cached = await store.getState(key);
  if (cached?.status === 'available' && cached.model === model) return cached;
  const owner = crypto.randomUUID();
  if (!await store.acquire(key + ':lock', owner, 30)) return { status: 'unavailable', error: 'A summary for this table is already running.' };
  try {
    const prior = await store.getState(key);
    if (prior?.status === 'available' && prior.model === model) return prior;
    await reserveProviderCall('grok');
    const rows = table.rows.map(row => ({
      url: row.url, handle: row.handle, createdAt: row.createdAt, matchType: row.matchType,
      establishes: row.establishes.text, collision: row.collision?.flag ?? null,
      link: row.link.signature ? { signature: row.link.signature, text: row.link.text } : 'unverified · no on-chain link',
    }));
    const response = await fetch('https://api.x.ai/v1/responses', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + credential.key },
      body: JSON.stringify({
        model, store: false, max_output_tokens: 400,
        input: [
          { role: 'system', content: 'Summarize only the evidence rows in the user JSON. Cite only those post URLs. State the coverage limits from the coverage field. Use observed, inferred, or unknown. Do not claim ownership, control, or intent. Do not add posts, signatures, wallets, or mints that are not in the input. Return JSON only: {"summary":"...","citations":["https://x.com/..."]}' },
          { role: 'user', content: JSON.stringify({ coverage: table.coverage.statement, rows }) },
        ],
      }),
    });
    if (response.status === 429) return { status: 'unavailable', error: 'Grok daily call allowance or rate limit was reached.' };
    if (!response.ok) return { status: 'unavailable', error: 'Grok summary unavailable.' };
    const body = await response.json() as { usage?: unknown; output?: { type?: string; content?: { type?: string; text?: string }[] }[] };
    await store.putState('mint-provider-reads:' + crypto.randomUUID(), { provider: 'grok', usage: body.usage ?? null, at: new Date().toISOString() });
    const raw = summaryText(body).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    let parsed: { summary?: unknown; citations?: unknown };
    try { parsed = JSON.parse(raw); } catch { return { status: 'unavailable', error: 'Grok summary could not be read.' }; }
    const accepted = acceptEvidenceSummary(parsed.summary, parsed.citations, table.rows);
    if (!accepted.ok) return { status: 'unavailable', error: 'Grok summary was discarded because it cited something outside this table.' };
    const result: GrokEvidenceSummary = { status: 'available', summary: accepted.summary, citations: accepted.citations, model, at: new Date().toISOString() };
    await store.putState(key, result);
    return result;
  } catch (error) {
    const limited = (error as { status?: number })?.status === 429;
    return { status: 'unavailable', error: limited ? 'Grok daily call allowance or rate limit was reached.' : 'Grok summary unavailable.' };
  } finally { await store.release(key + ':lock', owner); }
}
