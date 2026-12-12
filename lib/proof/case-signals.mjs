import { cohortsFor, findingsFor, positionsFor } from './terminal.mjs';
import { extractWalletActivity } from './wallet.mjs';

export const ACTIONS = ['buy', 'sell', 'receive', 'send'];
export const POST_WINDOWS = [15, 60, 360, 1440];
const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const X_EPOCH = 1288834974657n;
const timeOf = event => event.time ? Date.parse(event.time) : NaN;
const isTrade = event => event.side === 'buy' || event.side === 'sell';

export function parsePostLink(input) {
  if (typeof input !== 'string' || input.length > 600) throw Error('Paste a public X post link.');
  let url;
  try { url = new URL(input.trim()); } catch { throw Error('Paste a public X post link.'); }
  const match = /^\/([A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{13,20})(?:\/(?:photo|video)\/\d+)?\/?$/.exec(url.pathname);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !X_HOSTS.has(url.hostname) || !match) throw Error('Use an X or Twitter link to one post.');
  const id = match[2], integer = BigInt(id);
  if (integer >= 2n ** 64n) throw Error('The post ID is outside the supported range.');
  const milliseconds = Number((integer >> 22n) + X_EPOCH);
  if (milliseconds > Date.now() + 120000) throw Error('This post ID has a future timestamp.');
  return { id, url: 'https://x.com/' + match[1] + '/status/' + id, createdAt: new Date(milliseconds).toISOString() };
}

/** @param {{enabled?:string[], ignored?:string[], mint?:string}} filters */
export function activityFilter(events, filters = {}) {
  const enabled = new Set(filters.enabled || ACTIONS), ignored = new Set(filters.ignored || []);
  return events.filter(row => enabled.has(row.side) && !ignored.has(row.signature) && (!filters.mint || filters.mint === 'all' || row.mint === filters.mint));
}

/** @param {{enabled?:string[], ignored?:string[], mint?:string}} filters @param {any[]} events */
export function transferFilter(transfers, wallet, filters = {}, events = []) {
  const enabled = new Set(filters.enabled || ACTIONS), ignored = new Set(filters.ignored || []);
  const tradeSides = new Map();
  for (const event of events.filter(isTrade)) {
    const sides = tradeSides.get(event.signature) || new Set();
    sides.add(event.side);
    tradeSides.set(event.signature, sides);
  }
  return transfers.filter(row => {
    const sides = tradeSides.get(row.signature);
    return !ignored.has(row.signature) && (!sides || [...sides].some(side => enabled.has(side))) && enabled.has(row.source === wallet ? 'send' : 'receive') && (!filters.mint || filters.mint === 'all' || row.asset === filters.mint);
  });
}

/** @param {{enabled?:string[], ignored?:string[], mint?:string}} filters */
export function filteredCase(report, filters = {}) {
  const events = activityFilter(report.events || [], filters);
  const ignored = new Set(filters.ignored || []);
  const scoped = (filters.enabled || ACTIONS).length !== ACTIONS.length || ignored.size || (filters.mint && filters.mint !== 'all');
  if (!scoped) return report;
  const signatures = new Set(events.map(row => row.signature));
  const tips = (report.tips || []).filter(row => signatures.has(row.signature));
  const holdings = Object.fromEntries((report.positions || []).filter(row => row.holding != null).map(row => [row.id, { amount: row.holding, at: row.balanceAt }]));
  let flow = report.flow;
  if (flow) {
    const transfers = transferFilter(flow.transfers || [], report.address, filters, report.events);
    const activity = extractWalletActivity(report.address, [], transfers);
    flow = { ...flow, transfers, flows: activity.flows, associations: activity.associations };
  }
  const funding = report.funding ? { ...report.funding, groups: report.funding.groups.map(group => {
    const receipts = group.receipts.filter(row => !ignored.has(row.signature) && signatures.has(row.entrySignature) && (filters.enabled || ACTIONS).includes('receive'));
    return { ...group, receipts, wallets: [...new Set(receipts.map(row => row.destination))] };
  }).filter(group => group.wallets.length >= 2) } : null;
  const tokenTransfers = report.tokenTransfers?.filter(row => !ignored.has(row.signature)
    && (!filters.mint || filters.mint === 'all' || row.mint === filters.mint)
    && (filters.enabled || ACTIONS).some(side => side === 'send' || side === 'receive'));
  const next = { ...report, events, flow, funding, tips, tokenTransfers, positions: positionsFor(events, holdings, report.launches?.[0] || null), cohorts: cohortsFor(events, tips) };
  return { ...next, findings: findingsFor(next) };
}

function summarizeWindow(events, transfers, wallet) {
  const trades = events.filter(isTrade);
  return {
    entries: trades.filter(row => row.side === 'buy').length,
    exits: trades.filter(row => row.side === 'sell').length,
    wallets: new Set(trades.map(row => row.wallet)).size,
    inferred: trades.filter(row => row.status === 'inferred').length,
    solIn: transfers.filter(row => row.asset === 'SOL' && row.destination === wallet).reduce((sum, row) => sum + row.amount, 0),
    solOut: transfers.filter(row => row.asset === 'SOL' && row.source === wallet).reduce((sum, row) => sum + row.amount, 0),
    events, transfers,
  };
}

