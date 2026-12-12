/**
 * @typedef {Object} TokenProjectLink
 * @property {'x'|'website'} kind
 * @property {string} url
 * @property {'DEX Screener'|'GeckoTerminal'} source
 * @property {string} sourceUrl
 * @property {number} observedAt Unix seconds when this metadata was read.
 * @property {'provider'} provenance Current provider metadata, not historical deployment proof.
 */
/** @typedef {{sourceUrl:string, observedAt:number}} LinkObservation */

const rows = value => Array.isArray(value) ? value : [];
const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const xHosts = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const xActions = new Set(['home', 'explore', 'search', 'intent', 'share', 'settings', 'messages', 'login', 'logout', 'signup', 'tos', 'privacy', 'hashtag']);

/** Browser-safe navigation only. This helper never fetches a token-supplied URL. */
export function publicProjectUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)) return;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    // Project navigation must use a public DNS name. Never expose local hosts,
    // numeric IP forms (including normalized hex/decimal IPv4), or intranet names.
    if (!host.includes('.') || host.includes(':') || /^[\d.]+$/.test(host) ||
        /(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|onion)$/.test(host) ||
        !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)) return;
    return url.href;
  } catch { return; }
}

/** Keep supplied profile, post and community paths; never guess a project handle. */
export function xProjectUrl(value) {
  const href = publicProjectUrl(value);
  if (!href) return;
  const url = new URL(href), parts = url.pathname.split('/').filter(Boolean);
  if (!xHosts.has(url.hostname.toLowerCase()) || !parts.length || xActions.has(parts[0].toLowerCase())) return;
  if (parts[0] === 'i') {
    if (!(parts[1] === 'communities' && /^\d+$/.test(parts[2] || '')) &&
        !(parts[1] === 'web' && parts[2] === 'status' && /^\d+$/.test(parts[3] || ''))) return;
  } else if (!/^[A-Za-z0-9_]{1,25}$/.test(parts[0])) return;
  return href;
}

/** @param {unknown[]} candidates @param {'DEX Screener'|'GeckoTerminal'} source @param {LinkObservation} observation @returns {TokenProjectLink[]} */
function projectLinks(candidates, source, observation) {
  const sourceUrl = publicProjectUrl(observation.sourceUrl);
  if (!sourceUrl || !Number.isFinite(observation.observedAt) || observation.observedAt <= 0) return [];
  const result = new Map();
  for (const candidate of candidates) {
    const row = record(candidate), raw = row.url;
    const url = row.kind === 'x' ? xProjectUrl(raw) : publicProjectUrl(raw);
    if (!url) continue;
    const onX = xHosts.has(new URL(url).hostname.toLowerCase());
    if (onX && !xProjectUrl(url)) continue;
    const kind = onX ? 'x' : row.kind === 'website' ? 'website' : undefined;
    if (!kind || result.has(url)) continue;
    result.set(url, { kind, url, source, sourceUrl, observedAt: observation.observedAt, provenance: 'provider' });
    if (result.size === 8) break;
  }
  return [...result.values()];
}

/** @param {unknown} value @param {LinkObservation} observation @returns {TokenProjectLink[]} */
export function parseDexProjectLinks(value, observation) {
  const info = record(value);
  return projectLinks([
    ...rows(info.socials).flatMap(item => {
      const row = record(item), type = String(row.type || row.label || '').toLowerCase();
      return ['twitter', 'x'].includes(type) || xProjectUrl(row.url) ? [{ kind: 'x', url: row.url }] : [];
    }),
    ...rows(info.websites).map(item => ({ kind: 'website', url: typeof item === 'string' ? item : record(item).url })),
    ...rows(info.links).flatMap(item => {
      const row = record(item), label = String(row.type || row.label || '').toLowerCase();
      return xProjectUrl(row.url) ? [{ kind: 'x', url: row.url }] :
        ['website', 'web', 'official website'].includes(label) ? [{ kind: 'website', url: row.url }] : [];
    }),
  ], 'DEX Screener', observation);
}

/** @param {unknown} value @param {LinkObservation} observation @returns {TokenProjectLink[]} */
export function parseGeckoProjectLinks(value, observation) {
  const info = record(value);
  const handle = typeof info.twitter_handle === 'string' ? info.twitter_handle.replace(/^@/, '').trim() : '';
  const twitter = /^[A-Za-z0-9_]{1,25}$/.test(handle) ? 'https://x.com/' + handle : xProjectUrl(info.twitter_handle);
  return projectLinks([
    { kind: 'x', url: twitter },
    ...rows(info.websites).map(item => ({ kind: 'website', url: typeof item === 'string' ? item : record(item).url })),
  ], 'GeckoTerminal', observation);
}

/** @param {Array<TokenProjectLink[]|undefined>} groups @returns {TokenProjectLink[]} */
export function mergeProjectLinks(...groups) {
  const links = new Map();
  for (const link of groups.flatMap(group => group || [])) {
    const key = link.kind + ':' + link.url;
    if (!links.has(key)) links.set(key, link);
  }
  return [...links.values()].slice(0, 8);
}
