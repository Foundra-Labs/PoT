export const STYLE_WINDOW = 30 * 86400000;
export const STYLE_LENSES = [
  { id: 'fast', name: 'Fast exits', detail: 'First observed sale within 30 minutes of an observed buy.' },
  { id: 'selling', name: 'Net selling', detail: 'More quote currency received than spent in sampled two-sided trades.' },
  { id: 'holding', name: 'Longer holds', detail: 'An entry from zero at least 7 days ago, with at least half the bought units still held in a fresh balance read.' },
  { id: 'adding', name: 'Accumulating', detail: 'Repeated buys exceed sampled sales and a fresh balance remains positive.' },
];
const address = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const stamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null; };
const ratio = (count, total) => total >= 3 ? Math.round(count / total * 100) : null;

/** Classify exact wallets from cached observations; never merge wallets by a person's name. */
export function traderStyles(reports, now = Date.now()) {
  const wallets = new Map();
  for (const report of reports) {
    if (report?.kind !== 'wallet' || report.example || !address(report.address) || !Array.isArray(report.events)) continue;
    const collected = stamp(report.generatedAt);
    if (!Number.isFinite(collected) || collected > now + 60000 || collected < now - STYLE_WINDOW) continue;
    let wallet = wallets.get(report.address);
    if (!wallet) wallets.set(report.address, wallet = { address: report.address, events: new Map(), balances: new Map(), identity: null, at: 0, cases: 0 });
    wallet.cases++;
    if (collected >= wallet.at) {
      wallet.at = collected;
      const label = report.identities?.[report.address];
      if (label?.address === report.address && !label.requiresConfirmation && typeof label.name === 'string' && /^https:\/\//.test(label.sourceUrl || '')) wallet.identity = label;
    }
    for (const event of report.events.slice(0, 2000)) {
      const at = stamp(event?.time);
      if (event?.wallet !== report.address || !address(event.mint) || event.status !== 'observed' ||
          !['buy', 'sell', 'send', 'receive'].includes(event.side) || !Number.isFinite(at) || at < now - STYLE_WINDOW || at > now ||
          !Number.isFinite(event.amount) || event.amount <= 0 || typeof event.signature !== 'string') continue;
      wallet.events.set(event.signature + ':' + event.mint + ':' + event.side, { ...event, at });
    }
    for (const position of (report.positions || []).slice(0, 300)) {
      const at = stamp(position.balanceAt);
      if (position.wallet !== report.address || !address(position.mint) || !Number.isFinite(position.holding) || position.holding < 0 ||
          !Number.isFinite(at) || at > now || at < now - 86400000) continue;
      if (!wallet.balances.has(position.mint) || wallet.balances.get(position.mint).at < at) wallet.balances.set(position.mint, { amount: position.holding, at });
    }
  }
  return [...wallets.values()].map(wallet => {
    const events = [...wallet.events.values()].sort((a, b) => a.at - b.at || a.slot - b.slot);
    const tokens = new Map();
    const quotes = { SOL: { spent: 0, received: 0 }, USDC: { spent: 0, received: 0 } };
    for (const event of events) {
      let token = tokens.get(event.mint);
      if (!token) tokens.set(event.mint, token = { mint: event.mint, events: [], buys: [], sells: [], sent: 0, received: 0, quotes: {} });
      token.events.push(event);
      if (event.side === 'buy') token.buys.push(event);
      if (event.side === 'sell') token.sells.push(event);
      if (event.side === 'send') token.sent += event.amount;
      if (event.side === 'receive') token.received += event.amount;
      const quote = event.quote;
      if ((event.side === 'buy' || event.side === 'sell') && quote && Object.hasOwn(quotes, quote.asset) &&
          Number.isFinite(quote.amount) && quote.amount > 0 && quote.direction === (event.side === 'buy' ? 'spent' : 'received')) {
        const direction = quote.direction;
        const row = token.quotes[quote.asset] ||= { spent: 0, received: 0, buys: 0, sells: 0 };
        row[direction] += quote.amount; row[event.side === 'buy' ? 'buys' : 'sells']++;
        quotes[quote.asset][direction] += quote.amount;
      }
    }
    const positions = [...tokens.values()].filter(token => token.buys.length || token.sells.length);
    const paired = [], holds = [], adding = [], receipts = [];
    let quotePairs = 0, netSelling = 0, freshBalances = 0;
    for (const token of positions) {
      const first = token.buys[0];
      const exit = first && token.sells.find(sale => sale.at >= first.at);
      const bought = token.buys.reduce((sum, event) => sum + event.amount, 0);
      const sold = token.sells.reduce((sum, event) => sum + event.amount, 0);
      const balance = wallet.balances.get(token.mint);
      const fresh = balance && balance.at >= token.events.at(-1).at;
      if (fresh) freshBalances++;
      if (first && exit) {
        const minutes = (exit.at - first.at) / 60000;
        paired.push(minutes);
        if (receipts.length < 4) receipts.push({ mint: token.mint, entry: first.signature, exit: exit.signature, minutes });
      }
      const comparable = Object.values(token.quotes).filter(row => row.buys && row.sells);
      if (comparable.length) { quotePairs++; if (comparable.every(row => row.received > row.spent)) netSelling++; }
      if (first && fresh && first.before === 0 && !token.sent && !token.received) {
        holds.push(now - first.at >= 7 * 86400000 && balance.amount >= bought * .5);
      }
      if (first && fresh) adding.push(token.buys.length >= 2 && bought > sold && balance.amount > 0);
    }
    const trades = events.filter(event => event.side === 'buy' || event.side === 'sell').length;
    const scores = {
      fast: ratio(paired.filter(minutes => minutes <= 30).length, paired.length),
      selling: ratio(netSelling, quotePairs),
      holding: ratio(holds.filter(Boolean).length, holds.length),
      adding: ratio(adding.filter(Boolean).length, adding.length),
    };
    const counts = { fast: [paired.filter(minutes => minutes <= 30).length, paired.length], selling: [netSelling, quotePairs],
      holding: [holds.filter(Boolean).length, holds.length], adding: [adding.filter(Boolean).length, adding.length] };
    const spanDays = events.length ? (events.at(-1).at - events[0].at) / 86400000 : 0;
    const enough = trades >= 6 && positions.length >= 3;
    const strongest = STYLE_LENSES.filter(lens => scores[lens.id] != null).sort((a, b) => scores[b.id] - scores[a.id])[0];
    const primary = !enough || !strongest ? 'Insufficient sample' : scores[strongest.id] >= 60 ? strongest.name : 'Mixed style';
    return {
      address: wallet.address, identity: wallet.identity, at: new Date(wallet.at).toISOString(), primary,
      confidence: !enough ? 'Insufficient sample' : trades >= 30 && positions.length >= 8 && spanDays >= 7 ? 'Moderate sample' : 'Limited sample',
      scores, counts, trades, tokens: positions.length, freshBalances, medianExitMinutes: median(paired), quotes, receipts,
      firstEvent: events[0]?.time ?? null, lastEvent: events.at(-1)?.time ?? null,
    };
  }).filter(profile => profile.trades > 0);
}
