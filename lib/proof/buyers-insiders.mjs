import { readTokenAccounts } from './token-account-read.mjs';

/** Early buyers and insider checks. Amounts come from parsed on-chain transactions
 * and token accounts. CoinGecko trade and holder rows are hints only.
 */
export const EARLY_BUYER_LIMIT = 8;
export const EARLY_TX_LIMIT = 16;
export const FUNDING_WINDOW_SECONDS = 30 * 60;
export const MIN_FUND_LAMPORTS = 5_000_000;

const DEFAULT_PUBKEY = '11111111111111111111111111111111';

function solscan(kind, id) {
  if (!id || id === DEFAULT_PUBKEY) return null;
  if (kind === 'token') return 'https://solscan.io/token/' + id;
  return kind === 'tx' ? 'https://solscan.io/tx/' + id : 'https://solscan.io/account/' + id;
}

function reason(severity, text, { account = null, signature = null, slot = null, mint = null } = {}) {
  const href = signature ? solscan('tx', signature) : (solscan('account', account) || solscan('token', mint));
  return { severity, text, account, signature, slot, href };
}

function percent(bps) {
  return (bps / 100).toFixed(2) + '%';
}

function shareSentence(prefix, position) {
  if (!position) return prefix + '.';
  if (position.bought > 0n && position.stillBps === 0 && position.soldBps === 0) return prefix + '. They moved under 0.01% of supply.';
  if (position.stillBps === 0 && position.bought > 0n) return prefix + ' and have since sold everything.';
  if (position.soldBps === 0) return prefix + '. They still hold ' + percent(position.stillBps) + ' of supply.';
  return prefix + '. They still hold ' + percent(position.stillBps) + ' of supply and have sold ' + percent(position.soldBps) + '.';
}

function earlyShare(position) {
  if (position.bought > 0n && position.stillBps === 0 && position.soldBps === 0) return 'Early buyers moved under 0.01% of supply.';
  if (position.stillBps === 0 && position.bought > 0n) return 'Early buyers have since sold everything.';
  if (position.soldBps === 0) return 'Early buyers still hold ' + percent(position.stillBps) + ' of supply.';
  return 'Early buyers still hold ' + percent(position.stillBps) + ' of supply and have sold ' + percent(position.soldBps) + '.';
}

function failed(check, read) {
  return reason('failed', check + ' read failed (' + read + ').');
}

function signersOf(tx) {
  const signers = new Set();
  for (const key of tx?.transaction?.message?.accountKeys || []) {
    if (key?.signer && typeof key.pubkey === 'string') signers.add(key.pubkey);
  }
  return signers;
}

function addBalance(map, row, mint) {
  if (row?.mint !== mint || typeof row.owner !== 'string') return;
  const amount = row.uiTokenAmount?.amount;
  if (!/^\d+$/.test(String(amount || ''))) return;
  map.set(row.owner, (map.get(row.owner) || 0n) + BigInt(amount));
}

/** Positive token changes for wallets that signed the transaction. */
export function buyerIncreases(tx, mint) {
  if (!tx?.meta || tx.meta.err) return [];
  const signers = signersOf(tx);
  if (!signers.size) return [];
  const before = new Map();
  const after = new Map();
  for (const row of tx.meta.preTokenBalances || []) addBalance(before, row, mint);
  for (const row of tx.meta.postTokenBalances || []) addBalance(after, row, mint);
  const increases = [];
  let sent = false;
  for (const owner of new Set([...before.keys(), ...after.keys()])) {
    const delta = (after.get(owner) || 0n) - (before.get(owner) || 0n);
    if (delta < 0n) sent = true;
    if (delta > 0n && signers.has(owner)) increases.push({ owner, amount: delta });
  }
  return sent ? increases : [];
}

