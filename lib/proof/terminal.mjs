import { decode58, inspectTransaction, PUMP_PROGRAM } from './core.mjs';
import { resolvedAccountKeys } from './transaction-accounts.mjs';

const SOL = 'So11111111111111111111111111111111111111112';
const NATIVE_SOL = 'So11111111111111111111111111111111111111111';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const PUMP_SWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const PUMP_MULTI_HOP = '2b644913e9f66f94';
const VENUES = {
  [PUMP_PROGRAM]: 'Pump.fun',
  [PUMP_SWAP]: 'PumpSwap',
  [JUPITER]: 'Jupiter',
};
// Pump SDK 4.3.1 PumpSwap IDL. All six variants use user/base/quote at 1/3/4.
const PUMP_SWAP_TRADES = {
  '66063d1201daebea': 'buy',
  'c62e1552b4d9e870': 'buy',
  'c2ab1c46684d5b2f': 'buy',
  'b817ee6167c5d33d': 'buy',
  '33e685a4017f83ad': 'sell',
  '5df6823ce7e940b2': 'sell',
};
// Jupiter v6 route layouts. Transfer authority, source and destination token
// accounts, then source and destination mint when present in the instruction.
const JUPITER_ROUTES = {
  e517cb977ae3ad2a: [1, 2, 3, null, 5], // route
  '96564774a75d0e68': [1, 2, 3, null, 5], // route_with_token_ledger
  d033ef977b2bed5c: [1, 2, 3, 5, 6], // exact_out_route
  c1209b3341d69c81: [2, 3, 6, 7, 8], // shared_accounts_route
  e6798f50779f6aaa: [2, 3, 6, 7, 8], // shared_accounts_route_with_token_ledger
  b0d169a89a7d453e: [2, 3, 6, 7, 8], // shared_accounts_exact_out_route
  bb64facc31c4af14: [0, 1, 2, 3, 4], // route_v2
  d19853937cfed8e9: [1, 2, 5, 6, 7], // shared_accounts_route_v2
};
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const key = account => typeof account === 'string' ? account : account?.pubkey;
const iso = seconds => seconds ? new Date(seconds * 1000).toISOString() : null;
const isTrade = event => event.side === 'buy' || event.side === 'sell';
const byOrder = (a, b) => a.slot - b.slot || (a.index ?? 0) - (b.index ?? 0);

export function walletCaseSignatures(snapshot) {
  const rows = [...(snapshot.transfers || [])].sort((a, b) => {
    const tokenFirst = Number(b.asset !== 'SOL') - Number(a.asset !== 'SOL');
    return tokenFirst || (b.slot || 0) - (a.slot || 0);
  });
  return [...new Set([...rows.map(row => row.signature), ...(snapshot.sampledSignatures || [])].filter(Boolean))];
}

function tokenChanges(meta) {
  const balances = new Map();
  for (const [side, rows] of [['before', meta.preTokenBalances], ['after', meta.postTokenBalances]]) {
    for (const row of rows || []) {
      if (!row.owner || !row.mint) continue;
      const amount = Number(row.uiTokenAmount?.amount) / 10 ** row.uiTokenAmount?.decimals;
      if (!Number.isFinite(amount)) continue;
      const id = row.owner + ':' + row.mint;
      const balance = balances.get(id) || { wallet: row.owner, mint: row.mint, before: 0, after: 0 };
      balance[side] += amount;
      balances.set(id, balance);
    }
  }
  return [...balances.values()].map(row => ({ ...row, delta: row.after - row.before }));
}

function exchangeInstructions(instructions) {
  const poolTrades = [], routes = [];
  for (const ix of instructions) {
    const program = key(ix.programId);
    if ((program !== PUMP_SWAP && program !== JUPITER) || !ix.data || !Array.isArray(ix.accounts)) continue;
    let prefix;
    try { prefix = hex(decode58(ix.data).subarray(0, 8)); } catch { continue; }
    if (program === PUMP_SWAP) {
      if (prefix === PUMP_MULTI_HOP) {
        // MultiHopSwap is the parent instruction. The curve CPI inside it can
        // spend intermediate pool balances and is not a separate wallet trade.
        const [wallet, sourceAccount, destinationAccount] = ix.accounts.map(key);
        if (wallet && sourceAccount && destinationAccount) routes.push({ wallet, sourceAccount, destinationAccount, venue: 'PumpSwap', instruction: ix });
        continue;
      }
      const direction = PUMP_SWAP_TRADES[prefix];
      const [, wallet, , mint, quoteMint] = ix.accounts.map(key);
      if (direction && wallet && mint && quoteMint) poolTrades.push({ wallet, mint, quoteMint, direction, venue: 'PumpSwap' });
    } else {
      const layout = JUPITER_ROUTES[prefix];
      if (!layout) continue;
      const [authority, source, destination, input, output] = layout;
      const wallet = key(ix.accounts[authority]);
      const sourceAccount = key(ix.accounts[source]), destinationAccount = key(ix.accounts[destination]);
      if (!wallet || !sourceAccount || !destinationAccount) continue;
      routes.push({ wallet, sourceAccount, destinationAccount, inputMint: key(ix.accounts[input]), outputMint: key(ix.accounts[output]), venue: 'Jupiter', instruction: ix });
    }
  }
  return { poolTrades, routes };
}

