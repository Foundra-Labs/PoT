import { APP_VERSION } from './build-info.mjs';
import { publishedDepth } from './deep-launch-live';
import {
  anchorDecision, anchorInvestigationReport, buildInvestigationReport,
  renderInvestigationHtml, renderInvestigationMarkdown,
} from './investigation-report.mjs';
import { researchCredential } from './research-credentials';
import { getStore } from './runtime';
import { reserveProviderCall, tokenPostCacheKey } from './social-live';
import { sha256 } from './store.mjs';
import { buildXEvidence, observedMintEvents, xEvidenceReceipt, type XEvidenceTable } from './x-evidence';
import { mergeSearchPosts, tokenPostQueries, type TokenPostSearch } from './x-search';

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function summaryText(body: { output?: { type?: string; content?: { type?: string; text?: string }[] }[] }) {
  return body.output?.find(row => row.type === 'message')?.content?.find(row => row.type === 'output_text')?.text ?? '';
}

async function cachedXEvidence(mint: string, symbol: unknown, observed: ReturnType<typeof observedMintEvents>) {
  let cashtag: string | null = null;
  try { cashtag = tokenPostQueries(mint, symbol).cashtag; } catch { return null; }
  const store = getStore();
  const exact = await store.getState(tokenPostCacheKey(mint, null));
  if (!exact?.result || exact.result.status === 'unconfigured') return null;
  let search = exact.result as TokenPostSearch;
  if (cashtag) {
    const ticker = await store.getState(tokenPostCacheKey(mint, cashtag));
    if (ticker?.result) {
      const page = ticker.result as TokenPostSearch;
      search = {
        ...search, posts: mergeSearchPosts([search.posts || [], page.posts || []]),
        tickerCoverage: page.tickerCoverage, tickerFrom: page.from, tickerTo: page.to, tickerStale: page.stale,
        tickerStatus: page.status, tickerCapped: page.capped, tickerError: page.providerError ?? null, tickerRateLimited: Boolean(page.rateLimited),
      };
    }
  }
  return xEvidenceReceipt(buildXEvidence({ mint, search, cashtag, collisions: cashtag ? null : undefined, observed }), null);
}

async function summarizeInvestigation(report: {
  gaps: string[];
  claims: { id: string; status: string; text: string; citations: { url: string; at: string }[] }[];
}) {
  const credential = await researchCredential('grok');
  if (!credential?.key || !credential.model) return { status: 'unconfigured' as const };
  const cited = report.claims.filter(item => item.citations.length);
  if (!cited.length) return { status: 'skipped' as const, reason: 'No cited item is available to summarize.' };
  const model = credential.model;
  const store = getStore();
  const key = 'investigation-grok:v1:' + await sha256({
    model, gaps: report.gaps,
    claims: report.claims.map(item => [item.id, item.status, item.text, item.citations.map((cite: { url: string }) => cite.url)]),
  });
  const cached = await store.getState(key);
  if (cached?.status === 'available' && cached.model === model) return cached;
  const owner = crypto.randomUUID();
  if (!await store.acquire(key + ':lock', owner, 30)) return { status: 'unavailable' as const, error: 'A summary for this report is already running.' };
  try {
    const prior = await store.getState(key);
    if (prior?.status === 'available' && prior.model === model) return prior;
    await reserveProviderCall('grok');
    const response = await fetch('https://api.x.ai/v1/responses', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + credential.key },
      body: JSON.stringify({
        model, store: false, max_output_tokens: 500,
        input: [
          { role: 'system', content: 'Summarize only the investigation claims in the user JSON. Cite only the citation URLs on those claims. Use the observed, inferred, or unknown status already on each claim. Do not claim ownership, control, or intent. Do not add posts, signatures, wallets, or mints that are not in the input. Return JSON only: {"summary":"...","citations":["https://..."]}' },
          { role: 'user', content: JSON.stringify({ gaps: report.gaps, claims: report.claims.map(item => ({ id: item.id, status: item.status, text: item.text, citations: item.citations.map((cite: { url: string; at: string }) => ({ url: cite.url, at: cite.at })) })) }) },
        ],
      }),
    });
    if (response.status === 429) return { status: 'unavailable' as const, error: 'Grok daily call allowance or rate limit was reached.' };
    if (!response.ok) return { status: 'unavailable' as const, error: 'Grok summary unavailable.' };
    const body = await response.json() as { usage?: unknown; output?: { type?: string; content?: { type?: string; text?: string }[] }[] };
    await store.putState('mint-provider-reads:' + crypto.randomUUID(), { provider: 'grok', usage: body.usage ?? null, at: new Date().toISOString() });
    const raw = summaryText(body).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    let parsed: { summary?: unknown; citations?: unknown };
    try { parsed = JSON.parse(raw); } catch { return { status: 'unavailable' as const, error: 'Grok summary could not be read.' }; }
    const result = { status: 'available' as const, summary: parsed.summary, citations: parsed.citations, model, at: new Date().toISOString() };
    await store.putState(key, result);
    return result;
  } catch (error) {
    const limited = (error as { status?: number })?.status === 429;
    return { status: 'unavailable' as const, error: limited ? 'Grok daily call allowance or rate limit was reached.' : 'Grok summary unavailable.' };
  } finally { await store.release(key + ':lock', owner); }
}

export async function publishInvestigationReport(tokenCase: {
  kind?: string; address?: string; depth?: unknown; xEvidence?: { table?: XEvidenceTable }; metadata?: Record<string, { symbol?: string }>;
}, options: { includeNarrative?: boolean; allowNarrative?: boolean; commit?: string; generatedAt?: string } = {}) {
  if (tokenCase?.kind !== 'token' || !tokenCase.address || !MINT.test(tokenCase.address)) throw new Error('Open a token case to prepare an investigation report.');
  const store = getStore();
  const depth = tokenCase.depth ?? await publishedDepth(tokenCase.address);
  const symbol = tokenCase.metadata?.[tokenCase.address]?.symbol;
  const xEvidence = tokenCase.xEvidence?.table ? tokenCase.xEvidence : await cachedXEvidence(tokenCase.address, symbol, observedMintEvents(tokenCase));
  const cased = { ...tokenCase, ...(depth ? { depth } : {}), ...(xEvidence ? { xEvidence } : {}) };
  const provenance = { appVersion: APP_VERSION, commit: options.commit || 'unrecorded', generatedAt: options.generatedAt || new Date().toISOString() };
  let narrative = null;
  if (options.includeNarrative) {
    narrative = options.allowNarrative
      ? await summarizeInvestigation(await buildInvestigationReport({ case: cased, provenance, narrative: { status: 'absent' } }))
      : { status: 'skipped' as const, reason: 'A Grok summary needs an active Pro pass or admin access. The report is complete without it.' };
  }
  const report = await buildInvestigationReport({ case: cased, provenance, narrative });
  const existing = await store.all(
    "SELECT event_id FROM evidence_log WHERE kind='investigation-report' AND subject=? AND created_at>=?",
    tokenCase.address, provenance.generatedAt.slice(0, 10) + 'T00:00:00.000Z',
  );
  const decision = anchorDecision(existing.length);
  const anchor = decision.write
    ? await anchorInvestigationReport(store, report)
    : { status: 'limit' as const, reason: decision.reason, contentHash: report.contentHash };
  return {
    contentHash: report.contentHash,
    markdown: renderInvestigationMarkdown(report, anchor),
    html: renderInvestigationHtml(report, anchor),
    document: report,
    anchor,
    narrative: report.narrative,
  };
}
