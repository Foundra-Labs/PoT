import { TOKEN_PROGRAMS } from './wallet.mjs';

export const EXIT_LOOKBACK = 7 * 86400;
export const EXIT_WINDOW = 86400;
export const EXIT_ROUTE_LIMIT = 5;
export const EXIT_MANUAL_LIMIT = 12;
export const EXIT_PAGE_SIZE = 40;
export const EXIT_CACHE_MS = 120000;

const quoteAssets = new Set([
  'SOL',
  'So11111111111111111111111111111111111111111',
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
]);
const addressOf = account => typeof account === 'string' ? account : account?.pubkey;
const byNewest = (a, b) => b.slot - a.slot || (b.index ?? -1) - (a.index ?? -1);

/** Read wallet-signed transfers with both owners in the receipt. Inner instructions require explicit opt-in. */
export function directTokenTransfers(wallet, records, selectedMint = '', includeInner = false) {
  const transfers = new Map();
  for (const { signature, tx } of records) {
    const message = tx?.transaction?.message, meta = tx?.meta;
    const keys = message?.accountKeys || [];
    if (!signature || !meta || meta.err || !Number.isInteger(tx.slot) ||
        !Number.isInteger(tx.blockTime) || tx.blockTime <= 0) continue;
    const signers = new Set(keys.filter(key => key?.signer === true).map(addressOf));
    const before = new Map((meta.preTokenBalances || []).map(row => [addressOf(keys[row.accountIndex]), row]));
    const after = new Map((meta.postTokenBalances || []).map(row => [addressOf(keys[row.accountIndex]), row]));
    const instructions = (message.instructions || []).map((instruction, index) => ({instruction,index}));
    if (includeInner) for (const group of meta.innerInstructions || []) {
      if (!Number.isInteger(group.index) || !instructions[group.index]) continue;
      for (const [offset,instruction] of (group.instructions || []).entries()) instructions.push({instruction,index:'i'+group.index+'.'+offset});
    }
    for (const {index,instruction} of instructions) {
      if (!TOKEN_PROGRAMS.includes(addressOf(instruction.programId))) continue;
      const parsed = instruction.parsed, info = parsed?.info;
      if (!['transfer', 'transferChecked'].includes(parsed?.type) || !info?.authority) continue;
      const source = info.authority;
      if ((wallet && wallet !== source) || !signers.has(source)) continue;
      if (!info.source || !info.destination) continue;
      const sender = before.get(info.source), receiver = after.get(info.destination);
      const mint = sender?.mint, recipient = receiver?.owner;
      if (sender?.owner !== source || !mint || (selectedMint ? mint !== selectedMint : quoteAssets.has(mint)) || receiver?.mint !== mint ||
          !recipient || recipient === source || (info.mint && info.mint !== mint)) continue;
      const previousOwner = before.get(info.destination)?.owner;
      const nextOwner = after.get(info.source)?.owner;
      if ((previousOwner && previousOwner !== recipient) || (nextOwner && nextOwner !== source)) continue;
      const decimals = info.tokenAmount?.decimals ?? sender.uiTokenAmount?.decimals;
      const raw = info.tokenAmount?.amount ?? info.amount;
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18 ||
          decimals !== sender.uiTokenAmount?.decimals || decimals !== receiver.uiTokenAmount?.decimals ||
          typeof raw !== 'string' || !/^[0-9]{1,20}$/.test(raw)) continue;
      const amount = Number(raw) / 10 ** decimals;
      if (!(amount > 0)) continue;
      const prior = before.get(info.destination);
      const priorRaw = prior?.uiTokenAmount?.amount;
      const priorDestinationBalance = prior?.mint === mint && prior.owner === recipient &&
        prior.uiTokenAmount?.decimals === decimals && typeof priorRaw === 'string' && /^[0-9]{1,20}$/.test(priorRaw)
        ? Number(priorRaw) / 10 ** decimals : null;
      const id = signature + ':' + index;
      const transfer = { id, signature, slot: tx.slot, time: new Date(tx.blockTime * 1000).toISOString(),
        index: tx.transactionIndex ?? null, source, recipient, mint, amount, destination: info.destination, priorDestinationBalance };
      if (!transfers.has(id) || transfer.index != null) transfers.set(id, transfer);
    }
  }
  return [...transfers.values()];
}

/** Merge repeated reads and group distinct transfer receipts by recipient and mint. */
export function exitRoutesFor(transfers) {
  const unique = new Map();
  for (const row of transfers) {
    if (!unique.has(row.id) || row.index != null) unique.set(row.id, row);
  }
  const routes = new Map();
  for (const row of [...unique.values()].sort(byNewest)) {
    const id = row.recipient + ':' + row.mint;
    const route = routes.get(id) || { id, recipient: row.recipient, mint: row.mint, receipts: new Map() };
    const previous = route.receipts.get(row.signature);
    route.receipts.set(row.signature, previous ? {
      ...previous, amount: previous.amount + row.amount,
      destination: previous.destination === row.destination ? previous.destination : null,
      priorDestinationBalance: previous.destination === row.destination ? previous.priorDestinationBalance : null,
    } : row);
    routes.set(id, route);
  }
  return [...routes.values()].map(({ receipts, ...route }) => ({ ...route, transfers: [...receipts.values()] }));
}

