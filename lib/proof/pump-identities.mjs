import { decode58 } from './core.mjs';
import { identityQuery } from './identity.mjs';

const username = /^[A-Za-z0-9_-]{2,40}$/;
export function pumpProfileSlug(input) {
  const query = identityQuery(input);
  return query && query.type !== 'address' && username.test(query.value) ? query.value : null;
}

// Read data, never execute page scripts. Only the requested page's serverUser is
// attribution evidence: shared leaderboards and token callouts are unrelated.
function profileFrames(html) {
  if (typeof html !== 'string' || html.length > 3_000_000) return [];
  const chunks = [];
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const script = match[1], prefix = 'self.__next_f.push(', start = script.indexOf(prefix);
    if (start < 0) continue;
    try {
      const frame = JSON.parse(script.slice(start + prefix.length, script.lastIndexOf(')')));
      if (frame[0] === 1 && typeof frame[1] === 'string') chunks.push(frame[1]);
    } catch {}
  }
  return chunks.join('').split('\n').flatMap(line => {
    const start = line.indexOf(':') + 1;
    if (start < 1 || !['[', '{'].includes(line[start])) return [];
    try { return [JSON.parse(line.slice(start))]; } catch { return []; }
  });
}
function findProfiles(value, output, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 40) return;
  if (value.serverUser && typeof value.serverIdentifier === 'string') output.push(value);
  for (const child of Object.values(value)) findProfiles(child, output, depth + 1);
}
function solanaAddress(value) {
  return typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) && decode58(value).length === 32;
}

export function parsePumpProfile(html, input, collectedAt = new Date().toISOString()) {
  const slug = pumpProfileSlug(input), query = identityQuery(input);
  if (!slug) return null;
  const candidates = [];
  for (const frame of profileFrames(html)) findProfiles(frame, candidates);
  for (const { serverUser: user, serverIdentifier } of candidates) {
    if (user.is_banned || user.is_pump_user !== true || typeof user.username !== 'string' || !username.test(user.username)) continue;
    if (serverIdentifier.toLowerCase() !== slug || user.username.toLowerCase() !== slug) continue;
    const x = typeof user.x_username === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(user.x_username) ? user.x_username : null;
    // An X handle search must not silently resolve a same-named Pump username.
    if (query.type === 'handle' && x?.toLowerCase() !== query.value) continue;
    const address = user.canonical_svm_wallet || user.address;
    if (!solanaAddress(address)) continue;
    const sourceUrl = 'https://pump.fun/profile/' + encodeURIComponent(user.username);
    return { address, name: user.username, aliases: [], socialUrl: x ? 'https://x.com/' + x : null,
      source: 'Pump.fun', sourceUrl, directoryUrl: sourceUrl, kind: 'Pump.fun profile', status: 'source-reported',
      identityVerified: false, requiresConfirmation: !x, collectedAt,
      attributionNote: x ? 'X handle linked by the Pump.fun profile. Source-reported attribution.' :
        'Pump.fun username only. No linked X account; the person behind this wallet is unverified.' };
  }
  return null;
}

export function pumpCanonicalSlug(html, input) {
  const slug = pumpProfileSlug(input);
  if (!slug || typeof html !== 'string' || html.length > 3_000_000) return null;
  // React may return a canonical-name redirect inside an otherwise HTTP 200 page.
  const next = /NEXT_REDIRECT;replace;\/profile\/([A-Za-z0-9_-]{2,40});30[78];/.exec(html)?.[1];
  return next?.toLowerCase() === slug && next !== slug ? next : null;
}