export function solTransfersTo(tx, destination) {
  if (!tx?.transaction?.message || tx?.meta?.err || typeof destination !== 'string') return [];
  const signature = tx.signature || tx.transaction.signatures?.[0] || null;
  const instructions = [...(tx.transaction.message.instructions || []), ...(tx.meta?.innerInstructions || []).flatMap(group => group.instructions || [])];
  const transfers = [];
  for (const ix of instructions) {
    if (ix.program !== 'system' || ix.parsed?.type !== 'transfer') continue;
    const info = ix.parsed.info || {};
    if (info.destination !== destination || typeof info.source !== 'string') continue;
    if (!Number.isFinite(info.lamports) || info.lamports <= 0) continue;
    transfers.push({ funder: info.source, signature, slot: tx.slot, blockTime: Number.isFinite(tx.blockTime) ? tx.blockTime : null, lamports: info.lamports });
  }
  return transfers;
}

function bySlot(a, b) {
  return a.slot - b.slot || String(a.signature).localeCompare(String(b.signature)) || String(a.wallet).localeCompare(String(b.wallet));
}

function earlyWindow(events) {
  const ordered = [...events].sort(bySlot);
  const seen = [];
  for (const event of ordered) {
    if (seen.includes(event.wallet)) continue;
    if (seen.length === EARLY_BUYER_LIMIT) break;
    seen.push(event.wallet);
  }
  const last = seen[seen.length - 1];
  const limitSlot = ordered.find(event => event.wallet === last)?.slot ?? 0;
  const windowEvents = ordered.filter(event => seen.includes(event.wallet) && event.slot <= limitSlot);
  const wallets = seen.map(wallet => {
    const own = windowEvents.filter(event => event.wallet === wallet);
    const raw = own.reduce((sum, event) => sum + BigInt(event.rawAmount), 0n);
    return { wallet, signature: own[0].signature, slot: own[0].slot, blockTime: own[0].blockTime ?? null, rawAmount: raw.toString() };
  });
  return { events: windowEvents, wallets };
}

function cohortPosition(walletIds, walletRows, balances, supply) {
  if (!balances?.ok) return null;
  let bought = 0n;
  let still = 0n;
  for (const id of walletIds) {
    const got = BigInt(walletRows.find(row => row.wallet === id).rawAmount);
    const heldRaw = balances.byWallet?.[id];
    if (!/^\d+$/.test(String(heldRaw ?? ''))) return null;
    const held = BigInt(heldRaw);
    bought += got;
    still += held < got ? held : got;
  }
  const whole = BigInt(supply);
  if (whole <= 0n) return null;
  const sold = bought - still;
  return { bought, still, sold, stillBps: Number((still * 10000n) / whole), soldBps: Number((sold * 10000n) / whole) };
}

function cite(rows) {
  return [...rows].sort(bySlot)[0];
}

function acceptedFunding(wallets, funding, creator) {
  if (!funding?.ok) return { ok: false, read: funding?.read || 'getSignaturesForAddress' };
  const byFunder = new Map();
  for (const row of funding.rows || []) {
    const buy = wallets.find(item => item.wallet === row.wallet);
    if (!buy || row.signature === buy.signature || row.funder === row.wallet) continue;
    if (!Number.isFinite(row.lamports) || row.lamports < MIN_FUND_LAMPORTS) continue;
    if (row.blockTime == null || buy.blockTime == null) continue;
    if (row.blockTime > buy.blockTime || buy.blockTime - row.blockTime > FUNDING_WINDOW_SECONDS) continue;
    const list = byFunder.get(row.funder) || [];
    if (!list.some(item => item.wallet === row.wallet)) list.push(row);
    byFunder.set(row.funder, list);
  }
  const creatorRows = creator && byFunder.has(creator) ? byFunder.get(creator) : [];
  const shared = [...byFunder.entries()].filter(([funder, rows]) => funder !== creator && rows.length >= 2);
  return { ok: true, creatorRows, shared };
}