/** Standard RPC provides the newest signature page. Keep window candidates, earliest first. */
export function exitSignatureCandidates(rows, transfer, through) {
  const from = Date.parse(transfer.time) / 1000;
  return rows.filter(row => !row.err && row.signature && row.signature !== transfer.signature &&
    row.slot >= transfer.slot && (row.blockTime == null || (row.blockTime >= from && row.blockTime <= through)))
    .sort((a, b) => a.slot - b.slot).map(row => row.signature);
}

export function recipientSales(transfer, events, through) {
  const sentAt = Date.parse(transfer.time);
  const sales = new Map();
  for (const event of events) {
    if (event.side !== 'sell' || event.wallet !== transfer.recipient || event.mint !== transfer.mint ||
        !event.signature || event.signature === transfer.signature || !Number.isInteger(event.slot) ||
        !Number.isFinite(event.amount) || event.amount <= 0) continue;
    const supportedRoute = event.status === 'inferred' && event.quote?.direction === 'received' && event.quote.amount > 0;
    if (event.status !== 'observed' && !supportedRoute) continue;
    const after = event.slot > transfer.slot || (event.slot === transfer.slot &&
      Number.isInteger(transfer.index) && Number.isInteger(event.index) && event.index > transfer.index);
    const soldAt = Date.parse(event.time), delay = (soldAt - sentAt) / 1000;
    if (!after || !Number.isFinite(delay) || delay < 0 || delay > EXIT_WINDOW || soldAt > through * 1000) continue;
    sales.set(event.signature, { ...event, delay });
  }
  return [...sales.values()].sort((a, b) => byNewest(b, a));
}

/** Keep each sale once on a route. Transfer checks reference the receipt by signature. */
export function withTransferCheck(route, transfer, result) {
  const { sales, ...coverage } = result;
  const saleReceipts = { ...route.saleReceipts };
  const saleSignatures = [];
  for (const sale of sales) {
    const { delay, ...receipt } = sale;
    saleReceipts[sale.signature] = receipt;
    saleSignatures.push(sale.signature);
  }
  const checks = { ...route.checks, [transfer.signature]: { ...coverage, saleSignatures } };
  // A refreshed window can replace earlier results.
  const used = new Set(Object.values(checks).flatMap(check => check.saleSignatures));
  for (const signature of Object.keys(saleReceipts)) if (!used.has(signature)) delete saleReceipts[signature];
  return { ...route, checks, saleReceipts };
}

/** Import the single first-transfer check from an older saved case. */
export function normalizedExitRoute(route) {
  if (!route.check || route.checks) return route;
  const { check, ...rest } = route;
  return withTransferCheck(rest, route.transfers[0], check);
}

function transferView(route, transfer, ignored, sellsVisible) {
  const check = route.checks?.[transfer.signature] ?? null;
  const signatures = check?.saleSignatures || [];
  const sales = sellsVisible ? signatures.filter(sig => !ignored.has(sig)).map(sig => {
    const sale = route.saleReceipts[sig];
    return { ...sale, delay: (Date.parse(sale.time) - Date.parse(transfer.time)) / 1000 };
  }) : [];
  return { check, sales, hidden: signatures.length - sales.length,
    targetable: !check || check.open || check.status === 'unavailable' };
}

/** @param {any[]} transfers @param {any} scan @param {{enabled?: string[], ignored?: string[], mint?: string}} filters */
export function exitTrailView(transfers, scan, filters) {
  const ignored = new Set(filters.ignored || []);
  const rows = scan?.routes ?? exitRoutesFor(transfers);
  if (filters.enabled && !filters.enabled.includes('send')) return [];
  const sellsVisible = !filters.enabled || filters.enabled.includes('sell');
  return rows.filter(route => !filters.mint || filters.mint === 'all' || route.mint === filters.mint)
    .flatMap(raw => {
      const route = normalizedExitRoute(raw);
      const transfers = route.transfers.filter(row => !ignored.has(row.signature));
      if (!transfers.length) return [];
      const anchors = Object.fromEntries(transfers.map(row => [
        row.signature, transferView(route, row, ignored, sellsVisible),
      ]));
      const preferred = transfers.find(row => anchors[row.signature].sales.length)?.signature ?? transfers[0].signature;
      return [{ id: route.id, mint: route.mint, recipient: route.recipient, transfers, anchors, preferred, ...anchors[preferred] }];
    }).sort((a, b) => Number(b.sales.length > 0) - Number(a.sales.length > 0));
}
