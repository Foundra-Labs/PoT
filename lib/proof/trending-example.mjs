import { coinGeckoPlan, ONCHAIN, requestUrl } from './coingecko-onchain.mjs';
import { isMintAddress } from './mint-quick-check.mjs';

const recentPool = 72 * 60 * 60_000;
export const trendTtl = 15 * 60_000;
const reservedMints = new Set([
  'So11111111111111111111111111111111111111112', // wrapped SOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

const text = (v, length) => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, length) : '';

const PROFANE_STEMS = ['fuck', 'shit', 'bitch', 'cunt', 'nigger', 'nigga', 'faggot', 'asshole', 'pussy', 'whore', 'slut', 'porn'];
const PROFANE_WORDS = new Set([...PROFANE_STEMS, 'dick', 'cock', 'fag', 'bastard', 'penis']);
const VOWELS = 'aeiou';

function normalizedTrendText(value) {
  return String(value || '').toLowerCase()
    .replace(/3/g, 'e')
    .replace(/[1!]/g, 'i')
    .replace(/0/g, 'o')
    .replace(/[@4]/g, 'a')
    .replace(/[$5]/g, 's')
    .replace(/7/g, 't')
    .replace(/[=*]/g, '\0');
}

function vowelForms(text) {
  const slots = [];
  for (let i = 0; i < text.length; i++) if (text[i] === '\0') slots.push(i);
  if (!slots.length) return [text];
  if (slots.length > 3) return [...VOWELS].map(vowel => text.replaceAll('\0', vowel));
  const chars = [...text];
  const forms = [];
  const walk = index => {
    if (index === slots.length) { forms.push(chars.join('')); return; }
    for (const vowel of VOWELS) {
      chars[slots[index]] = vowel;
      walk(index + 1);
    }
  };
  walk(0);
  return forms;
}

function blockedTrendText(text) {
  const hit = token => Boolean(token) && (PROFANE_WORDS.has(token) || PROFANE_STEMS.some(stem => token.includes(stem)));
  const tokens = text.split(/[^a-z]+/).filter(Boolean);
  return tokens.some(hit) || hit(text.replace(/[^a-z]/g, ''));
}

/** Whole-word or unambiguous stem after leet and separator stripping. A row is dropped, never masked. */
export function profaneTrendName(name, symbol) {
  return [name, symbol].some(value => vowelForms(normalizedTrendText(value)).some(blockedTrendText));
}
function allowTrendImage(value) {
  if (typeof value !== 'string' || value.length > 300) return '';
  try {
    const host = new URL(value).hostname;
    return host === 'coin-images.coingecko.com' || host === 'assets.geckoterminal.com' ? value : '';
  } catch { return ''; }
}
function numeric(v) {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v))) return null;
  const result = Number(v);
  return Number.isFinite(result) ? result : null;
}

/** Pick from provider-ranked pools. Never treat the result as a safety or buy rating. */
export function selectTrendingExamples(body, observedAt) {
  if (!Array.isArray(body?.data) || !Array.isArray(body?.included)) throw Error('Invalid trending response.');
  const tokens = new Map(body.included.filter(row => row?.type === 'token').map(row => [row.id, row.attributes]));
  const eligible = [];
  for (const item of body.data.slice(0, 20)) {
    const baseId = item?.relationships?.base_token?.data?.id;
    const base = tokens.get(baseId);
    const mint = base?.address;
    const data = item?.attributes;
    if (!isMintAddress(mint) || baseId !== 'solana_' + mint || reservedMints.has(mint) || !isMintAddress(data?.address)) continue;
    const name = text(base.name, 70), symbol = text(base.symbol, 24);
    const liquidityUsd = numeric(data.reserve_in_usd), volume1hUsd = numeric(data.volume_usd?.h1);
    if ((!name && !symbol) || profaneTrendName(name, symbol) || liquidityUsd === null || liquidityUsd < 5000 || volume1hUsd === null || volume1hUsd <= 0) continue;
    const createdAt = typeof data.pool_created_at === 'string' ? Date.parse(data.pool_created_at) : NaN;
    const change = numeric(data.price_change_percentage?.h1);
    const priceUsd = numeric(data.base_token_price_usd);
    eligible.push({ mint, pool: data.address, name, symbol, liquidityUsd, volume1hUsd,
      change1h: change !== null && change >= -100 ? change : null,
      priceUsd: priceUsd !== null && priceUsd > 0 ? priceUsd : null,
      imageUrl: allowTrendImage(base.image_url),
      createdAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : '',
      recentlyCreated: Number.isFinite(createdAt) && createdAt <= observedAt && observedAt - createdAt <= recentPool });
  }
  const shortlist = new Map();
  for (const pick of [...eligible.filter(row => row.recentlyCreated), ...eligible]) {
    if (!shortlist.has(pick.mint)) shortlist.set(pick.mint, pick);
    if (shortlist.size === 3) break;
  }
  return [...shortlist.values()];
}

