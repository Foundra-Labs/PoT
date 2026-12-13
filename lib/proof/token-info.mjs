import { coinGeckoPlan, requestUrl } from './coingecko-onchain.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { ANALYST_BUDGET_REASON, isAnalystBudgetError } from './request-security.mjs';

export const TOKEN_INFO_TTL_MS = 5 * 60 * 1000;
export const COINGECKO_CREDIT = 'Data by CoinGecko API';
export const GECKOTERMINAL_CREDIT = 'Data by GeckoTerminal';
export const POWERED_BY_COINGECKO = 'Powered by CoinGecko API';
export const DATA_VIA_COINGECKO_GT = 'Data via CoinGecko API (GeckoTerminal)';
const IMAGE_HOSTS = new Set(['coin-images.coingecko.com', 'assets.geckoterminal.com']);
const SCORE_KEYS = ['pool', 'transaction', 'creation', 'info', 'holders'];

export function tokenInfoKey(mint) {
  return 'cg-token-info:v1:' + mint;
}

export function allowlistedImage(value) {
  if (typeof value !== 'string' || value.length > 300) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (!IMAGE_HOSTS.has(url.hostname)) return null;
  if (/placeholder|missing|no[-_]?image|default\.(?:png|svg|webp|jpe?g)/i.test(url.pathname)) return null;
  return url.toString();
}

function text(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function percent(value) {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
}

function socials(attrs) {
  const links = [];
  const handle = typeof attrs.twitter_handle === 'string' ? attrs.twitter_handle.replace(/^@/, '').trim() : '';
  const twitterHandle = /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : null;
  if (twitterHandle) links.push({ label: 'X', url: 'https://x.com/' + twitterHandle });
  const sites = Array.isArray(attrs.websites) ? attrs.websites : [];
  let website = null;
  for (const site of sites.slice(0, 3)) {
    if (typeof site !== 'string' || site.length > 200 || site.startsWith('http:')) continue;
    try {
      const url = new URL(site);
      if (url.protocol === 'https:' && !url.username && !url.password) {
        links.push({ label: url.hostname, url: url.toString() });
        if (!website) website = url.toString();
      }
    } catch { /* skip */ }
  }
  const telegramRaw = typeof attrs.telegram_handle === 'string' ? attrs.telegram_handle.replace(/^@/, '').trim() : '';
  const telegram = /^[A-Za-z0-9_]{5,32}$/.test(telegramRaw) ? telegramRaw : null;
  if (telegram) links.push({ label: 'Telegram', url: 'https://t.me/' + telegram });
  let discord = null;
  if (typeof attrs.discord_url === 'string' && attrs.discord_url.length <= 200) {
    try {
      const url = new URL(attrs.discord_url);
      const parts = url.pathname.split('/').filter(Boolean);
      const code = url.protocol === 'https:' && !url.username && !url.password && url.hostname === 'discord.gg' ? parts[0]
        : url.protocol === 'https:' && url.hostname === 'discord.com' && parts[0] === 'invite' ? parts[1] : '';
      if (code && /^[A-Za-z0-9-]{2,32}$/.test(code)) {
        discord = url.origin + url.pathname;
        links.push({ label: 'Discord', url: discord });
      }
    } catch { /* skip */ }
  }
  return { links, twitterHandle, website, telegram, discord };
}

/** Parsed Token Info. The description and other free text are dropped. */
export function parseTokenInfo(body) {
  const attrs = body?.data?.attributes;
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return null;
  if (!isMintAddress(attrs.address)) return null;
  const name = text(attrs.name, 80);
  const symbol = text(attrs.symbol, 16);
  if (!name && !symbol) return null;
  const holdersRaw = attrs.holders;
  let holders = null;
  if (holdersRaw && typeof holdersRaw === 'object' && !Array.isArray(holdersRaw)) {
    const count = Number(holdersRaw.count);
    const updated = typeof holdersRaw.last_updated === 'string' && Number.isFinite(Date.parse(holdersRaw.last_updated))
      ? new Date(holdersRaw.last_updated).toISOString() : null;
    const distribution = holdersRaw.distribution_percentage;
    const top10 = distribution && typeof distribution === 'object' ? percent(distribution.top_10) : null;
    if (Number.isSafeInteger(count) && count >= 0 && updated) {
      holders = { count, lastUpdated: updated, top10 };
    }
  }
  const gtScore = typeof attrs.gt_score === 'number' && Number.isFinite(attrs.gt_score) ? attrs.gt_score : null;
  const details = attrs.gt_score_details;
  const gtDetails = {};
  if (gtScore !== null && details && typeof details === 'object') {
    for (const key of SCORE_KEYS) {
      const value = Number(details[key]);
      if (Number.isFinite(value) && value >= 0 && value <= 100) gtDetails[key] = value;
    }
  }
  const authority = value => value === 'yes' || value === 'no' ? value : null;
  const holding = percent(attrs.developer_holding_percentage);
  const honeypot = attrs.is_honeypot === true || attrs.is_honeypot === 'true' ? true
    : attrs.is_honeypot === false || attrs.is_honeypot === 'false' ? false : null;
  const verified = attrs.gt_verified === true;
  const project = socials(attrs);
  const launch = attrs.launchpad_details && typeof attrs.launchpad_details === 'object' ? {
    completed: attrs.launchpad_details.completed === true,
    completedAt: typeof attrs.launchpad_details.completed_at === 'string' && Number.isFinite(Date.parse(attrs.launchpad_details.completed_at))
      ? new Date(attrs.launchpad_details.completed_at).toISOString() : null,
    graduation: percent(attrs.launchpad_details.graduation_percentage),
  } : null;
  return {
    address: attrs.address,
    name,
    symbol,
    imageUrl: allowlistedImage(attrs.image_url),
    holders,
    gtScore: gtScore === null ? null : Math.round(gtScore * 10) / 10,
    gtDetails,
    gtVerified: verified,
    mintAuthority: authority(attrs.mint_authority),
    freezeAuthority: authority(attrs.freeze_authority),
    isHoneypot: honeypot,
    developerAddress: isMintAddress(attrs.developer_address) ? attrs.developer_address : null,
    developerHolding: holding,
    launchpad: launch,
    socials: project.links,
    twitterHandle: project.twitterHandle,
    website: project.website,
    telegram: project.telegram,
    discord: project.discord,
    categories: Array.isArray(attrs.categories) ? attrs.categories.filter(item => typeof item === 'string' && item.trim()).slice(0, 6).map(item => item.trim().slice(0, 40)) : [],
  };
}

export function tokenInfoPath(mint, tier) {
  return (tier === 'geckoterminal' ? '' : '/onchain') + '/networks/solana/tokens/' + mint + '/info';
}

function infoCredit(tier) {
  return tier === 'geckoterminal'
    ? { attribution: GECKOTERMINAL_CREDIT, sourceUrl: 'https://www.geckoterminal.com' }
    : { attribution: COINGECKO_CREDIT, sourceUrl: 'https://www.coingecko.com/en/api' };
}

export async function fetchTokenInfo(mint, credentials, fetchImpl = fetch, now = Date.now, reservePro) {
  if (!isMintAddress(mint)) return { kind: 'invalid' };
  const plan = coinGeckoPlan(credentials);
  const attempts = [];
  if (plan.tier !== 'geckoterminal') {
    let allowed = true;
    if (reservePro) {
      try { await reservePro(); }
      catch (error) {
        if (isAnalystBudgetError(error)) return { kind: 'limited', reason: ANALYST_BUDGET_REASON, retryMinutes: error.retryMinutes || 1 };
        allowed = false;
      }
    }
    if (allowed) attempts.push(plan);
  }
  if (!attempts.length || attempts[0].tier !== 'geckoterminal') attempts.push(coinGeckoPlan({}));
  const unavailable = { kind: 'unavailable', reason: 'CoinGecko token info is unavailable.' };
  for (const active of attempts) {
    try {
      const path = tokenInfoPath(mint, active.tier);
      const url = requestUrl(active, { path });
      const headers = { accept: 'application/json' };
      if (active.header && active.key) headers[active.header] = active.key;
      const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(2500) });
      if (!response?.ok) continue;
      const textBody = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
      if (typeof textBody !== 'string' || textBody.length > 200_000) continue;
      const parsed = parseTokenInfo(JSON.parse(textBody));
      if (!parsed || parsed.address !== mint) continue;
      const at = typeof now === 'function' ? now() : now;
      const tier = active.tier === 'geckoterminal' ? 'geckoterminal' : 'coingecko';
      return {
        kind: 'info', ...parsed, endpoint: path, tier, plan: active.tier,
        fetchedAt: new Date(at).toISOString(), cacheAgeSec: 0,
        ...infoCredit(tier),
      };
    } catch { /* try the public host */ }
  }
  return unavailable;
}

