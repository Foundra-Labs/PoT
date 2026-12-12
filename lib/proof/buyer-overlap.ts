type SampleTrade = {
  mint: string;
  wallet: string;
  side: string;
  signature: string;
  slot: number;
  index: number | null;
  time?: string | number | null;
};

const tokenLimit = 8;
const receiptLimit = 4;
const receipt = (trade: SampleTrade) => {
  const row: { signature: string; slot: number; time?: string | number } = { signature: trade.signature, slot: trade.slot };
  if (typeof trade.time === 'number' && Number.isFinite(trade.time)) row.time = trade.time;
  else if (typeof trade.time === 'string' && trade.time.trim()) row.time = trade.time;
  return row;
};

function earlier(a: SampleTrade, b: SampleTrade) {
  return a.slot - b.slot || (a.index ?? Infinity) - (b.index ?? Infinity) ||
    a.signature.localeCompare(b.signature);
}

export function buyerOverlap(target: string, trades: SampleTrade[], symbols: Record<string, string>,
  names: Record<string, string> = {}) {
  // Keep one reproducible buy receipt per wallet and mint, regardless of input order.
  const byMint = new Map<string, Map<string, SampleTrade>>();
  for (const trade of trades) {
    if (trade.side !== 'buy' || !trade.signature) continue;
    let buyers = byMint.get(trade.mint);
    if (!buyers) {
      buyers = new Map();
      byMint.set(trade.mint, buyers);
    }
    const previous = buyers.get(trade.wallet);
    if (!previous || earlier(trade, previous) < 0) buyers.set(trade.wallet, trade);
  }

  const targetBuyers = byMint.get(target);
  const matchedWallets = new Set<string>();
  const matches = [];
  if (targetBuyers) for (const [mint, buyers] of byMint) {
    if (mint === target) continue;
    const shared = [];
    for (const [wallet, other] of buyers) {
      const first = targetBuyers.get(wallet);
      if (!first) continue;
      matchedWallets.add(wallet);
      shared.push({ wallet, targetBuy: receipt(first), otherBuy: receipt(other) });
    }
    if (!shared.length) continue;
    shared.sort((a, b) => a.wallet.localeCompare(b.wallet));
    matches.push({ mint, name: names[mint], symbol: symbols[mint], buyers: buyers.size,
      shared: shared.length, examples: shared.slice(0, receiptLimit) });
  }
  matches.sort((a, b) => b.shared - a.shared || a.mint.localeCompare(b.mint));
  return { targetBuyers: targetBuyers?.size ?? 0, matchedWallets: matchedWallets.size,
    matchedMints: matches.length, rows: matches.slice(0, tokenLimit) };
}

export type BuyerOverlap = ReturnType<typeof buyerOverlap>;
