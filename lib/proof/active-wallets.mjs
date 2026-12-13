import {readActivity} from './terminal.mjs';

export function blockTrades(slot,block){
  const records=(block.transactions||[]).map((tx,index)=>({
    signature:tx.transaction?.signatures?.[0],tx:{...tx,slot,blockTime:block.blockTime,transactionIndex:index}
  }));
  return readActivity(records).events.filter(e=>e.status==='observed' && (e.side==='buy'||e.side==='sell'))
    .map(({wallet,mint,side,amount,quote,slot,index,signature,time,venue})=>({wallet,mint,side,amount,quote,slot,index,signature,time,venue}));
}

export function rankWallets(trades) {
  const wallets=new Map(),seen=new Set();
  for(const t of trades){
    const key=[t.wallet,t.signature,t.mint,t.side].join(':');
    if(seen.has(key))continue;
    seen.add(key);
    let row=wallets.get(t.wallet);
    if(!row){row={wallet:t.wallet,trades:[],buys:0,sells:0};wallets.set(t.wallet,row);}
    row.trades.push(t);
    if(t.side==='buy')row.buys++;else row.sells++;
  }
  const newest=(a,b)=>b.slot-a.slot||b.index-a.index;
  for(const w of wallets.values())w.trades.sort(newest);
  return [...wallets.values()].sort((a,b)=>b.trades.length-a.trades.length||newest(a.trades[0],b.trades[0])||a.wallet.localeCompare(b.wallet));
}

// Count distinct buying wallets, preserving separate buys and sells of the same mint.
export function rankBoughtTokens(trades) {
  const tokens = new Map();
  for (const wallet of rankWallets(trades)) {
    const bought = new Set();
    for (const {mint,side} of wallet.trades) {
      let token = tokens.get(mint);
      if (!token) {
        token = {mint,buyers:0,buys:0,sells:0};
        tokens.set(mint,token);
      }
      if (side==='buy') {
        token.buys++;
        if (!bought.has(mint)) { token.buyers++; bought.add(mint); }
      } else if (side==='sell') token.sells++;
    }
  }
  return [...tokens.values()].filter(row=>row.buyers>0)
    .sort((a,b)=>b.buyers-a.buyers || b.buys-a.buys || a.mint.localeCompare(b.mint));
}

export function filterWalletRanking(ranked, symbols, labels, query, side) {
  const input = query.trim();
  const cashtag = input.startsWith('$');
  const text = (cashtag ? input.slice(1) : input).toLowerCase();
  const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input);
  const matchingRows = [];
  for (const row of ranked) {
    const walletMatches = !cashtag && (address ? row.wallet === input :
      row.wallet.toLowerCase().includes(text) || labels.get(row.wallet)?.name.toLowerCase().includes(text));
    let match = row;
    if (text && !walletMatches) {
      const trades = row.trades.filter(trade => {
        if (address) return trade.mint === input;
        const symbol = symbols[trade.mint]?.toLowerCase().replace(/^\$/, '');
        return cashtag ? symbol === text : symbol?.includes(text) || trade.mint.toLowerCase().includes(text);
      });
      if (!trades.length) continue;
      const buys = trades.filter(trade => trade.side === 'buy').length;
      match = { wallet: row.wallet, trades, buys, sells: trades.length - buys };
    }
    if (side === 'buy' && !match.buys || side === 'sell' && !match.sells) continue;
    matchingRows.push(match);
  }
  const score = row => side === 'buy' ? row.buys : side === 'sell' ? row.sells : row.trades.length;
  return matchingRows.sort((a,b) => score(b) - score(a) || b.trades.length - a.trades.length ||
    b.trades[0].slot - a.trades[0].slot || (b.trades[0].index ?? 0) - (a.trades[0].index ?? 0) || a.wallet.localeCompare(b.wallet));
}

export const SAMPLE_SLOT_TARGET = 64;
export const SLOT_MILLISECONDS = 400;
export const BUYER_WINDOW_SECONDS = Object.freeze({ m5: 300, h1: 3600, h24: 86400 });
// getSlot plus one getBlock for each selected slot. Helius bills about one credit per call.
export function heliusCreditsForRefresh(slotCount = SAMPLE_SLOT_TARGET) {
  return 1 + slotCount;
}

// Evenly spaced finalized slots from the tip back across the window. Same tip and window always pick the same slots.
export function selectSampleSlots(tip, windowSeconds, count = SAMPLE_SLOT_TARGET) {
  if (!Number.isSafeInteger(tip) || tip < 0) throw Error('Invalid finalized slot');
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds <= 0 || windowSeconds > 86_400) throw Error('Invalid sample window');
  const span = Math.max(1, Math.floor(windowSeconds * 1000 / SLOT_MILLISECONDS));
  const wanted = Math.min(count, span, tip + 1);
  const stride = wanted <= 1 ? 1 : Math.max(1, Math.ceil(span / (wanted - 1)));
  const slots = [];
  for (let index = 0; index < wanted; index++) {
    const slot = tip - index * stride;
    if (slot < 0) break;
    slots.push(slot);
  }
  return { tip, stride, window: windowSeconds, slots };
}

/** @param {number} [windowSeconds] */
export async function collectSample(rpc, windowSeconds = BUYER_WINDOW_SECONDS.m5){
  const tip=await rpc('getSlot',[{commitment:'finalized'}]);
  if(!Number.isSafeInteger(tip))throw Error('Invalid finalized slot');
  const plan=selectSampleSlots(tip, windowSeconds);
  if(!plan.slots.length)throw Error('No finalized blocks');
  const trades=[],blocks=[];
  let transactionsExamined=0,signaturesExamined=0,unreadable=0;
  // Decode and release full block responses separately to bound Worker memory.
  // One getBlock per selected slot. No extra range scan.
  for(const slot of plan.slots){
    try{
      const block=await rpc('getBlock',[slot,{encoding:'jsonParsed',transactionDetails:'full',rewards:false,maxSupportedTransactionVersion:1,commitment:'finalized'}]);
      if(!block||!Array.isArray(block.transactions)||!Number.isFinite(block.blockTime)){unreadable++;continue;}
      const decoded=blockTrades(slot,block);
      transactionsExamined+=block.transactions.length;
      signaturesExamined+=block.transactions.reduce((sum,tx)=>sum+(tx?.transaction?.signatures?.[0]?1:0),0);
      trades.push(...decoded);blocks.push({slot,time:block.blockTime});
    }catch{unreadable++;/* Partial coverage is counted explicitly. */}
  }
  if(!blocks.length)throw Error('No readable blocks');
  // Newest slot last, so freshness checks can read blocks.at(-1). Trade order stays decode order.
  return {plan,blocks:blocks.sort((a,b)=>a.slot-b.slot),requested:plan.slots.length,unreadable,transactionsExamined,signaturesExamined,trades};
}