/**
 * @param {string} mint
 * @param {{ store?: { getState?: (key: string) => Promise<any>, putState?: (key: string, value: any) => Promise<any> }, credentials?: { pro?: string, demo?: string }, fetchImpl?: typeof fetch, now?: () => number, reservePro?: () => Promise<void> }} [options]
 */
export async function loadTokenInfo(mint, { store, credentials, fetchImpl, now = Date.now, reservePro } = {}) {
  const clock = typeof now === 'function' ? now : () => now;
  const key = tokenInfoKey(mint);
  let saved = null;
  try { saved = await store?.getState?.(key); } catch { saved = null; }
  const at = clock();
  const savedAt = Date.parse(saved?.fetchedAt || '');
  if (saved?.kind === 'info' && saved.address === mint && Number.isFinite(savedAt) && at >= savedAt && at - savedAt < TOKEN_INFO_TTL_MS) {
    return { ...saved, cacheAgeSec: Math.floor((at - savedAt) / 1000) };
  }
  const fresh = await fetchTokenInfo(mint, credentials, fetchImpl, clock, reservePro);
  if (fresh.kind === 'limited' && saved?.kind === 'info' && saved.address === mint && Number.isFinite(savedAt)) {
    return { ...saved, cacheAgeSec: Math.max(0, Math.floor((at - savedAt) / 1000)), stale: true };
  }
  if (fresh.kind === 'info') {
    try { await store?.putState?.(key, fresh); } catch { /* the live read still returns */ }
  }
  return fresh;
}
