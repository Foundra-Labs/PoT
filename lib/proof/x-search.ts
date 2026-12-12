import { postReferences, postTradeClaim } from './buyer-evidence.mjs';
import { exactMintPattern, exactMintQuery } from './x-mint-query.mjs';
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CASHTAG = /^[A-Za-z][A-Za-z0-9]{0,14}$/;

export function tokenPostQueries(address: string, symbol: unknown) {
  if (!MINT.test(address)) throw Error('Choose a Solana token mint.');
  const ticker = typeof symbol === 'string' ? symbol.trim().replace(/^\$/, '') : '';
  const cashtag = CASHTAG.test(ticker) ? '$' + ticker.toUpperCase() : null;
  return {
    cashtag,
    addressQuery: exactMintQuery(address),
    cashtagQuery: cashtag ? cashtag + ' -is:retweet' : null,
  };
}

export type XPostMatch = 'address' | 'cashtag';
export type XSearchPost = {
  id: string; url: string; createdAt: string; source: 'x-api'; author: string | null;
  handle: string | null; excerpt: string; metrics: Record<string, number>;
  fetchedAt: string; match: XPostMatch; cashtagMatch: boolean; tradeClaim?: ReturnType<typeof postTradeClaim>;
  cashtags?: string[]; references?: ReturnType<typeof postReferences>;
};

export const X_METRICS = ['like_count', 'reply_count', 'retweet_count', 'quote_count', 'bookmark_count', 'impression_count'];
export const clean = (value: unknown, length: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, length) : '';

type Entities = { urls?: { expanded_url?: string; unwound_url?: string }[]; cashtags?: { tag?: string }[] };
type SearchRow = {
  id: string; text?: string; author_id?: string; created_at?: string; entities?: Entities;
  note_tweet?: { text?: string; entities?: Entities }; public_metrics?: Record<string, number>;
};

export type XSearchPage = {
  errors?: unknown[];
  data?: SearchRow[];
  includes?: { users?: { id: string; name?: string; username?: string }[] };
  meta?: { next_token?: string; result_count?: number };
};

function tickersIn(text: string) {
  return Array.from(text.matchAll(/(?:^|[^A-Za-z0-9_$])\$([A-Za-z][A-Za-z0-9]{0,14})(?![A-Za-z0-9_])/g), match => match[1].toUpperCase());
}

/** Mark an exact-mint post that also contains the ticker, even when the excerpt was truncated. */
export function markExactTicker(posts: XSearchPost[], cashtag: string | null) {
  if (!cashtag) return posts;
  const ticker = cashtag.slice(1);
  return posts.map(post => ({ ...post, cashtagMatch: (post.cashtags ?? tickersIn(post.excerpt)).includes(ticker) || post.cashtagMatch }));
}