/** @param {{proKey?: string, get?: typeof fetch, now?: () => number}} [options] */
export async function readTrendingExample({ proKey, get = fetch, now = Date.now } = {}) {
  const plans = proKey ? [coinGeckoPlan({ pro: proKey }), coinGeckoPlan({})] : [coinGeckoPlan({})];
  let returned = false;
  for (const plan of plans) {
    try {
      const path = plan.tier === 'pro' ? ONCHAIN.trendingPools : '/networks/solana/trending_pools';
      const url = requestUrl(plan, { path, query: { include: 'base_token', duration: '1h', page: '1' } });
      const headers = new Headers({ accept: 'application/json' });
      if (plan.header) headers.set(plan.header, plan.key);
      const response = await get(url, { headers, redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(2400) });
      if (!response.ok) continue;
      const body = await response.json();
      const observedAt = now();
      const picks = selectTrendingExamples(body, observedAt);
      returned = true;
      if (picks.length) return { kind: 'featured', source: plan.tier === 'pro' ? 'CoinGecko' : 'GeckoTerminal',
        observedAt, expiresAt: observedAt + trendTtl, picks };
    } catch { /* A public source can cover a temporary Pro outage. */ }
  }
  return { kind: returned ? 'no-pick' : 'unavailable' };
}

const key = 'alpha-trending-example:v2';
const negativeMs = 45_000;

/** Only a non-empty featured snapshot may be served again. Empty and failed reads are not fresh. */
export function trendingCacheable(result, now = Date.now) {
  return result?.kind === 'featured' && Array.isArray(result.picks) && result.picks.length > 0 &&
    Number.isFinite(result.expiresAt) && result.expiresAt > now;
}

/** Shared Worker storage prevents each visitor from making another provider call. */
function negativeHit(entry, now) {
  return Boolean(entry && !trendingCacheable(entry.result, now) && Number.isFinite(entry.negativeUntil) && now < entry.negativeUntil);
}

export async function loadTrendingExample(store, reserve, load, now = Date.now) {
  const fresh = entry => entry && trendingCacheable(entry.result, now());
  let saved = await store.getState(key);
  if (fresh(saved)) return saved.result;
  if (negativeHit(saved, now())) return saved.result;
  const lock = key + ':lock', owner = crypto.randomUUID();
  if (!await store.acquire(lock, owner, 12)) return { kind: 'busy' };
  try {
    saved = await store.getState(key);
    if (fresh(saved)) return saved.result;
    if (negativeHit(saved, now())) return saved.result;
    await reserve();
    const result = await load();
    if (trendingCacheable(result, now())) await store.putState(key, { until: result.expiresAt, result });
    else await store.putState(key, { negativeUntil: now() + negativeMs, result: result?.kind === 'featured' ? { kind: 'unavailable' } : (result || { kind: 'unavailable' }) });
    return result;
  } finally {
    await store.release(lock, owner);
  }
}