export function comparePost(post, minutes, events, transfers, wallet) {
  // Chain timestamps have second precision. Keep the post second separate.
  const anchor = Math.floor(Date.parse(post.createdAt) / 1000) * 1000;
  const length = minutes * 60000;
  const before = row => timeOf(row) >= anchor - length && timeOf(row) < anchor;
  const after = row => timeOf(row) >= anchor + 1000 && timeOf(row) <= anchor + length;
  const sameSecond = row => timeOf(row) >= anchor && timeOf(row) < anchor + 1000;
  return {
    before: summarizeWindow(events.filter(before), transfers.filter(before), wallet),
    after: summarizeWindow(events.filter(after), transfers.filter(after), wallet),
    sameSecond: summarizeWindow(events.filter(sameSecond), transfers.filter(sameSecond), wallet),
    minutes, anchor,
  };
}

/**
 * Keep the provider's early and recent reads on separate time axes. The full
 * sample sets the bucket boundaries so filtering never moves a receipt in time.
 * @param {any[]} sample
 * @param {any[]} visible
 */
export function tradeTimeline(sample, visible) {
  const visibleIds = new Set(visible.map(row => row.id));
  const windows = new Map();
  let undated = 0;
  for (const row of sample.filter(isTrade)) {
    const time = timeOf(row);
    if (!Number.isFinite(time)) {
      if (visibleIds.has(row.id)) undated++;
      continue;
    }
    const key = row.window === 'early' ? 'early' : 'recent';
    const rows = windows.get(key) || [];
    rows.push({ row, time });
    windows.set(key, rows);
  }
  const samples = [];
  for (const key of ['early', 'recent']) {
    const rows = windows.get(key);
    if (!rows) continue;
    rows.sort((a, b) => a.time - b.time || a.row.slot - b.row.slot);
    const first = rows[0].time, last = rows.at(-1).time;
    const periods = 6;
    const width = Math.ceil((last - first + 1) / (periods * 1000)) * 1000;
    const bins = Array.from({ length: Math.floor((last - first) / width) + 1 }, (_, index) => {
      const from = first + width * index;
      return { from, to: Math.min(from + width - 1, last), buys: 0, sells: 0, events: [] };
    });
    const wallets = new Set();
    let buys = 0, sells = 0;
    for (const { row, time } of rows) {
      if (!visibleIds.has(row.id)) continue;
      const bin = bins[Math.floor((time - first) / width)];
      bin.events.push(row);
      wallets.add(row.wallet);
      if (row.side === 'buy') { bin.buys++; buys++; }
      else { bin.sells++; sells++; }
    }
    samples.push({ key, first, last, bins, buys, sells, wallets: wallets.size });
  }
  return { samples, undated };
}

/** @param {{minutes?:number, posts?:any[], cohorts?:any[], funding?:any[], positions?:any[]}} options */
export function activityPatterns(events, options = {}) {
  const { minutes = 15, posts = [], cohorts = [], funding = [], positions = [] } = options;
  const byMint = new Map();
  for (const row of events) {
    if (!isTrade(row) || !Number.isFinite(timeOf(row)) || !Number.isFinite(row.amount) || row.amount <= 0) continue;
    const list = byMint.get(row.mint) || [];
    list.push(row);
    byMint.set(row.mint, list);
  }
  const waves = [];
  const duration = minutes * 60000;
  for (const [mint, rows] of byMint) {
    rows.sort((a, b) => timeOf(a) - timeOf(b) || a.slot - b.slot);
    for (let start = 0; start < rows.length;) {
      const from = timeOf(rows[start]);
      let end = start + 1;
      while (end < rows.length && timeOf(rows[end]) - from < duration) end++;
      const segment = rows.slice(start, end);
      start = end;
      const signatures = [...new Set(segment.map(row => row.signature))];
      const slots = new Set(segment.map(row => row.slot).filter(Number.isInteger));
      if (signatures.length < 3 || slots.size < 2) continue;
      const bought = segment.filter(row => row.side === 'buy').reduce((sum, row) => sum + row.amount, 0);
      const sold = segment.filter(row => row.side === 'sell').reduce((sum, row) => sum + row.amount, 0);
      const share = bought / (bought + sold);
      if (share > 1 / 3 && share < 2 / 3) continue;
      const bias = share >= 2 / 3 ? 'buy' : 'sell';
      const dominant = segment.filter(row => row.side === bias);
      // A single large trade cannot establish a repeated pattern.
      if (new Set(dominant.map(row => row.signature)).size < 2 || new Set(dominant.map(row => row.slot).filter(Number.isInteger)).size < 2) continue;
      const wallets = [...new Set(dominant.map(row => row.wallet))];
      const to = timeOf(segment.at(-1));
      const nearPosts = posts.filter(post => {
        const stamp = Date.parse(post.createdAt);
        return stamp >= from - duration && stamp <= to + duration;
      }).map(post => post.id);
      const sameSlot = cohorts.filter(group => group.mint === mint && group.signatures?.filter(signature => signatures.includes(signature)).length >= 2).length;
      const sharedSenders = funding.filter(group => group.wallets?.filter(wallet => wallets.includes(wallet)).length >= 2).length;
      const holdings = positions.filter(row => row.mint === mint && wallets.includes(row.wallet) && row.holding != null);
      waves.push({
        id: mint + ':' + from, mint, bias, from, to, bought, sold, buyShare: share, wallets, signatures,
        slots: slots.size, events: segment, inferred: segment.filter(row => row.status === 'inferred').length,
        postContext: posts.length ? nearPosts.length ? 'near' : 'outside' : 'untracked', nearPosts,
        sameSlot, sharedSenders, holdingsRead: holdings.length, holding: holdings.reduce((sum, row) => sum + row.holding, 0),
      });
    }
  }
  return waves.sort((a, b) => b.to - a.to || b.signatures.length - a.signatures.length);
}
