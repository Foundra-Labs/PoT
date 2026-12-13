import { researchCredential } from './research-credentials';
import { env } from 'cloudflare:workers';
import { parsePostLink, POST_WINDOWS } from './case-signals.mjs';
import { getStore } from './runtime';
import { cachedTransaction, rpc } from './wallet-live';
import { readActivity, walletCaseSignatures } from './terminal.mjs';
import { normalizeTransferHistory } from './wallet-history.mjs';

import { clean, markExactTicker, mergeSearchPosts, searchPosts, tokenPostQueries, X_METRICS, type XSearchPage, type TokenPostSearch } from './x-search';
export type {TokenPostSearch} from './x-search';

const xCredential = async () => (await researchCredential('x'))?.key;

export const xSearchConfigured = async () => Boolean(await xCredential());

function plainExcerpt(html: string) {
  const paragraph = html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
  return clean(paragraph.replace(/<br\s*\/?\s*>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_match, entity: string) => (({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' } as Record<string, string>)[entity] || ' ')), 220);
}

export async function loadXPost(input: unknown) {
  const link = parsePostLink(input);
  const store = getStore();
  const credential = await xCredential();
  const key = 'x-post:v1:' + link.id + ':' + (credential ? 'api' : 'embed');
  const saved = await store.getState(key);
  if (saved && Date.now() - saved.at < (saved.post.source === 'post-id' ? 120000 : 900000)) return saved.post;
  let post: any = { ...link, source: 'post-id', author: null, handle: null, excerpt: null, metrics: null, fetchedAt: new Date().toISOString() };
  if (credential) {
    try {
      await reserveProviderCall('x');
      const url = new URL('https://api.x.com/2/tweets/' + link.id);
      url.searchParams.set('tweet.fields', 'created_at,public_metrics,author_id');
      url.searchParams.set('expansions', 'author_id');
      url.searchParams.set('user.fields', 'username,name');
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + credential }, redirect: 'manual', signal: AbortSignal.timeout(6000) });
      if (response.ok) {
        const data = await response.json() as any;
        const row = data.data;
        if (row?.id === link.id) {
          const author = data.includes?.users?.find((user: any) => user.id === row.author_id);
          const metrics = Object.fromEntries(X_METRICS.filter(key => Number.isFinite(row.public_metrics?.[key])).map(key => [key, row.public_metrics[key]]));
          post = { ...post, source: 'x-api', author: clean(author?.name, 80) || null, handle: clean(author?.username, 15) || null, excerpt: clean(row.text, 220), metrics, createdAt: Number.isFinite(Date.parse(row.created_at)) ? row.created_at : link.createdAt };
        }
      }
    } catch { /* The public embed can still establish the author and excerpt. */ }
  }
  if (post.source === 'post-id') {
    try {
      const url = new URL('https://publish.x.com/oembed');
      url.searchParams.set('url', link.url);
      url.searchParams.set('omit_script', '1');
      url.searchParams.set('dnt', 'true');
      const response = await fetch(url, { signal: AbortSignal.timeout(6500), redirect: 'manual' });
      if (response.ok) {
        const data = await response.json() as any;
        const profile = /^https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,15})\/?$/.exec(data.author_url || '');
        if (profile && typeof data.html === 'string') post = { ...post, source: 'x-oembed', author: clean(data.author_name, 80), handle: profile[1], excerpt: plainExcerpt(data.html) };
      }
    } catch { /* Keep the post ID time anchor with unresolved content. */ }
  }
  await store.putState(key, { at: Date.now(), post });
  return post;
}

export const tokenPostCacheKey = (mint: string, cashtag: string | null) => 'x-search:v3:' + mint + ':' + (cashtag ?? '-');

export async function reserveProviderCall(service: 'x' | 'grok') {
  const configuration = env as unknown as Record<string, string | undefined>;
  const limit = Number(configuration[service === 'x' ? 'POT_X_DAILY_SEARCH_LIMIT' : 'POT_GROK_DAILY_CALL_LIMIT'] ?? (service === 'x' ? 30 : 10));
  if (!Number.isSafeInteger(limit) || limit <= 0) throw Object.assign(Error('Daily provider limit reached.'), { status: 429 });
  const now = new Date().toISOString();
  const count = await getStore().run(
    `INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=CAST(value_json AS INTEGER)+1,updated_at=excluded.updated_at
    WHERE CAST(value_json AS INTEGER)<?`, 'mint-provider:' + service + ':' + now.slice(0,10), '1', now, limit);
  if (count.meta.changes !== 1) throw Object.assign(Error('Daily provider limit reached.'), { status: 429 });
}

