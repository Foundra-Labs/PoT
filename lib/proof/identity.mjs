import { decode58 } from './core.mjs';

export const IDENTITY_SOURCE = 'https://kolscan.io/leaderboard';
const xHosts = new Set(['x.com', 'twitter.com', 'www.x.com', 'www.twitter.com']);
const xHandle = /^[A-Za-z0-9_]{1,15}$/;
const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function isWallet(value) {
  return typeof value === 'string' && solanaAddress.test(value) && decode58(value).length === 32;
}

function socialHandle(value, allowBareHandle = false) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if ((allowBareHandle || raw.startsWith('@')) && xHandle.test(raw.replace(/^@/, ''))) {
    return raw.replace(/^@/, '');
  }
  try {
    const url = new URL(raw);
    const handle = /^\/@?([A-Za-z0-9_]{1,15})\/?$/.exec(url.pathname)?.[1];
    if (url.protocol === 'https:' && xHosts.has(url.hostname) && !url.username && !url.password && !url.port) {
      return handle ?? null;
    }
  } catch {}
  return null;
}

export function normalizeIdentityRows(rows, collectedAt = new Date().toISOString()) {
  const records = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const address = row?.wallet_address;
    if (!isWallet(address) || (row.currency && row.currency !== 'SOL')) continue;
    const name = typeof row.name === 'string' ? row.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
    if (!name || name === address) continue;
    const handle = socialHandle(row.twitter, true) ?? socialHandle(row.twitter_url) ?? socialHandle(row.twitter_handle, true);
    const socialUrl = handle ? 'https://x.com/' + handle : null;
    const prior = records.get(address);
    if (prior) {
      if (prior.name !== name && !prior.aliases.includes(name)) prior.aliases.push(name);
      // Different leaderboard windows can contain different attribution fields for the same wallet.
      if (!prior.socialUrl) prior.socialUrl = socialUrl;
      continue;
    }
    records.set(address, {
      address, name, aliases: [], socialUrl, kind: 'KOL / trader', status: 'source-reported',
      identityVerified: false, source: 'Kolscan', sourceUrl: 'https://kolscan.io/account/' + address,
      directoryUrl: IDENTITY_SOURCE, collectedAt,
    });
  }
  return [...records.values()];
}

function arrayAt(payload, begin) {
  let depth = 0, inString = false, escaped = false;
  for (let end = begin; end < payload.length; end++) {
    const char = payload[end];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '[') depth++;
    else if (char === ']' && --depth === 0) return JSON.parse(payload.slice(begin, end + 1));
  }
  return [];
}

export function parsePublicDirectory(html, collectedAt) {
  const chunks = [];
  for (const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    const script = match[1];
    const prefix = 'self.__next_f.push(';
    const start = script.indexOf(prefix);
    if (start === -1) continue;
    try {
      const value = JSON.parse(script.slice(start + prefix.length, script.lastIndexOf(')')));
      if (value[0] === 1 && typeof value[1] === 'string') chunks.push(value[1]);
    } catch {}
  }
  const payload = chunks.join('');
  const rows = [];
  for (const match of payload.matchAll(/"(initLeaderboard|initialData)"\s*:\s*(\[)/g)) {
    try { rows.push(...arrayAt(payload, match.index + match[0].length - 1)); } catch {}
  }
  const records = normalizeIdentityRows(rows, collectedAt);
  if (!records.length) throw new Error('The public directory contained no readable Solana wallet labels.');
  return records;
}

export function identityQuery(input) {
  const value = String(input ?? '').trim();
  if (!value || value.length > 100) return null;
  if (isWallet(value)) return { type: 'address', value };
  const handle = socialHandle(value);
  if (handle) return { type: 'handle', value: handle.toLowerCase() };
  if (value.startsWith('@') || /[:/]/.test(value) || value.length < 2 || value.length > 64) return null;
  return { type: 'name', value: value.toLowerCase() };
}

export function rankedIdentityMatches(records, query) {
  return records.flatMap(row => {
    if (!row || !isWallet(row.address) || typeof row.name !== 'string') return [];
    const { type, value } = query;
    if (type === 'address') return row.address === value ? [{ row, score: 0 }] : [];
    const handle = socialHandle(row.socialUrl)?.toLowerCase();
    const aliases = Array.isArray(row.aliases) ? row.aliases.filter(name => typeof name === 'string') : [];
    const names = [row.name, ...aliases].map(name => name.toLowerCase());
    if (handle === value) return [{ row, score: 0 }];
    if (names.includes(value)) return [{ row, score: type === 'name' ? 0 : 1 }];
    if (value.length >= 2 && (handle?.startsWith(value) || names.some(name => name.startsWith(value)))) {
      return [{ row, score: 2 }];
    }
    if (value.length >= 3 && (handle?.includes(value) || names.some(name => name.includes(value)))) {
      return [{ row, score: 3 }];
    }
    return [];
  }).sort((a, b) => a.score - b.score || a.row.name.localeCompare(b.row.name));
}

export function searchIdentities(records, input, limit = 12) {
  const query = identityQuery(input);
  return query ? rankedIdentityMatches(records, query).slice(0, limit).map(match => match.row) : [];
}
