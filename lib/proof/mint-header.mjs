import { isMintAddress } from './mint-quick-check.mjs';
import { allowlistedImage } from './token-info.mjs';
import { adjustSupply, ageLabel } from './readout.mjs';

const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const COINGECKO = { label: 'CoinGecko Pro', href: 'https://www.coingecko.com/en/api' };
const GECKO = { label: 'public GeckoTerminal', href: 'https://www.geckoterminal.com' };
const CHAIN = { label: 'on-chain via Solana RPC', href: '' };

function text(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function realImage(value) {
  const url = allowlistedImage(value);
  if (!url) return null;
  if (/placeholder|missing|no[-_]?image|default\.(?:png|svg|webp|jpe?g)/i.test(url)) return null;
  return url;
}

export function xHandle(value) {
  const handle = typeof value === 'string' ? value.replace(/^@/, '').trim() : '';
  return /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : null;
}

/** https only, no credentials, no local or IP hosts. */
export function httpsWebsite(value) {
  if (typeof value !== 'string' || value.length > 200 || /[\u0000-\u0020\u007f-\u009f]/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)) return null;
  if (/(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|onion)$/.test(host)) return null;
  return url.toString();
}

export function telegramLink(value) {
  if (typeof value !== 'string') return null;
  const handle = value.replace(/^@/, '').trim();
  if (/^[A-Za-z0-9_]{5,32}$/.test(handle)) return 'https://t.me/' + handle;
  const site = httpsWebsite(value);
  if (!site) return null;
  const url = new URL(site);
  if (url.hostname !== 't.me' && url.hostname !== 'telegram.me') return null;
  const name = url.pathname.split('/').filter(Boolean)[0] || '';
  return /^[A-Za-z0-9_]{5,32}$/.test(name) ? 'https://t.me/' + name : null;
}

/** Classify a DEX Screener or metadata URL into X, website, Telegram, or Discord. */
export function classifySocialUrl(value) {
  const handle = xHandle(typeof value === 'string' && value.startsWith('https://x.com/') ? value.split('/').filter(Boolean).pop() : value);
  if (typeof value === 'string' && value.startsWith('https://x.com/') && handle) return { kind: 'x', label: '@' + handle, href: 'https://x.com/' + handle };
  const telegram = telegramLink(value);
  if (telegram) return { kind: 'telegram', label: 'Telegram', href: telegram };
  const discord = discordLink(value);
  if (discord) return { kind: 'discord', label: 'Discord', href: discord };
  const site = httpsWebsite(value);
  if (!site) return null;
  const host = new URL(site).hostname;
  if (host === 'x.com' || host === 'twitter.com' || host === 't.me' || host === 'telegram.me' || host === 'discord.gg' || host === 'discord.com') return null;
  return { kind: 'website', label: host, href: site };
}

/** Metaplex JSON fields. The metadata URI itself is not a social link. */
export function socialsFromMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return [];
  const links = [];
  const handle = xHandle(metadata.twitter || metadata.twitterHandle);
  if (handle) links.push({ kind: 'x', label: '@' + handle, href: 'https://x.com/' + handle });
  const site = httpsWebsite(metadata.external_url || metadata.externalUrl || metadata.website);
  if (site) links.push({ kind: 'website', label: new URL(site).hostname, href: site });
  const telegram = telegramLink(metadata.telegram);
  if (telegram) links.push({ kind: 'telegram', label: 'Telegram', href: telegram });
  const discord = discordLink(metadata.discord);
  if (discord) links.push({ kind: 'discord', label: 'Discord', href: discord });
  return links.filter((link, index) => links.findIndex(row => row.href === link.href) === index);
}

/** DEX Screener / GeckoTerminal link rows. Host rules stay the same. */
export function socialsFromDexLinks(rows) {
  const links = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const link = classifySocialUrl(row?.url || row?.href);
    if (link && !links.some(item => item.href === link.href)) links.push(link);
  }
  return links;
}