function accountMints(meta, accounts, instructions) {
  const mints = new Map();
  for (const row of [...(meta.preTokenBalances || []), ...(meta.postTokenBalances || [])]) {
    const address = key(accounts[row.accountIndex]);
    if (address && row.owner && row.mint) mints.set(row.owner + ':' + address, row.mint);
  }
  // An account created and closed during a swap can lack pre/post balances.
  for (const ix of instructions) {
    if (!['spl-token', 'spl-token-2022'].includes(ix.program) || !/^initializeAccount[23]?$/.test(ix.parsed?.type || '')) continue;
    const { owner, account, mint } = ix.parsed.info || {};
    if (owner && account && mint) mints.set(owner + ':' + account, mint);
  }
  return mints;
}

const quoteUnit = mint => ['SOL', SOL, NATIVE_SOL].includes(mint) ? 'SOL' : mint === USDC ? 'USDC' : null;

function routedQuote(route, outer, inner, owner, accountMints, quoteChanges, baseDelta) {
  const outerIndex = outer.indexOf(route.instruction);
  const group = inner.find(row => outerIndex < 0 ? row.instructions?.includes(route.instruction) : row.index === outerIndex);
  const changes = { SOL: 0, USDC: 0 };
  for (const ix of group?.instructions || []) {
    if (!['spl-token', 'spl-token-2022'].includes(ix.program) || !['transfer', 'transferChecked'].includes(ix.parsed?.type)) continue;
    const info = ix.parsed.info;
    if (!info) continue;
    const from = accountMints.get(owner + ':' + info.source), to = accountMints.get(owner + ':' + info.destination);
    if (Boolean(from) === Boolean(to)) continue;
    const mint = from || to, asset = quoteUnit(mint);
    if (!asset || (info.mint && info.mint !== mint)) continue;
    const decimals = asset === 'SOL' ? 9 : 6;
    if (info.tokenAmount?.decimals != null && info.tokenAmount.decimals !== decimals) continue;
    const amount = Number(info.tokenAmount?.amount ?? info.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    changes[asset] += (from ? -amount : amount) / 10 ** decimals;
  }
  // A route can use a stablecoin in the middle. Require a net transfer in
  // this instruction group and an opposing wallet delta in the same asset.
  const legs = Object.entries(changes).filter(([asset, delta]) => delta * baseDelta < 0 && quoteChanges[asset] * baseDelta < 0);
  if (legs.length !== 1) return null;
  const [[asset, delta]] = legs;
  return { asset, amount: Math.abs(delta), direction: delta < 0 ? 'spent' : 'received' };
}

/** @param {any[]} records @param {{wallet?: string, mint?: string, tips?: string[]}} options */
export function readActivity(records, { wallet, mint, tips = [] } = {}) {
  const events = [], launches = [], tipReceipts = [], seen = new Set();
  let irrelevant = 0, signedByWallet = 0;
  for (const { signature, tx, window } of records) {
    if (seen.has(signature) || !tx?.meta || tx.meta.err || !tx.transaction?.message) continue;
    seen.add(signature);
    const message = tx.transaction.message;
    const accounts = resolvedAccountKeys(tx);
    if (!accounts) continue;
    const payer = key(accounts[0]);
    const signers = accounts.filter(a => a?.signer).map(key);
    if (wallet && signers.includes(wallet)) signedByWallet++;
    const outer = message.instructions || [], inner = tx.meta.innerInstructions || [];
    const instructions = [...outer, ...inner.flatMap(group => group.instructions || [])];
    const decoded = inspectTransaction(tx, signature, mint);
    const { poolTrades, routes } = exchangeInstructions(instructions);
    const directTrades = [...(decoded?.trades || []).map(row => ({ ...row, venue: 'Pump.fun' })), ...poolTrades];
    const tokenAccounts = routes.length ? accountMints(tx.meta, accounts, instructions) : new Map();
    const time = iso(tx.blockTime);
    if (decoded?.launch) launches.push({ ...decoded.launch, payer, signers, signature, slot: tx.slot, time });
    const venue = instructions.map(ix => VENUES[key(ix.programId)]).find(Boolean) || null;
    const liquidity = instructions.some(ix => ['mintTo', 'mintToChecked', 'burn', 'burnChecked'].includes(ix.parsed?.type));
    const balances = tokenChanges(tx.meta);
    const owners = wallet ? [wallet] : signers;
    const beforeCount = events.length;
    for (const owner of owners) {
      const owned = balances.filter(row => row.wallet === owner);
      const base = owned.filter(row => row.mint !== SOL && row.mint !== USDC && Math.abs(row.delta) > 1e-10);
      const index = accounts.findIndex(account => key(account) === owner);
      const native = index < 0 ? 0 : ((tx.meta.postBalances?.[index] || 0) - (tx.meta.preBalances?.[index] || 0) + (owner === payer ? tx.meta.fee || 0 : 0)) / 1e9;
      const quoteChanges = { SOL: native + (owned.find(row => row.mint === SOL)?.delta || 0), USDC: owned.find(row => row.mint === USDC)?.delta || 0 };
      const ownerRoutes = routes.filter(route => route.wallet === owner);
      const jupiterRoutes = ownerRoutes.filter(route => route.venue === 'Jupiter');
      const candidates = jupiterRoutes.length ? jupiterRoutes : ownerRoutes;
      for (const row of base.filter(row => !mint || row.mint === mint)) {
        const direction = row.delta > 0 ? 'buy' : 'sell';
        const direct = directTrades.filter(trade => trade.wallet === owner && trade.mint === row.mint);
        const decodedTrade = direct.length > 0 && direct.every(trade => trade.direction === direction);
        const route = candidates.length === 1 ? candidates[0] : null;
        const buy = direction === 'buy';
        const baseAccount = buy ? route?.destinationAccount : route?.sourceAccount;
        const routeMatches = route && tokenAccounts.get(owner + ':' + baseAccount) === row.mint;
        const directQuote = direct[0]?.quoteMint;
        const routeQuote = buy
          ? route?.inputMint || tokenAccounts.get(owner + ':' + route?.sourceAccount)
          : route?.outputMint || tokenAccounts.get(owner + ':' + route?.destinationAccount);
        const quoteMint = decodedTrade
          ? direct.every(trade => trade.quoteMint === directQuote) ? directQuote : null
          : routeMatches ? routeQuote : null;
        const unit = quoteUnit(quoteMint);
        const delta = unit ? quoteChanges[unit] : 0;
        // A wallet-level quote delta cannot be allocated to multiple changed assets.
        const balanceQuote = base.length === 1 && unit && Number.isFinite(delta) && delta * row.delta < 0
          ? { asset: unit, amount: Math.abs(delta), direction: buy ? 'spent' : 'received' }
          : null;
        const pumpRoute = routeMatches && route.venue === 'PumpSwap';
        const settlement = base.length === 1 && !decodedTrade && pumpRoute
          ? routedQuote(route, outer, inner, owner, tokenAccounts, quoteChanges, row.delta)
          : null;
        const quote = settlement && (!unit || settlement.asset === unit) ? settlement : balanceQuote;
        const inferred = direct.length === 0 && routeMatches && (quote || pumpRoute) && !liquidity;
        const trade = signers.includes(owner) && (decodedTrade || inferred);
        events.push({
          id: signature + ':' + owner + ':' + row.mint, wallet: owner, mint: row.mint,
          side: trade ? direction : row.delta > 0 ? 'receive' : 'send',
          status: trade && !decodedTrade ? 'inferred' : 'observed',
          basis: trade
            ? decodedTrade ? 'Decoded ' + direct[0].venue + ' trade and owner balance change' : 'Signed ' + route.venue + ' route and owner settlement'
            : 'Owner token balance change',
          amount: Math.abs(row.delta), before: row.before, after: row.after,
          quote: trade ? quote : null,
          signature, time, slot: tx.slot, index: tx.transactionIndex ?? null, window, payer,
          venue: trade ? decodedTrade ? direct[0].venue : route.venue : venue,
        });
      }
    }
    if (events.length === beforeCount) irrelevant++;
    for (const ix of instructions) {
      const info = ix.parsed?.info;
      if (ix.program === 'system' && ix.parsed?.type === 'transfer' && tips.includes(info?.destination)) {
        tipReceipts.push({ signature, time, slot: tx.slot, payer: info.source, recipient: info.destination, amount: Number(info.lamports) / 1e9 });
      }
    }
  }
  return { events: events.sort(byOrder), launches: launches.sort(byOrder), tipReceipts, irrelevant, signedByWallet };
}

/** @param {any[]} events @param {Record<string, {amount:number, at:string}>} holdings @param {{slot:number}|null} launch */
export function positionsFor(events, holdings = {}, launch = null) {
  const rows = new Map();
  for (const event of events) {
    const id = event.wallet + ':' + event.mint;
    const row = rows.get(id) || { id, wallet: event.wallet, mint: event.mint, buys: 0, sells: 0, bought: 0, sold: 0, received: 0, sent: 0, events: [], quotes: {} };
    row.events.push(event);
    if (event.side === 'buy') { row.buys++; row.bought += event.amount; }
    if (event.side === 'sell') { row.sells++; row.sold += event.amount; }
    if (event.side === 'receive') row.received += event.amount;
    if (event.side === 'send') row.sent += event.amount;
    if (event.quote) {
      const quote = row.quotes[event.quote.asset] || { spent: 0, received: 0 };
      quote[event.quote.direction] += event.quote.amount;
      row.quotes[event.quote.asset] = quote;
    }
    rows.set(id, row);
  }
  return [...rows.values()].map(row => {
    const holding = holdings[row.id];
    const firstBuy = row.events.find(event => event.side === 'buy') || null;
    const lastSell = row.events.findLast(event => event.side === 'sell') || null;
    let behavior = row.sent ? 'Transferred out' : 'Received tokens';
    if (row.buys) behavior = 'Observed buying';
    if (row.sells) behavior = holding?.amount === 0 ? 'Sold · zero now' : holding?.amount > 0 ? 'Sold · still holding' : 'Observed selling';
    return { ...row, holding: holding?.amount ?? null, balanceAt: holding?.at ?? null, firstBuy, lastSell, behavior, launchSlots: firstBuy && launch ? firstBuy.slot - launch.slot : null };
  }).sort((a, b) => b.buys + b.sells - a.buys - a.sells || b.events.length - a.events.length);
}

const emptyQuote = () => ({ out: 0, in: 0, buys: 0, sells: 0 });

/** Summarize classified trades only, keeping quote currencies and token quantities separate. */
export function tradeFlowFor(positions, window = 'all') {
  const rows = [];
  const totals = { SOL: emptyQuote(), USDC: emptyQuote() };
  let tradeCount = 0, inferred = 0;
  for (const position of positions) {
    const trades = position.events.filter(row => isTrade(row) && (window === 'all' || (row.window || 'recent') === window));
    if (!trades.length) continue;
    const quote = { SOL: emptyQuote(), USDC: emptyQuote() };
    let buys = 0, sells = 0, netTokens = 0;
    for (const trade of trades) {
      const buy = trade.side === 'buy';
      if (buy) buys++;
      else sells++;
      netTokens += (buy ? 1 : -1) * trade.amount;
      if (trade.status === 'inferred') inferred++;
      const leg = trade.quote;
      if (!leg || !['SOL', 'USDC'].includes(leg.asset) || leg.direction !== (buy ? 'spent' : 'received') || !Number.isFinite(leg.amount) || leg.amount <= 0) continue;
      const value = buy ? 'out' : 'in', count = buy ? 'buys' : 'sells';
      quote[leg.asset][value] += leg.amount;
      quote[leg.asset][count]++;
      totals[leg.asset][value] += leg.amount;
      totals[leg.asset][count]++;
    }
    tradeCount += trades.length;
    rows.push({
      id: position.id, wallet: position.wallet, mint: position.mint,
      holding: position.holding, balanceAt: position.balanceAt,
      buys, sells, netTokens, quote, latest: trades.at(-1),
    });
  }
  return { rows, totals, tradeCount, inferred };
}

export function cohortsFor(events, tips = []) {
  const groups = new Map();
  for (const event of events.filter(row => row.side === 'buy' && Number.isInteger(row.slot))) {
    const id = event.mint + ':' + event.slot;
    const group = groups.get(id) || { id, mint: event.mint, slot: event.slot, time: event.time, entries: [] };
    if (!group.entries.some(row => row.wallet === event.wallet)) group.entries.push(event);
    groups.set(id, group);
  }
  return [...groups.values()].filter(group => group.entries.length > 1).map(group => {
    const signatures = [...new Set(group.entries.map(row => row.signature))];
    return { ...group, wallets: group.entries.map(row => row.wallet), signatures, tips: tips.filter(row => signatures.includes(row.signature)), status: 'candidate' };
  }).sort((a, b) => b.wallets.length - a.wallets.length || a.slot - b.slot);
}

export function sharedFunding(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.entry?.time) continue;
    for (const transfer of row.transfers) {
      const age = Date.parse(row.entry.time) - Date.parse(transfer.time);
      if (transfer.asset !== 'SOL' || transfer.destination !== row.wallet || transfer.source === row.wallet || !Number.isFinite(age) || age < 0 || age > 86400000) continue;
      if (transfer.signature === row.entry.signature || (transfer.slot && row.entry.slot && transfer.slot >= row.entry.slot)) continue;
      const group = groups.get(transfer.source) || { source: transfer.source, wallets: new Set(), receipts: [] };
      group.wallets.add(row.wallet);
      group.receipts.push({ ...transfer, entrySignature: row.entry.signature });
      groups.set(transfer.source, group);
    }
  }
  return [...groups.values()].filter(group => group.wallets.size > 1).map(group => ({ ...group, wallets: [...group.wallets] }));
}

