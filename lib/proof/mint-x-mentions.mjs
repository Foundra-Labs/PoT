import { postReferences, postTradeClaim } from './buyer-evidence.mjs';
import { claimsForMint } from './claim-chain.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { exactMintPattern, exactMintQuery } from './x-mint-query.mjs';

const day = 86_400_000;
const pageSize = 10;
const postId = /^[1-9][0-9]{12,19}$/;

function containsMint(value, mintPattern) {
  return typeof value === 'string' && mintPattern.test(value);
}

function referencesMint(row, mintPattern) {
  return containsMint(row?.text, mintPattern) || containsMint(row?.note_tweet?.text, mintPattern) ||
    [row?.entities, row?.note_tweet?.entities].some(entities => Array.isArray(entities?.urls) &&
      entities.urls.some(url => containsMint(url?.expanded_url, mintPattern) || containsMint(url?.unwound_url, mintPattern)));
}

/** Only exact-mint links and public interaction counts leave this parser; post bodies are never returned or stored. */
export function findMintMentionLinks(body, mint, from, to) {
  if (!isMintAddress(mint)) throw new Error('Invalid mint.');
  const rows = Array.isArray(body?.data) ? body.data : body?.meta?.result_count === 0 ? [] : null;
  if (!rows || rows.length > pageSize || !Number.isInteger(body.meta?.result_count) ||
      body.meta.result_count !== rows.length || (body.errors != null && !Array.isArray(body.errors))) {
    throw new Error('Invalid X search response.');
  }
  const pattern = exactMintPattern(mint);
  const matches = new Map();
  for (const row of rows) {
    const created = typeof row?.created_at === 'string' ? Date.parse(row.created_at) : NaN;
    if (typeof row?.id !== 'string' || !postId.test(row.id) ||
        !Number.isFinite(created) || created < from || created > to ||
        !referencesMint(row, pattern)) continue;
    const likes = row.public_metrics?.like_count, reposts = row.public_metrics?.retweet_count;
    const metrics = [likes, reposts].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000)
      ? { likes, reposts } : null;
    const referenceText = [row.text, row.note_tweet?.text, ...(Array.isArray(row.entities?.urls) ? row.entities.urls : []),
      ...(Array.isArray(row.note_tweet?.entities?.urls) ? row.note_tweet.entities.urls : [])]
      .flatMap(value => typeof value === 'string' ? [value] : [value?.expanded_url, value?.unwound_url])
      .filter(value => typeof value === 'string').join(' ');
    const claims = claimsForMint(referenceText, mint);
    const trade = postTradeClaim({ match: 'address', excerpt: referenceText }, mint);
    const references = postReferences(referenceText, mint);
    const tx = trade?.signature || (references.signatures.length === 1 ? references.signatures[0] : null);
    const users = new Map((Array.isArray(body?.includes?.users) ? body.includes.users : []).map(user => [user?.id, user]));
    const user = users.get(row.author_id);
    const followers = user?.public_metrics?.followers_count;
    const joined = Date.parse(user?.created_at || '');
    const name = typeof user?.name === 'string' ? user.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';
    const handle = typeof user?.username === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(user.username) ? user.username : '';
    const author = Number.isSafeInteger(followers) && followers >= 0 && Number.isFinite(joined)
      ? { followers, joinedAt: new Date(joined).toISOString(), ...(name ? { name } : {}), ...(handle ? { handle } : {}) } : null;
    const postText = typeof row?.note_tweet?.text === 'string' && row.note_tweet.text.trim() ? row.note_tweet.text : row?.text;
    const clean = typeof postText === 'string' ? postText.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
    const excerpt = clean.length > 280 ? clean.slice(0, 279).trimEnd() + '…' : clean;
    matches.set(row.id, {
      id: row.id, createdAt: new Date(created).toISOString(), ...(metrics ? { metrics } : {}),
      ...(excerpt ? { excerpt } : {}),
      ...(author ? { author } : {}),
      ...(claims.length ? { claims } : {}), ...(tx ? { tx } : {}),
    });
  }
  const partial = rows.length === pageSize || Boolean(body.meta.next_token || body.errors?.length);
  return { matches: [...matches.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), partial };
}

/** 1x under 10K followers, then 1.5x, 2x, and 3x. A missing count stays at 1x. */
export function mentionInfluence(followers) {
  const count = Number(followers);
  if (!Number.isFinite(count) || count < 10_000) return 1;
  if (count < 100_000) return 1.5;
  if (count < 1_000_000) return 2;
  return 3;
}

/**
 * Shared spotlight and list order.
 * score = (likes + reposts) * influence. Ties keep the newer post.
 * Last 24h wins; an empty day widens to 7 days, then the whole sample.
 */
