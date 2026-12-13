import { fetchPublicMarket } from './gecko-transport.mjs';
import { decode58 } from './core.mjs';

const bonkPlatform = 'FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1';
const raydium = 'https://launch-mint-v1.raydium.io/get/list?sort=new&size=16';
const clean = value => typeof value === 'string' ? value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 96) : '';
const aliases = new Map([
  ['pump.fun', 'Pump.fun'], ['pumpfun', 'Pump.fun'], ['letsbonk.fun', 'Bonk.fun'],
  ['bonk.fun', 'Bonk.fun'], ['bags', 'Bags.fm'], ['bags.fun', 'Bags.fm'], ['bags.fm', 'Bags.fm'],
  ['met-dbc', 'Meteora DBC'], ['raydium', 'Raydium LaunchLab'], ['moonshot', 'Moonshot'], ['moonit', 'Moonit'], ['launchlab', 'Raydium LaunchLab'],
]);

function token(network, mint, launchpad, name, symbol, icon) {
  if (typeof mint !== 'string' || !clean(launchpad)) return null;
  if (network === 'solana') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || /^1+$/.test(mint) ||
        mint === 'So11111111111111111111111111111111111111111' ||
        mint === 'So11111111111111111111111111111111111111112') return null;
    try { if (decode58(mint).length !== 32) return null; } catch { return null; }
  } else if (!/^0x[0-9a-f]{40}$/i.test(mint) || /^0x(?:0{40}|e{40})$/i.test(mint)) return null;
  const platform = clean(launchpad);
  return { network, mint, launchpad: aliases.get(platform.toLowerCase()) ?? platform,
    name: clean(name) || clean(symbol) || mint, symbol: clean(symbol) || '—',
    url: 'https://www.geckoterminal.com/' + network + '/tokens/' + mint,
    ...(typeof icon === 'string' && /^https:\/\//i.test(icon) && icon.length <= 2048 ? { iconUrl: icon } : {}) };
}

function list(value) {
  if (!Array.isArray(value)) throw new Error('Unexpected launchpad response.');
  return value;
}

function curve(name, network, dex) {
  return { name, network, url: 'https://api.geckoterminal.com/api/v2/networks/' + network + '/dexes/' + dex + '/pools?include=base_token',
    read(body) {
      const included = new Map(list(body.included ?? []).filter(t => t?.type === 'token').map(t => [t.id, t.attributes]));
      return list(body.data).map(pool => {
        if (pool?.relationships?.dex?.data?.id !== dex) return null;
        const id = pool.relationships.base_token?.data?.id;
        const t = included.get(id);
        if (!t || id !== network + '_' + t.address) return null;
        return token(network, t.address, name, t.name, t.symbol, t.image_url);
      });
    } };
}

function raydiumSource(name, platform) {
  return { name, network: 'solana', url: raydium + (platform ? '&platformId=' + platform : ''),
    read(body) {
      return list(body.data?.rows).map(t => {
        if (!t || (platform && t.platformInfo?.pubKey !== platform)) return null;
        return token('solana', t.mint, platform ? name : t.platformInfo?.name || name, t.name, t.symbol, t.imgUrl);
      });
    } };
}

const sources = [
  { name: 'Jupiter launches', network: 'solana', url: 'https://api.jup.ag/tokens/v2/recent',
    read: body => list(body).map(t => t && token('solana', t.id, t.launchpad, t.name, t.symbol, t.icon)) },
  raydiumSource('Bonk.fun', bonkPlatform),
  raydiumSource('Raydium LaunchLab'),
  curve('Bags.fm', 'solana', 'bags-fm'),
  curve('Moonshot', 'solana', 'moonshot'),
  curve('Four.meme', 'bsc', 'four-meme'),
  curve('Virtuals', 'base', 'virtuals-base'),
  { name: 'Clanker', network: 'base', url: 'https://www.clanker.world/api/tokens?chainId=8453&limit=16',
    read: body => list(body.data).map(t => t && (t.chain_id == null || Number(t.chain_id) === 8453)
      ? token('base', t.contract_address, 'Clanker', t.name, t.symbol, t.img_url) : null) },
];

export async function fetchLaunchpadFeed(get = fetchPublicMarket) {
  const groups = await Promise.all(sources.map(async source => {
    const { name, network } = source;
    try {
      const response = await get(source.url, { signal: AbortSignal.timeout(7000), headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error('Provider unavailable.');
      const rows = source.read(await response.json()).filter(Boolean);
      return { name, network, status: 'ok', rows };
    } catch {
      return { name, network, status: 'unavailable', rows: [] };
    }
  }));
  const seen = new Set();
  const pads = new Map();
  const knownPads = ['Pump.fun', ...sources.map(source => source.name)];
  for (const group of groups) {
    for (const row of group.rows) {
      const key = row.network + ':' + (row.network === 'solana' ? row.mint : row.mint.toLowerCase());
      if (seen.has(key)) continue;
      seen.add(key);
      if (!pads.has(row.launchpad)) pads.set(row.launchpad, []);
      pads.get(row.launchpad).push(row);
    }
  }
  const rows = [];
  const ordered = [...new Set([...knownPads, ...pads.keys()])].filter(name => pads.has(name));
  for (let i = 0; i < 16; i++) {
    for (const name of ordered) {
      const row = pads.get(name)[i];
      if (row) rows.push(row);
    }
  }
  return { checkedAt: new Date().toISOString(), sources: groups.map(({ name, network, status }) => ({ name, network, status })), rows };
}