function coinGeckoLine(wallets, events, coinGecko, mint = null) {
  if (!coinGecko) return null;
  const signatures = new Set(coinGecko.tradeSignatures || []);
  const holders = new Set(coinGecko.holderAddresses || []);
  const matchedTx = events.find(event => signatures.has(event.signature));
  const matchedHolder = wallets.find(row => holders.has(row.wallet));
  if (!matchedTx && !matchedHolder) return null;
  const parts = [matchedTx ? 'trades' : null, matchedHolder ? 'top holders' : null].filter(Boolean);
  const source = matchedTx || matchedHolder;
  return reason('info', 'CoinGecko ' + parts.join(' and ') + ' include these buyers. The amounts are the on-chain token changes.', {
    account: source.wallet, signature: source.signature, slot: source.slot, mint,
  });
}

/** One plain line per finding. Shares use mint supply and on-chain balances. */
export function buyerReasons(evidence) {
  if (!evidence || evidence.ok === false) return [failed(evidence?.check || 'Early buyers', evidence?.read || 'getTransaction')];
  const { wallets, events, balances, funding, creator, supply, coinGecko, sampled } = evidence;
  const mint = evidence.mint || coinGecko?.mint || null;
  const say = (severity, text, fields = {}) => reason(severity, text, { mint, ...fields });
  if (!wallets?.length) {
    return [say('info', 'No buy was found in the ' + (sampled || 0) + ' transactions read after the pool was created.', {
      account: evidence.pool?.address || null, signature: evidence.pool?.signature || null, slot: evidence.pool?.slot ?? null,
    })];
  }
  const reasons = [];
  const early = wallets[0];
  const earlyText = wallets.length >= EARLY_BUYER_LIMIT
    ? 'The first ' + EARLY_BUYER_LIMIT + ' buyers after the pool was created are recorded.'
    : wallets.length + (wallets.length === 1 ? ' buyer was' : ' buyers were') + ' found in the ' + sampled + ' transactions read after the pool was created.';
  reasons.push(say('info', earlyText, { account: early.wallet, signature: early.signature, slot: early.slot }));

  const slots = new Map();
  for (const event of events) {
    const group = slots.get(event.slot) || [];
    if (!group.some(row => row.wallet === event.wallet)) group.push(event);
    slots.set(event.slot, group);
  }
  const bundles = [...slots.values()].filter(group => group.length >= 2).sort((a, b) => b.length - a.length || a[0].slot - b[0].slot);
  if (!bundles.length) {
    reasons.push(say('info', 'No same-slot buy was found among the early buyers.', { account: early.wallet, signature: early.signature, slot: early.slot }));
  } else {
    for (const group of bundles.slice(0, 3)) {
      const ids = group.map(row => row.wallet);
      const position = cohortPosition(ids, wallets, balances, supply);
      const severity = position && position.stillBps >= 2000 ? 'avoid' : 'caution';
      const text = shareSentence(group.length + ' wallets bought in the same slot', position);
      const source = cite(group);
      reasons.push(say(severity, text, { account: source.wallet, signature: source.signature, slot: source.slot }));
    }
  }

  const linked = acceptedFunding(wallets, funding, creator);
  if (!linked.ok) reasons.push(failed('Buyer funding', linked.read));
  else {
    const lines = [];
    if (linked.creatorRows.length) lines.push({ kind: 'creator', rows: linked.creatorRows, text: linked.creatorRows.length + (linked.creatorRows.length === 1 ? ' early buyer was' : ' early buyers were') + ' funded by the creator within 30 minutes' });
    for (const [, rows] of linked.shared.slice(0, 3)) {
      lines.push({ kind: 'shared', rows, text: rows.length + ' early buyers were funded by one wallet within 30 minutes' });
    }
    if (!lines.length) {
      reasons.push(say('info', creator ? 'No early buyer was funded by the creator or a shared funder within 30 minutes.' : 'No early buyer shared a funder within 30 minutes.', {
        account: early.wallet, signature: early.signature, slot: early.slot,
      }));
    }
    for (const line of lines) {
      const ids = line.rows.map(row => row.wallet);
      const position = cohortPosition(ids, wallets, balances, supply);
      const severe = position && (position.stillBps >= 5000 || (line.kind === 'creator' && position.stillBps >= 1000));
      const source = cite(line.rows);
      reasons.push(say(severe ? 'avoid' : 'caution', shareSentence(line.text, position), {
        account: source.funder, signature: source.signature, slot: source.slot,
      }));
    }
  }

  const position = cohortPosition(wallets.map(row => row.wallet), wallets, balances, supply);
  if (!balances?.ok || !position) reasons.push(failed('Early-buyer balances', balances?.read || 'mint supply'));
  else reasons.push(say(position.stillBps >= 5000 ? 'avoid' : position.stillBps >= 2000 ? 'caution' : 'info', earlyShare(position), { account: early.wallet, signature: early.signature, slot: early.slot }));
  const gecko = coinGeckoLine(wallets, events, coinGecko, mint);
  if (gecko) reasons.push(gecko);
  return reasons;
}