async function tokenSearchPage(mint: string, symbol: unknown, ticker: boolean): Promise<TokenPostSearch> {
  const { cashtag, addressQuery, cashtagQuery } = tokenPostQueries(mint, symbol);
  const credential = await xCredential(), query = ticker ? cashtagQuery : addressQuery;
  if (!credential || !query) return { posts: [], status: 'unconfigured', capped: false };
  const store = getStore(), key = tokenPostCacheKey(mint, ticker ? cashtag : null);
  const fresh = (saved: any) => saved && Date.now() - saved.at < (saved.result.status === 'available' ? 300000 : 60000);
  let saved = await store.getState(key);
  if (fresh(saved)) return saved.result;
  const lock = key + ':lock', owner = crypto.randomUUID();
  if (!await store.acquire(lock, owner, 20)) throw Object.assign(Error('A search for this token is already running. Try again shortly.'), { status: 429 });
  try {
    saved = await store.getState(key);
    if (fresh(saved)) return saved.result;
    const now = Date.now();
    const checkedAt = new Date(now).toISOString();
    const to = new Date(Math.floor(now / 1000) * 1000 - 15000).toISOString();
    const from = new Date(Date.parse(to) - 7 * 86400000 + 120000).toISOString();
    let coverage: 'complete' | 'limited' | 'unavailable' = 'unavailable', capped = false;
    let posts: TokenPostSearch['posts'] = [];
    let status: TokenPostSearch['status'] = 'unavailable';
    let providerError: string | null = null, rateLimited = false;
    try {
      await reserveProviderCall('x');
      const url = new URL('https://api.x.com/2/tweets/search/recent');
      url.search = new URLSearchParams({
        query, max_results: '10', sort_order: 'recency', start_time: from.replace('.000',''), end_time: to.replace('.000',''),
        'tweet.fields': 'created_at,entities,note_tweet,author_id', expansions: 'author_id', 'user.fields': 'username,name',
      }).toString();
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + credential }, signal: AbortSignal.timeout(6500), redirect: 'manual' });
      if (response.status === 429) throw Object.assign(Error('X recent search rate limited.'), { status: 429 });
      if (!response.ok) throw Error('X recent search unavailable.');
      const page = await response.json() as XSearchPage;
      if (!Array.isArray(page.data) && page.meta?.result_count !== 0) throw Error('Invalid X search response.');
      posts = searchPosts(page, mint, ticker ? cashtag : null, checkedAt);
      capped = Boolean(page.meta?.next_token);
      coverage = capped || page.errors?.length ? 'limited' : 'complete';
      status = page.errors?.length ? 'partial' : 'available';
      await store.putState('mint-provider-reads:' + crypto.randomUUID(), { provider: 'x', posts: page.data?.length ?? 0, profiles: 0, at: checkedAt });
    } catch (error) {
      // Return the last dated result if the provider or daily allowance is unavailable.
      rateLimited = (error as { status?: number })?.status === 429;
      providerError = rateLimited ? 'X API rate limit or daily search allowance reached.' : 'X recent search unavailable.';
      if (saved?.result?.status !== 'unavailable' && saved?.result?.checkedAt &&
          Date.now() - Date.parse(saved.result.checkedAt) <= 86_400_000) return { ...saved.result, stale: true, providerError, rateLimited };
    }
    const result: TokenPostSearch = {
      posts, status, capped, checkedAt, from, to,
      exactCoverage: ticker ? 'skipped' : coverage,
      tickerCoverage: ticker ? coverage : 'skipped',
      providerError, rateLimited,
    };
    await store.putState(key, { at: now, result });
    return result;
  } finally { await store.release(lock, owner); }
}