export function searchPosts(page: XSearchPage, mint: string, cashtag: string | null, fetchedAt: string): XSearchPost[] {
  const exactMint = exactMintPattern(mint);
  const ticker = cashtag?.slice(1);
  const cashtagInText = ticker ? new RegExp(`(?:^|[^A-Za-z0-9_$])\\$${ticker}(?![A-Za-z0-9_])`, 'i') : null;
  const authors = new Map(page.includes?.users?.map(user => [user.id, user]));
  const posts: XSearchPost[] = [];
  for (const row of page.data ?? []) {
    if (!/^\d{13,20}$/.test(row.id) || !row.created_at || !Number.isFinite(Date.parse(row.created_at))) continue;
    const body = row.note_tweet?.text ?? row.text ?? '';
    const entities = [row.entities, row.note_tweet?.entities];
    const hasAddress = exactMint.test(body) || entities.some(group => group?.urls?.some(url => exactMint.test(url.expanded_url ?? '') || exactMint.test(url.unwound_url ?? '')));
    const hasCashtag = !!ticker && (cashtagInText?.test(body) || entities.some(group => group?.cashtags?.some(tag => tag.tag?.toUpperCase() === ticker)));
    if (!hasAddress && !hasCashtag) continue;
    const author = authors.get(row.author_id ?? '');
    const handle = /^[A-Za-z0-9_]{1,15}$/.test(author?.username ?? '') ? author!.username! : null;
    const cashtags = [...new Set([...tickersIn(body), ...entities.flatMap(group =>
      group?.cashtags?.flatMap(({tag}) => tag && CASHTAG.test(tag) ? [tag.toUpperCase()] : []) ?? [])])];
    const referenceText = [body, ...entities.flatMap(group =>
      group?.urls?.flatMap(url => [url.expanded_url, url.unwound_url].filter((value): value is string => Boolean(value))) ?? [])].join(' ');
    posts.push({
      id: row.id, url: 'https://x.com/' + (handle ?? 'i/web') + '/status/' + row.id,
      createdAt: row.created_at, source: 'x-api', author: clean(author?.name, 80) || null, handle,
      excerpt: clean(body, 360), metrics: Object.fromEntries(X_METRICS.flatMap(key => {
        const value = row.public_metrics?.[key];
        return typeof value === 'number' && Number.isFinite(value) ? [[key, value]] : [];
      })),
      tradeClaim: postTradeClaim({match: hasAddress ? 'address' : 'cashtag', excerpt: clean([body, ...entities.flatMap(group =>
        group?.urls?.map(url => url.unwound_url || url.expanded_url || '') ?? [])].join(' '), 4096)}, mint),
      cashtags, references: postReferences(referenceText, mint),
      fetchedAt, match: hasAddress ? 'address' : 'cashtag', cashtagMatch: hasCashtag,
    });
  }
  return posts;
}

export function mergeSearchPosts(pages: XSearchPost[][]) {
  const found = new Map<string, XSearchPost>();
  for (const post of pages.flat()) {
    const prior = found.get(post.id);
    if (!prior) { found.set(post.id, post); continue; }
    const chosen = post.match === 'address' && prior.match !== 'address' ? post : prior;
    found.set(post.id, { ...chosen, match: chosen.match === 'address' || prior.match === 'address' || post.match === 'address' ? 'address' : 'cashtag', cashtagMatch: Boolean(chosen.cashtagMatch || prior.cashtagMatch || post.cashtagMatch) });
  }
  return [...found.values()].sort((a, b) => Number(b.match === 'address') - Number(a.match === 'address') || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export type SearchCoverage = 'complete' | 'limited' | 'unavailable' | 'skipped';
export type TokenPostSearch = {
  posts: XSearchPost[];
  status: 'available' | 'partial' | 'unconfigured' | 'unavailable';
  capped: boolean;
  exactCoverage?: SearchCoverage;
  tickerCoverage?: SearchCoverage;
  checkedAt?: string; from?: string; to?: string; stale?: boolean; tickerFrom?: string; tickerTo?: string; tickerStale?: boolean;
  providerError?: string | null; rateLimited?: boolean;
  tickerStatus?: TokenPostSearch['status']; tickerCapped?: boolean; tickerError?: string | null; tickerRateLimited?: boolean;
};

export function summarizeTokenPosts(result: TokenPostSearch) {
  const exact = result.posts.filter(post => post.match === 'address');
  const tickerOnly = result.posts.filter(post => post.match === 'cashtag').length;
  const latest = exact.reduce<XSearchPost | undefined>((best, post) =>
    !best || Date.parse(post.createdAt) > Date.parse(best.createdAt) ? post : best, undefined);
  return {
    exactCount: exact.length || (result.exactCoverage === 'complete' ? 0 : null),
    exactCoverage: result.exactCoverage ?? 'unavailable',
    tickerOnlyCount: tickerOnly || (result.tickerCoverage === 'complete' ? 0 : null),
    tickerCoverage: result.tickerCoverage ?? 'unavailable',
    latestExactAt: latest?.createdAt ?? null,
    latestExactUrl: latest?.url ?? null,
    checkedAt: result.checkedAt ?? null,
    stale: result.stale ?? false,
  };
}
export type TokenPostSummary = ReturnType<typeof summarizeTokenPosts>;
