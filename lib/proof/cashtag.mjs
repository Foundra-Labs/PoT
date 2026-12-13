import {decode58} from './core.mjs';

export function ticker(value) {
  const match = /^\$([\p{L}\p{N}_][\p{L}\p{N}_.-]{0,31})$/u.exec(String(value || '').trim());
  return match?.[1].toUpperCase() || null;
}
const mintAddress = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) && decode58(value).length === 32;
const valueOf = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const compactText = value => typeof value === 'string' ? value.trim().slice(0,96) : '';
export function dexCandidates(data) {
  const tokens = [];
  for (const pair of (Array.isArray(data?.pairs) ? data.pairs : [])) {
    if (pair?.chainId !== 'solana') continue;
    for (const [token, base] of [[pair.baseToken,true],[pair.quoteToken,false]]) {
      if (!token?.address) continue;
      tokens.push({mint:token.address, symbol:token.symbol, name:token.name, iconUrl:base ? pair.info?.imageUrl : undefined,
        liquidity:valueOf(pair.liquidity?.usd), volume:valueOf(pair.volume?.h24)});
    }
  }
  return tokens;
}
export function geckoCandidates(data) {
  const pools = Array.isArray(data?.data) ? data.data : [];
  const items = new Map((Array.isArray(data?.included) ? data.included : []).filter(t => t?.type === 'token').map(t=>[t.id,t.attributes]));
  const tokens = [];
  for (const pool of pools) for (const key of ['base_token','quote_token']) {
    const id = pool?.relationships?.[key]?.data?.id, t = items.get(id);
    if (!t || id !== 'solana_' + t.address) continue;
    tokens.push({mint:t.address,symbol:t.symbol,name:t.name,iconUrl:t.image_url,liquidity:valueOf(pool.attributes?.reserve_in_usd),volume:valueOf(pool.attributes?.volume_usd?.h24)});
  }
  return tokens;
}
export function jupiterCandidates(data) {
  return (Array.isArray(data) ? data : []).map(t => ({mint:t?.id,symbol:t?.symbol,name:t?.name,iconUrl:t?.icon,verified:t?.isVerified === true}));
}
export function rankCashtags(query, local, market, focusMint) {
  const term = ticker(query);
  if (!term) return [];
  const focus = mintAddress(focusMint) ? focusMint : null;
  const context = new Set(local.map(t=>t.mint === 'SOL' ? 'So11111111111111111111111111111111111111112' : t.mint));
  const matches = new Map();
  const native = {mint:'So11111111111111111111111111111111111111112',symbol:'SOL',name:'Wrapped SOL'};
  for (const token of [...local.filter(t=>t.mint!=='SOL'), ...market, native]) {
    const symbol = compactText(token.symbol).replace(/^\$+/, '');
    if (symbol.toUpperCase() !== term || !mintAddress(token.mint)) continue;
    const previous = matches.get(token.mint);
    const liquidity = valueOf(token.liquidity), volume = valueOf(token.volume);
    const origin = Boolean(focus && token.mint === focus);
    if (previous && token.verified) previous.verified = true;
    if (previous && origin) previous.origin = true;
    if (previous && (previous.liquidity > liquidity || previous.liquidity === liquidity && previous.volume >= volume)) continue;
    matches.set(token.mint,{mint:token.mint,symbol,name:compactText(token.name)||previous?.name||'',iconUrl:token.iconUrl||previous?.iconUrl,
      liquidity,volume,verified:previous?.verified || token.verified === true,local:context.has(token.mint),native:token.mint===native.mint && term==='SOL',
      origin:origin || Boolean(previous?.origin)});
  }
  return [...matches.values()].sort((a,b)=>Number(b.origin)-Number(a.origin)||Number(b.local)-Number(a.local)||Number(b.native)-Number(a.native)||Number(b.verified)-Number(a.verified)||b.liquidity-a.liquidity||b.volume-a.volume||a.mint.localeCompare(b.mint)).slice(0,8);
}