export function findingsFor(caseData) {
  const findings = [], { positions, cohorts, events, launches, identities } = caseData;
  const name = wallet => identities[wallet]?.name || wallet.slice(0, 5) + '…' + wallet.slice(-4);
  const creator = launches[0]?.creator;
  const sales = events.filter(event => event.wallet === creator && event.side === 'sell');
  if (sales.length) findings.push({ title: 'Declared creator on the sell side', text: name(creator) + ' has ' + sales.length + ' sampled sales. Compare launch attribution and sale receipts.', status: sales.some(e => e.status === 'inferred') ? 'inferred' : 'observed', receipts: sales.map(e => e.signature), position: sales[0].wallet + ':' + sales[0].mint });
  if (cohorts[0]) {
    const group = cohorts[0];
    findings.push({ title: group.wallets.length + ' wallets entered in one slot', text: 'Slot ' + group.slot + ' contains a same-token entry cohort. ' + group.tips.length + ' matching Jito tip payments were observed.', status: 'inferred', receipts: group.signatures, tab: 'Cohorts' });
  }
  const position = positions.find(row => row.sells && row.holding === 0) || positions.find(row => row.sells && row.buys) || positions.find(row => row.sells || row.buys);
  if (position) findings.push({ title: name(position.wallet) + ' · ' + position.behavior, text: position.buys + ' sampled entries and ' + position.sells + ' exits. Inspect the position for timing, token amounts, and quote movement.', status: position.events.some(e => isTrade(e) && e.status === 'inferred') ? 'inferred' : 'observed', receipts: position.events.filter(isTrade).map(e => e.signature), position: position.id });
  const payments = (caseData.flow?.transfers || []).filter(row => row.asset === 'SOL' && row.source === caseData.address).sort((a, b) => b.amount - a.amount);
  if (payments[0]) findings.push({ title: 'Largest sampled SOL outflow', text: Number(payments[0].amount.toPrecision(5)) + ' SOL to ' + name(payments[0].destination) + '. The transfer receipt shows the destination and amount.', status: 'observed', receipts: [payments[0].signature], tab: 'Funds' });
  if (!findings.length) findings.push({ title: 'Trade sequence unresolved', text: 'The returned sample contains no supported trade classification. Review the evidence coverage and explicit transfers.', status: 'unknown', receipts: [], tab: 'Evidence' });
  return findings;
}

/** Direct payments after the last sampled sale, in the same quote asset. */
export function paymentsAfterSale(transfers, sale) {
  if (!sale?.quote || !sale.time || !sale.slot) return [];
  return transfers.filter(transfer => {
    const elapsed = Date.parse(transfer.time) - Date.parse(sale.time);
    const quote = sale.quote.asset === 'USDC' ? USDC : sale.quote.asset;
    return transfer.source === sale.wallet && transfer.asset === quote && transfer.slot > sale.slot && elapsed >= 0 && elapsed <= 900000;
  }).sort((a, b) => a.slot - b.slot).slice(0, 8);
}