export function discordLink(value) {
  const site = httpsWebsite(value);
  if (!site) return null;
  const url = new URL(site);
  const parts = url.pathname.split('/').filter(Boolean);
  const code = url.hostname === 'discord.gg' ? parts[0]
    : url.hostname === 'discord.com' && parts[0] === 'invite' ? parts[1] : '';
  return code && /^[A-Za-z0-9-]{2,32}$/.test(code) ? url.origin + url.pathname : null;
}

function tierCredit(plan) {
  if (plan === 'pro' || plan === 'coingecko') return COINGECKO;
  if (plan === 'demo') return { label: 'CoinGecko', href: COINGECKO.href };
  if (plan === 'geckoterminal') return GECKO;
  return null;
}

function chainCredit(mint) {
  return { ...CHAIN, href: 'https://solscan.io/account/' + mint };
}

function programLabel(owner) {
  if (owner === TOKEN_2022 || owner === 'token-2022') return 'Token-2022';
  if (owner === SPL || owner === 'spl') return 'SPL Token';
  return null;
}

function authorityValue(value) {
  if (value === null) return 'Revoked';
  if (typeof value === 'string' && isMintAddress(value)) return 'Present';
  return null;
}

/**
 * First-look header. Missing fields are omitted. A failed provider adds one notice.
 * @param {{ mint: string, chain?: any, info?: any, created?: { at?: string, source?: string } | null, now?: number }} input
 */
/** Keep the first credit for each label. Identity and links can both name the same source. */
export function uniqueCreditLabels(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows || []) {
    const label = typeof row?.label === 'string' ? row.label.trim() : '';
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push({ label, href: typeof row.href === 'string' ? row.href : '' });
  }
  return out;
}