function normalizeTx(tx, fallback = {}) {
  if (!tx) return null;
  const signature = fallback.signature || tx.signature || tx.transaction?.signatures?.[0] || null;
  const slot = Number.isInteger(tx.slot) ? tx.slot : Number.isInteger(fallback.slot) ? fallback.slot : null;
  if (!signature || slot == null || !tx.transaction || !tx.meta) return null;
  const blockTime = Number.isFinite(tx.blockTime) ? tx.blockTime : Number.isFinite(fallback.blockTime) ? fallback.blockTime : null;
  return { signature, slot, blockTime, transaction: tx.transaction, meta: tx.meta };
}

function normalizeList(result) {
  const data = Array.isArray(result) ? result : result?.data || result?.value?.data || [];
  if (!Array.isArray(data)) return [];
  return data.map(row => normalizeTx(row?.transaction ? row : row, row)).filter(Boolean);
}

/** Pure assembly from transactions the caller already read. */
export function assembleBuyers({ mint, supply, creator = null, pool, poolSlot, poolSignature, transactions, fundingRows = [], balances = { ok: false, read: 'getTokenAccountsByOwner' }, coinGecko = null }) {
  const events = [];
  let sampled = 0;
  for (const tx of transactions) {
    if (tx.slot < poolSlot) continue;
    sampled += 1;
    for (const increase of buyerIncreases(tx, mint)) {
      if (increase.owner === pool) continue;
      events.push({ wallet: increase.owner, signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime ?? null, rawAmount: increase.amount.toString() });
    }
  }
  const window = earlyWindow(events);
  return {
    ok: true,
    check: 'Early buyers',
    mint,
    supply: String(supply),
    creator: creator || null,
    pool: { address: pool, signature: poolSignature, slot: poolSlot },
    sampled,
    events: window.events,
    wallets: window.wallets,
    balances,
    funding: { ok: true, rows: fundingRows },
    coinGecko,
  };
}

async function indexedTransactions(pool, readIndexed) {
  if (!readIndexed) return [];
  try {
    const result = await readIndexed('getTransactionsForAddress', [pool, {
      transactionDetails: 'full', encoding: 'jsonParsed', sortOrder: 'asc', limit: EARLY_TX_LIMIT,
      commitment: 'finalized', maxSupportedTransactionVersion: 1,
    }]);
    return normalizeList(result);
  } catch { return []; }
}