export function rankMintPosts(matches, now = Date.now()) {
  const rows = (Array.isArray(matches) ? matches : []).filter(row => row && typeof row.id === 'string');
  const age = row => now - Date.parse(row.createdAt || '');
  const day = rows.filter(row => Number.isFinite(age(row)) && age(row) >= 0 && age(row) <= 86_400_000);
  const week = rows.filter(row => Number.isFinite(age(row)) && age(row) >= 0 && age(row) <= 7 * 86_400_000);
  const pool = day.length ? day : week.length ? week : rows;
  const score = row => ((Number(row.metrics?.likes) || 0) + (Number(row.metrics?.reposts) || 0)) * mentionInfluence(row.author?.followers);
  return [...pool].sort((a, b) => score(b) - score(a) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/** Observational sample. Missing author fields are omitted rather than filled in. */
export function mentionSummary(matches, now = Date.now()) {
  const rows = Array.isArray(matches) ? matches : [];
  const buckets = new Map();
  for (const row of rows) {
    const at = Date.parse(row?.createdAt || '');
    if (!Number.isFinite(at)) continue;
    const hour = new Date(at).toISOString().slice(0, 13);
    buckets.set(hour, (buckets.get(hour) || 0) + 1);
  }
  const volume = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hour, count]) => ({ hour, count }));
  const ranked = rows.filter(row => row?.metrics).map(row => ({
    id: row.id,
    engagement: row.metrics.likes + row.metrics.reposts,
    href: 'https://x.com/i/status/' + row.id,
    followers: row.author?.followers ?? null,
    joinedAt: row.author?.joinedAt ?? null,
  })).sort((a, b) => b.engagement - a.engagement).slice(0, 5);
  const known = rows.filter(row => row?.author);
  const young = known.filter(row => {
    const age = now - Date.parse(row.author.joinedAt);
    return row.author.followers < 100 || (Number.isFinite(age) && age < 30 * 86_400_000);
  });
  return {
    volume,
    ranked,
    lowFollower: known.length ? { count: young.length, sample: known.length } : null,
  };
}

/**
 * @param {string} mint
 * @param {{token?: string, reserve: () => Promise<unknown>, get?: typeof fetch, now?: () => number}} settings
 */
export async function readMintXMentions(mint, { token, reserve, get = fetch, now = Date.now }) {
  if (!isMintAddress(mint)) return { kind: 'invalid' };
  if (!token) return { kind: 'unconfigured' };
  const at = now();
  const to = Math.floor(at / 1000) * 1000 - 15_000;
  const from = to - 7 * day + 120_000;
  const stamp = date => new Date(date).toISOString();
  const url = new URL('https://api.x.com/2/tweets/search/recent');
  url.search = new URLSearchParams({
    query: exactMintQuery(mint),
    max_results: String(pageSize), sort_order: 'recency',
    start_time: stamp(from).replace('.000Z', 'Z'), end_time: stamp(to).replace('.000Z', 'Z'),
    'tweet.fields': 'created_at,entities,note_tweet,public_metrics',
    expansions: 'author_id',
    'user.fields': 'created_at,name,public_metrics,username',
  }).toString();
  try {
    await reserve();
    const response = await get(url, {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(4500),
    });
    if (response.status === 429) return { kind: 'limited' };
    if (!response.ok) return { kind: 'unavailable' };
    const evidence = findMintMentionLinks(await response.json(), mint, from, to);
    return { kind: 'mentions', mint, checkedAt: stamp(at), from: stamp(from), to: stamp(to), ...evidence };
  } catch (error) {
    return { kind: error?.status === 429 ? 'limited' : 'unavailable' };
  }
}

/** Provider and site-reserve failures stay on the card. Only a per-IP cap is a 429. */
export function publicMentionResult(result, error) {
  if (error?.status === 429 && error.scope === 'ip') {
    const retryMinutes = Number.isSafeInteger(error.retryMinutes) && error.retryMinutes > 0 ? error.retryMinutes : 1;
    return { status: 429, body: { kind: 'limited', retryMinutes } };
  }
  if (result?.kind === 'mentions') return { status: 200, body: result };
  return { status: 200, body: { kind: 'unavailable', line: 'X source unavailable' } };
}

export function createMintXMentionCache(now = Date.now) {
  const entries = new Map();
  const pending = new Map();
  return async (mint, /** @type {(() => Promise<any>) | null} */ load = null) => {
    const prior = entries.get(mint);
    if (prior && prior.until > now()) return prior.result;
    if (prior) entries.delete(mint);
    if (!load) return null;
    if (pending.has(mint)) return pending.get(mint);
    if (pending.size >= 8) return { kind: 'limited' };
    const job = Promise.resolve().then(load).then(result => {
      if (result.kind === 'mentions') {
        entries.set(mint, { until: now() + 300_000, result });
        if (entries.size > 64) entries.delete(entries.keys().next().value);
      }
      return result;
    }).finally(() => pending.delete(mint));
    pending.set(mint, job);
    return job;
  };
}
