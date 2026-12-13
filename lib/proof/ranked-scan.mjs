export const rankedScanMode = 'ranked-v1';
export const rankedWindows = { m5: { label:'5m', seconds:300, minVolume:500, changeAt:20 },
  h1: { label:'1h', seconds:3600, minVolume:3000, changeAt:40 },
  h24: { label:'24h', seconds:86400, minVolume:15000, changeAt:100 } };
export const rankedLimit = 20;
export const minimumRankedRows = 5;
const known = value => typeof value === 'number' && Number.isFinite(value);
const clamp = value => Math.min(1, Math.max(0,value));
const scaleLog = (value, at) => clamp(Math.log1p(Math.max(0,value))/Math.log1p(at));
const exactKey = row => row.network+':'+(row.network==='solana'?row.mint:row.mint.toLowerCase());
const tieBreak = (a,b)=>b.score-a.score||b.liquidity-a.liquidity||exactKey(a).localeCompare(exactKey(b))||a.pool.localeCompare(b.pool);

function scoreFor(token, spec, window, now) {
  const { checkedAt, createdAt, liquidity, priceUsd } = token;
  const change = token.change?.[window], volume = token.volume?.[window];
  const trades = token.txns?.[window];
  if (![checkedAt,createdAt,liquidity,priceUsd,change,volume].every(known) ||
      checkedAt>now+5||now-checkedAt>120||createdAt<=0||checkedAt-createdAt<spec.seconds||
      liquidity<10000||priceUsd<=0||change<=0||volume<spec.minVolume) return null;
  if (!Number.isSafeInteger(trades?.buys)||!Number.isSafeInteger(trades?.sells)||trades.buys<1||trades.sells<1||trades.buys+trades.sells<5) return null;
  // Compression limits the effect of extreme percentage spikes and thin-volume spikes.
  const factors = {
    price: Math.round(40*scaleLog(change,spec.changeAt)),
    volume: Math.round(30*scaleLog(volume/spec.minVolume,20)),
    liquidity: Math.round(20*scaleLog(liquidity/10000,30)),
    activity: Math.round(10*scaleLog(Math.min(trades.buys,trades.sells),75)),
  };
  return {score:Object.values(factors).reduce((sum,v)=>sum+v,0), factors};
}

export function rankedBoards(tokens, now) {
  const windows = {};
  for (const [window,spec] of Object.entries(rankedWindows)) {
    const qualified=new Map();
    for (const token of tokens) {
      if (!token?.network||typeof token.mint!=='string'||!token.mint||typeof token.pool!=='string'||!token.pool) continue;
      const rating=scoreFor(token,spec,window,now);if(!rating)continue;
      const row={...token,...rating};const key=exactKey(row), old=qualified.get(key);
      if(!old||tieBreak(row,old)<0)qualified.set(key,row);
    }
    windows[window]={count:qualified.size,rows:[...qualified.values()].sort(tieBreak).slice(0,rankedLimit)};
  }
  return windows;
}

export function mergeRankedBoards(results, window, network='all') {
  if (!Object.hasOwn(rankedWindows,window)) return [];
  const byMint = new Map();
  for(const result of results) {
    if(network!=='all'&&network!==result.chain)continue;
    for(const row of result.windows?.[window]?.rows??[]) {
      if(row.network!==result.chain)continue;
      const key=exactKey(row),old=byMint.get(key);
      if(!old||tieBreak(row,old)<0)byMint.set(key,row);
    }
  }
  return [...byMint.values()].sort(tieBreak).slice(0,rankedLimit);
}

export function marketMovers(feed, now, limit = 20, window = 'h24', side = 'gainers') {
  const selected=new Map();
  const direction=side==='decliners'?-1:1;
  const tokens=feed.tokens.filter(t=>t?.network===feed.network &&
    Number.isFinite(t.checkedAt)&&now-t.checkedAt<=120&&t.checkedAt<=now+5&&
    Number.isFinite(t.liquidity)&&t.liquidity>=25000&&Number.isFinite(t.change?.[window])&&direction*t.change[window]>0)
    .sort((a,b)=>direction*(b.change[window]-a.change[window])||(b.volume[window]??0)-(a.volume[window]??0));
  for(const t of tokens){if(!selected.has(exactKey(t)))selected.set(exactKey(t),t);if(selected.size>=limit)break;}
  return [...selected.values()];
}

export function marketPreview(feed, now) {
  const selected=marketMovers(feed, now, 5);
  // Only fields needed by the free preview. Do not ship the ranked input universe or raw alpha fields.
  return { network:feed.network, checkedAt:feed.checkedAt, limited:true, partial:feed.partial, marketCapEnrichment:'not-needed',
    poolsScanned:selected.length, duplicates:0, projectLinksEnrichment:'not-needed',
    sources:feed.sources.map(({id,label,status})=>({id,label,status,count:0})),
    tokens:selected.map(t=>({network:t.network,mint:t.mint,pool:t.pool,name:t.name,symbol:t.symbol,icon:t.icon,
      checkedAt:t.checkedAt,createdAt:null,priceUsd:null,liquidity:null,marketCap:null,fdv:null,
      change:{m5:null,h1:null,h24:t.change.h24},volume:{m5:null,h1:null,h24:null},
      txns:{m5:{buys:null,sells:null},h1:{buys:null,sells:null},h24:{buys:null,sells:null}},sources:[],sourceUrl:t.sourceUrl})) };
}