async function pagedTransactions(pool, read) {
  const sigs = await read('getSignaturesForAddress', [pool, { limit: 1000, commitment: 'finalized' }]);
  if (!Array.isArray(sigs) || !sigs.length || sigs.length >= 1000) return { ok: false };
  const oldest = [...sigs].reverse().slice(0, EARLY_TX_LIMIT);
  const transactions = [];
  for (const row of oldest) {
    const tx = await read('getTransaction', [row.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
    const normalized = normalizeTx(tx, row);
    if (normalized) transactions.push(normalized);
  }
  return { ok: true, transactions };
}

async function hintedTransactions(signatures, seen, read) {
  const extra = [];
  for (const signature of (signatures || []).slice(0, 8)) {
    if (!signature || seen.has(signature)) continue;
    try {
      const tx = await read('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
      const normalized = normalizeTx(tx, { signature });
      if (normalized) extra.push(normalized);
    } catch { /* A missed hint does not erase the pool read. */ }
  }
  return extra;
}

async function readBalances(wallets, mint, read) {
  try {
    const pairs = await Promise.all(wallets.map(async buyer => {
      const result = await readTokenAccounts(read, 'getTokenAccountsByOwner', [buyer.wallet, { mint }, { encoding: 'jsonParsed', commitment: 'finalized' }]);
      let sum = 0n;
      for (const row of result?.value || []) {
        const amount = row?.account?.data?.parsed?.info?.tokenAmount?.amount;
        if (/^\d+$/.test(String(amount || ''))) sum += BigInt(amount);
      }
      return [buyer.wallet, sum.toString()];
    }));
    return { ok: true, byWallet: Object.fromEntries(pairs) };
  } catch { return { ok: false, read: 'getTokenAccountsByOwner' }; }
}

async function readFunding(wallets, read) {
  if (!wallets.length) return { ok: true, rows: [] };
  if (wallets.every(row => row.blockTime == null)) return { ok: false, read: 'block time' };
  try {
    const picked = [];
    await Promise.all(wallets.map(async buyer => {
      if (buyer.blockTime == null) return;
      const sigs = await read('getSignaturesForAddress', [buyer.wallet, { limit: 25, commitment: 'finalized' }]);
      if (!Array.isArray(sigs)) return;
      for (const row of sigs) {
        if (!row?.signature || row.signature === buyer.signature || !Number.isFinite(row.blockTime)) continue;
        if (row.blockTime > buyer.blockTime || buyer.blockTime - row.blockTime > FUNDING_WINDOW_SECONDS) continue;
        picked.push({ buyer, row });
      }
    }));
    const rows = [];
    await Promise.all(picked.slice(0, 8).map(async ({ buyer, row }) => {
      const tx = await read('getTransaction', [row.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
      const normalized = normalizeTx(tx, row);
      if (!normalized) return;
      for (const transfer of solTransfersTo(normalized, buyer.wallet)) rows.push({ wallet: buyer.wallet, ...transfer });
    }));
    return { ok: true, rows };
  } catch { return { ok: false, read: 'getSignaturesForAddress' }; }
}

/** RPC is the source of the buyer, bundle, funding, and balance figures.
 * @param {{ mint: string, supply: string, creator?: string | null, pool: string, read: (method: string, params: unknown[]) => Promise<any>, readIndexed?: ((method: string, params: unknown[]) => Promise<any>) | null, hints?: { tradeSignatures?: string[], holderAddresses?: string[], holderPercents?: Record<string, string> } | null }} input
 */
export async function loadBuyerEvidence({ mint, supply, creator = null, pool, read, readIndexed = null, hints = null }) {
  if (typeof pool !== 'string' || !pool) return { ok: false, check: 'Pool creation', read: 'pool lookup' };
  let transactions = await indexedTransactions(pool, readIndexed);
  if (!transactions.length) {
    try {
      const page = await pagedTransactions(pool, read);
      if (!page.ok) return { ok: false, check: 'Pool creation', read: 'getSignaturesForAddress' };
      transactions = page.transactions;
    } catch { return { ok: false, check: 'Pool creation', read: 'getSignaturesForAddress' }; }
  }
  if (!transactions.length) return { ok: false, check: 'Pool creation', read: 'getSignaturesForAddress' };
  const ordered = [...transactions].sort((a, b) => a.slot - b.slot || a.signature.localeCompare(b.signature));
  const created = ordered[0];
  const hinted = await hintedTransactions(hints?.tradeSignatures, new Set(ordered.map(tx => tx.signature)), read);
  const draft = assembleBuyers({
    mint, supply, creator, pool, poolSlot: created.slot, poolSignature: created.signature,
    transactions: [...ordered, ...hinted], coinGecko: hints,
  });
  const [balances, funding] = await Promise.all([
    readBalances(draft.wallets, mint, read),
    readFunding(draft.wallets, read),
  ]);
  return { ...draft, balances, funding };
}
