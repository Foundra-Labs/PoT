import { rankWallets } from './active-wallets.mjs';

export const buyerMethodology = 'solana-buyer-sample-v1';
export const buyerMethodologyText = 'Counts decoded, signed buys and sells in the listed finalized blocks. Spend uses the decoder’s wallet quote deltas, which can include non-swap movements such as account rent. Each currency is reported independently.';

export function buyerSpend(trades) {
  const quotes = new Map();
  let unknown = 0;
  for (const { wallet, quote } of trades) {
    if (!quote || quote.direction !== 'spent' || !['SOL', 'USDC'].includes(quote.asset) ||
        !Number.isFinite(quote.amount) || quote.amount <= 0) {
      unknown++;
      continue;
    }
    if (!quotes.has(quote.asset)) quotes.set(quote.asset, { buys: 0, wallets: new Map() });
    const entry = quotes.get(quote.asset);
    entry.buys++;
    entry.wallets.set(wallet, (entry.wallets.get(wallet) ?? 0) + quote.amount);
  }
  const amounts = [...quotes].sort(([a], [b]) => a.localeCompare(b)).map(([asset, { buys, wallets }]) => {
    const totals = [...wallets.values()].sort((a, b) => a - b);
    const middle = Math.floor(totals.length / 2);
    const median = totals.length % 2 ? totals[middle] : (totals[middle - 1] + totals[middle]) / 2;
    const total = totals.reduce((sum, amount) => sum + amount, 0);
    return { asset, total, median, biggestShare: totals.at(-1) / total, buyers: totals.length, buys };
  });
  return { amounts, unknown };
}

/** @template {{mint:string,side:string,wallet:string,signature:string,slot:number}} Trade
 * @param {Trade[]} trades
 * @param {Iterable<string>} mints
 */
export function buyerEvidenceByMint(trades, mints) {
  /** @type {Map<string,Trade[]>} */
  const byMint = new Map([...mints].map(mint => [mint, []]));
  for (const wallet of rankWallets(trades)) {
    for (const trade of wallet.trades) {
      if (trade.side === 'buy') byMint.get(trade.mint)?.push(trade);
    }
  }
  return byMint;
}

export const formatSpend = amount => amount.toLocaleString('en-US', { maximumSignificantDigits: 5 });

const base58 = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const tradeLink = /https:\/\/(?:solscan\.io|explorer\.solana\.com)\/tx\/([1-9A-HJ-NP-Za-km-z]{80,88})(?![A-Za-z0-9])/g;

// Keep identifiers from the full post, including expanded links past the visible excerpt.
export function postReferences(text, mint) {
  const signatures = [...new Set(text.match(/\b[1-9A-HJ-NP-Za-km-z]{80,88}\b/g) ?? [])];
  const wallets = [...new Set(text.match(base58) ?? [])].filter(value => value !== mint);
  return { signatures: signatures.slice(0, 2), wallets: wallets.slice(0, 2) };
}

export function postTradeClaim(post, mint) {
  if (post.match !== 'address') return null;
  const text = post.excerpt;
  const signatures = [...new Set([...text.matchAll(tradeLink)].map(match => match[1]))];
  const wallets = [...new Set(text.match(base58) ?? [])].filter(address => address !== mint);
  const buy = /\b(?:bought|buy)\b/i.test(text);
  const sell = /\b(?:sold|sell)\b/i.test(text);
  if (signatures.length !== 1 || wallets.length !== 1 || buy === sell) return null;
  return { signature: signatures[0], wallet: wallets[0], side: buy ? 'buy' : 'sell' };
}

export function matchingTrade(events, mint, claim) {
  return events.find(event => event.status === 'observed' && event.mint === mint &&
    event.wallet === claim.wallet && event.side === claim.side && event.signature === claim.signature);
}