export function mintHeader(input) {
  const mint = input?.mint;
  const now = Number.isFinite(input?.now) ? input.now : Date.now();
  const chain = input?.chain && typeof input.chain === 'object' ? input.chain : null;
  const info = input?.info && input.info.kind === 'info' ? input.info : null;
  const facts = [];
  const links = [];
  const credits = [];
  const notices = [];
  const seen = new Set();
  const credit = (group, key, row) => {
    if (!row || seen.has(group + ':' + key)) return;
    seen.add(group + ':' + key);
    credits.push({ id: key, group, label: row.label, href: row.href });
  };

  if (!isMintAddress(mint)) return { name: null, symbol: null, imageUrl: null, initials: null, facts, links, credits, notices, address: null };

  const infoPlan = info?.plan || info?.tier;
  const infoCredit = tierCredit(infoPlan);
  const chainDown = chain?.unavailable === true || chain?.unavailable === 'source unavailable';
  if (chainDown) notices.push('source unavailable');
  if (input?.info?.kind === 'unavailable') notices.push('source unavailable');

  const meta = chain?.metadata && typeof chain.metadata === 'object' ? chain.metadata : {};
  const name = text(info?.name, 80) || text(meta.name, 80);
  const symbol = text(info?.symbol, 16) || text(meta.symbol, 16);
  const imageUrl = realImage(info?.imageUrl);
  if (name || symbol || imageUrl) {
    if (text(info?.name, 80) || text(info?.symbol, 16) || imageUrl) credit('identity', 'info', infoCredit);
    if ((!text(info?.name, 80) && text(meta.name, 80)) || (!text(info?.symbol, 16) && text(meta.symbol, 16))) {
      credit('identity', 'chain', chainCredit(mint));
    }
  }

  const onChain = chain && !chainDown ? chain : null;
  const mintAuthority = onChain ? authorityValue(onChain.mintAuthority) : null;
  const freezeAuthority = onChain ? authorityValue(onChain.freezeAuthority) : null;
  const supply = onChain ? adjustSupply(onChain.supply, onChain.decimals) : null;
  const decimals = onChain && Number.isInteger(onChain.decimals) ? String(onChain.decimals) : null;
  const program = onChain ? programLabel(onChain.program || onChain.owner) : null;
  if (mintAuthority) facts.push({ id: 'mint', label: 'Mint authority', value: mintAuthority });
  if (freezeAuthority) facts.push({ id: 'freeze', label: 'Freeze authority', value: freezeAuthority });
  if (supply) facts.push({ id: 'supply', label: 'Supply', value: supply });
  if (decimals) facts.push({ id: 'decimals', label: 'Decimals', value: decimals });
  if (program) facts.push({ id: 'program', label: 'Token program', value: program });
  if (mintAuthority || freezeAuthority || supply || decimals || program) credit('account', 'chain', chainCredit(mint));

  const createdAt = input?.created?.source === 'chain' ? input.created.at : null;
  const age = ageLabel(createdAt, now);
  if (age) {
    facts.push({ id: 'age', label: age.includes('-') ? 'Created' : 'Age', value: age });
    credit('account', 'chain', chainCredit(mint));
  }

  const verified = info?.gtVerified === true;
  const checkedAt = typeof input?.checkedAt === 'string' && Number.isFinite(Date.parse(input.checkedAt))
    ? new Date(input.checkedAt).toISOString()
    : (Number.isFinite(now) ? new Date(now).toISOString() : '');
  const infoFetched = typeof info?.fetchedAt === 'string' && Number.isFinite(Date.parse(info.fetchedAt))
    ? new Date(info.fetchedAt).toISOString()
    : '';
  const chainRead = chain?.metadata?.checkedAt && Number.isFinite(Date.parse(chain.metadata.checkedAt))
    ? new Date(chain.metadata.checkedAt).toISOString()
    : '';
  const stamp = infoFetched || chainRead || checkedAt;
  const addLink = (link, declared) => {
    if (!link || links.some(row => row.href === link.href)) return;
    links.push(declared ? { ...link, declared: true, checkedAt: stamp } : link);
  };
  const handle = xHandle(info?.twitterHandle || info?.socials?.find(link => link?.label === 'X')?.url?.split('/').pop());
  if (handle) addLink({ kind: 'x', label: '@' + handle, href: 'https://x.com/' + handle }, !verified);
  const sites = Array.isArray(info?.socials) ? info.socials : [];
  for (const link of sites) {
    if (link?.label === 'X' || link?.label === 'Telegram' || link?.label === 'Discord') continue;
    const href = httpsWebsite(link?.url);
    if (!href) continue;
    const host = new URL(href).hostname;
    if (host === 't.me' || host === 'telegram.me' || host === 'discord.gg' || host === 'discord.com' || host === 'x.com') continue;
    addLink({ kind: 'website', label: host, href }, !verified);
  }
  const website = httpsWebsite(info?.website);
  if (website) addLink({ kind: 'website', label: new URL(website).hostname, href: website }, !verified);
  const telegram = telegramLink(info?.telegram);
  if (telegram) addLink({ kind: 'telegram', label: 'Telegram', href: telegram }, !verified);
  const discord = discordLink(info?.discord);
  if (discord) addLink({ kind: 'discord', label: 'Discord', href: discord }, !verified);
  const verifiedSocials = links.some(link => link.kind === 'x' || link.kind === 'website' || link.kind === 'telegram' || link.kind === 'discord') && verified;
  if (!verifiedSocials) {
    for (const extra of [...socialsFromMetadata(chain?.metadata), ...socialsFromDexLinks(input?.dexLinks)]) {
      addLink(extra, true);
    }
  }
  if (links.length && infoCredit) credit('links', 'info', infoCredit);

  const initials = (symbol || name || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase();
  return {
    name: name || null,
    symbol: symbol || null,
    imageUrl: imageUrl || null,
    initials: initials || null,
    address: { text: mint.slice(0, 4) + '…' + mint.slice(-4), href: 'https://solscan.io/token/' + mint },
    facts,
    links,
    credits,
    notices,
  };
}