export async function findTokenPosts(mint: string, symbol?: unknown, includeTicker = false): Promise<TokenPostSearch> {
  const page = await tokenSearchPage(mint, symbol, false);
  const cashtag = tokenPostQueries(mint, symbol).cashtag;
  const exact = { ...page, posts: markExactTicker(page.posts, cashtag) };
  if (!includeTicker || !cashtag || exact.status === 'unconfigured') return exact;
  if (exact.rateLimited) return { ...exact, tickerCoverage: 'unavailable', tickerStatus: 'unavailable', tickerCapped: false,
    tickerError: exact.providerError ?? 'X API rate limit or daily search allowance reached.', tickerRateLimited: true };
  const ticker = await tokenSearchPage(mint, symbol, true);
  // A mint mention found only on the cashtag page is still an exact reference. Merge keeps that match.
  return { ...exact, posts: mergeSearchPosts([exact.posts, ticker.posts]),
    tickerCoverage: ticker.tickerCoverage, tickerFrom: ticker.from, tickerTo: ticker.to, tickerStale: ticker.stale,
    tickerStatus: ticker.status, tickerCapped: ticker.capped, tickerError: ticker.providerError ?? null, tickerRateLimited: ticker.rateLimited ?? false };
}

async function readWindow(report: any, from: number, to: number, order: 'asc' | 'desc') {
  const scope = { from, to, open: to > Math.floor(Date.now() / 1000), source: 'unavailable', returned: 0, decoded: 0, capped: false, solAvailable: false };
  let transfers: any[] = [];
  let records: any[] = [];
  if (report.kind === 'wallet') {
    try {
      const result = await rpc('getTransfersByAddress', [report.address, { limit: 50, sortOrder: order, solMode: 'merged', commitment: 'finalized', filters: { blockTime: { gte: from, lte: to } } }]);
      if (!Array.isArray(result?.data)) throw Error('Transfer history unavailable.');
      transfers = normalizeTransferHistory(report.address, result.data);
      Object.assign(scope, { source: 'transfer-index', returned: result.data.length, capped: result.data.length >= 50 || Boolean(result.paginationToken), solAvailable: true });
      const signatures = walletCaseSignatures({ transfers }).slice(0, 12);
      const deadline = Date.now() + 20000;
      for (let i = 0; i < signatures.length && Date.now() < deadline; i += 2) {
        const batch = await Promise.allSettled(signatures.slice(i, i + 2).map(async signature => ({ signature, tx: await cachedTransaction(signature), window: 'post' })));
        for (const row of batch) if (row.status === 'fulfilled' && row.value.tx) records.push(row.value);
      }
      if (records.length < new Set(transfers.map(row => row.signature)).size) scope.capped = true;
    } catch { /* Try full indexed history. */ }
  }
  if (scope.source === 'unavailable') {
    try {
      const result = await rpc('getTransactionsForAddress', [report.address, { transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, limit: 40, sortOrder: order, commitment: 'finalized', filters: { status: 'succeeded', blockTime: { gte: from, lte: to }, ...(report.kind === 'wallet' ? { tokenAccounts: 'balanceChanged' } : {}) } }]);
      if (!Array.isArray(result?.data)) throw Error('Transaction history unavailable.');
      records = result.data.filter((tx: any) => tx?.transaction?.signatures?.[0] && tx.meta && !tx.meta.err).map((tx: any) => ({ signature: tx.transaction.signatures[0], tx, window: 'post' }));
      Object.assign(scope, { source: 'transaction-index', returned: result.data.length, capped: result.data.length >= 40 || Boolean(result.paginationToken) });
    } catch { /* An unavailable window is distinct from a returned empty sample. */ }
  }
  scope.decoded = records.length;
  const activity = readActivity(records, { wallet: report.kind === 'wallet' ? report.address : undefined, mint: report.kind === 'token' ? report.address : undefined });
  return { events: activity.events, transfers, scope };
}

export async function scanPostWindow(report: any, post: any, minutes: number) {
  if (!POST_WINDOWS.includes(minutes)) throw Error('Choose a supported comparison window.');
  const anchor = Math.floor(Date.parse(post.createdAt) / 1000);
  const duration = minutes * 60;
  const [before, after] = await Promise.all([readWindow(report, anchor - duration, anchor - 1, 'desc'), readWindow(report, anchor + 1, anchor + duration, 'asc')]);
  return { minutes, events: [...before.events, ...after.events], transfers: [...before.transfers, ...after.transfers], coverage: { before: before.scope, after: after.scope }, at: new Date().toISOString() };
}
