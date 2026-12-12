import { PublicKey } from '@solana/web3.js';
import { readRpc } from './rpc-transport.mjs';
import { sha256 } from './store.mjs';
import { solanaBytes } from './evidence-packet.mjs';
import { readTokenAccounts } from './token-account-read.mjs';

const SYSTEM = '11111111111111111111111111111111';
const INCINERATOR = '1nc1nerator11111111111111111111111111111111';
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
/** Program ids observed on an owner account. Unknown programs stay unlabeled. */
export const PROGRAM_LABELS = Object.freeze({
  [PUMP]: 'pump.fun',
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: 'pumpswap',
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'raydium-amm',
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: 'raydium-cpmm',
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'raydium-clmm',
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'meteora-dlmm',
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: 'meteora-pools',
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: 'meteora-damm',
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'token-program',
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'token-2022-program',
});
export const HOLDER_EXCLUSIONS = Object.freeze([
  { address: INCINERATOR, label: 'burn' },
  ...Object.entries(PROGRAM_LABELS).map(([address, label]) => ({ address, label })),
]);

const RAW = /^\d{1,30}$/;
const PAGE = 1000;

const unknownDenom = (id, label, reason) => ({
  id, label, status: 'unknown', value: null, unit: null, method: null, contextSlot: null, signature: null, slot: null, reason,
});

const blankCoverage = () => ({
  slot: null, slotStart: null, slotEnd: null, accountsExamined: null, resolvedOwners: null,
  observedHolderSupply: null, excludedUnits: null, unresolvedUnits: null,
});

function contextSlot(read) {
  const slot = read?.context?.slot;
  return Number.isSafeInteger(slot) && slot >= 0 ? slot : null;
}

function add(left, right) {
  return (BigInt(left) + BigInt(right)).toString();
}

function mintInfo(account) {
  const info = account?.value?.data?.parsed?.info;
  const supply = typeof info?.supply === 'string' && RAW.test(info.supply) ? info.supply : null;
  const decimals = Number.isInteger(info?.decimals) && info.decimals >= 0 && info.decimals <= 18 ? info.decimals : null;
  const slot = contextSlot(account);
  if (!supply || decimals == null || slot == null || account?.value?.data?.parsed?.type !== 'mint') return null;
  return { supply, decimals, slot };
}

function tokenSupply(read) {
  const amount = read?.value?.amount;
  const decimals = read?.value?.decimals;
  const slot = contextSlot(read);
  if (typeof amount !== 'string' || !RAW.test(amount) || !Number.isInteger(decimals) || slot == null) return null;
  return { supply: amount, decimals, slot };
}

export function pumpBondingCurve(mint) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('bonding-curve'), new PublicKey(mint).toBytes()],
    new PublicKey(PUMP),
  )[0].toBase58();
}

/** Label from the owner address or the program that owns that account. Anything else is unlabeled. */
export function classifyOwner(owner, programId, mint) {
  if (owner === INCINERATOR) return { label: 'burn', programOwned: true, programId: programId || null };
  if (mint && owner === pumpBondingCurve(mint) && (programId == null || programId === PUMP)) {
    return { label: 'pump-bonding-curve', programOwned: true, programId: programId || PUMP };
  }
  if (programId === SYSTEM) return { label: 'system-account', programOwned: false, programId };
  const label = (programId && PROGRAM_LABELS[programId]) || PROGRAM_LABELS[owner] || null;
  if (!label) return { label: 'unlabeled', programOwned: false, programId: programId || null };
  return { label, programOwned: true, programId: programId || owner };
}

/** Earliest signature only when the last page is shorter than the page size. */
export function earliestSignature(pages, pageSize = PAGE) {
  if (!Array.isArray(pages) || !pages.length || !pages.every(page => Array.isArray(page) && page.length <= pageSize)) return null;
  const last = pages.at(-1);
  if (last.length === 0 || last.length >= pageSize) return null;
  const row = last.at(-1);
  if (!row || !solanaBytes(row.signature, 64) || !Number.isSafeInteger(row.slot) || row.slot < 0) return null;
  return { signature: row.signature, slot: row.slot };
}

function programByOwner(ownerPrograms) {
  const map = new Map();
  const addresses = Array.isArray(ownerPrograms?.addresses) ? ownerPrograms.addresses : [];
  const values = Array.isArray(ownerPrograms?.value) ? ownerPrograms.value : [];
  addresses.forEach((address, index) => {
    const programId = values[index]?.owner;
    if (solanaBytes(address, 32) && solanaBytes(programId, 32)) map.set(address, programId);
  });
  return map;
}

function holderRows(mint, largest, owners, mintDecimals, ownerPrograms) {
  const rows = Array.isArray(largest?.value) ? largest.value : null;
  const accounts = Array.isArray(owners?.value) ? owners.value : null;
  const largestSlot = contextSlot(largest);
  const ownerSlot = contextSlot(owners);
  if (!rows || !accounts || rows.length !== accounts.length || largestSlot == null || ownerSlot == null) return null;
  const programs = programByOwner(ownerPrograms);
  const included = new Map();
  let unresolved = '0';
  let unresolvedRows = 0;
  for (const [index, row] of rows.entries()) {
    const amount = typeof row?.amount === 'string' && RAW.test(row.amount) ? row.amount : null;
    const address = solanaBytes(row?.address, 32) ? row.address : null;
    const account = accounts[index];
    const info = account?.data?.parsed?.info;
    const owner = solanaBytes(info?.owner, 32) ? info.owner : null;
    const accountMint = info?.mint;
    const accountAmount = info?.tokenAmount?.amount;
    const parsed = account?.data?.parsed?.type === 'account' && owner && (!accountMint || accountMint === mint) && accountAmount === amount;
    const decimalsMatch = mintDecimals == null || row?.decimals == null || row.decimals === mintDecimals;
    if (!amount || !address || !parsed || !decimalsMatch) {
      unresolvedRows += 1;
      if (amount) unresolved = add(unresolved, amount);
      continue;
    }
    const kind = classifyOwner(owner, programs.get(owner) || null, mint);
    const group = included.get(owner) || { owner, amount: '0', accounts: [], ...kind };
    group.amount = add(group.amount, amount);
    group.accounts.push(address);
    included.set(owner, group);
  }
  const ownersBySize = [...included.values()].sort((a, b) => (BigInt(a.amount) > BigInt(b.amount) ? -1 : BigInt(a.amount) < BigInt(b.amount) ? 1 : a.owner.localeCompare(b.owner)));
  const sumOf = list => list.reduce((sum, row) => add(sum, row.amount), '0');
  const excluding = ownersBySize.filter(row => !row.programOwned);
  return {
    largestSlot, ownerSlot, examined: rows.length, resolvedOwners: ownersBySize.length,
    observed: sumOf(ownersBySize), excluding: sumOf(excluding),
    programOwnedUnits: sumOf(ownersBySize.filter(row => row.programOwned)),
    unresolved: unresolvedRows ? unresolved : '0', owners: ownersBySize,
    top: sumOf(ownersBySize.slice(0, 10)), excludingTop: sumOf(excluding.slice(0, 10)),
  };
}

function emptyWindow(id, label, mint, note) {
  return {
    id, label, mint, grouping: 'token-account-owner', note, anchor: null,
    denominators: [
      unknownDenom('mint-supply', 'On-chain mint supply', 'This window has no cited mint-supply read.'),
      unknownDenom('circulating', 'Circulating supply', 'No circulating-supply rule is defined. Excluding burn and program accounts from the holder sample does not establish circulating supply.'),
      unknownDenom('observed-holder-supply', 'All resolved owners in this sample / observed holder supply', 'This window has no holder sample.'),
      unknownDenom('excluding-program-owned', 'Resolved owners excluding labeled program-owned accounts / observed holder supply after exclusions', 'This window has no holder sample.'),
    ],
    coverage: blankCoverage(),
  };
}

function provenEarliest(snapshot) {
  const early = snapshot?.earliest;
  if (early?.complete === true && solanaBytes(early.signature, 64) && Number.isSafeInteger(early.slot) && early.slot >= 0) {
    if (early.method === 'getSignaturesForAddress' && Array.isArray(early.lastPage)) {
      const fromPage = earliestSignature([early.lastPage], early.pageSize || PAGE);
      if (!fromPage || fromPage.signature !== early.signature || fromPage.slot !== early.slot) return null;
    }
    const row = early.raw?.value?.data?.[0];
    if (early.method === 'getTransactionsForAddress' && row && (row.signature !== early.signature || row.slot !== early.slot)) return null;
    return early;
  }
  if (snapshot?.signatures?.complete === true) {
    const found = earliestSignature(snapshot.signatures.pages, snapshot.signatures.pageSize || PAGE);
    return found ? { method: 'getSignaturesForAddress', signature: found.signature, slot: found.slot, contextSlot: null } : null;
  }
  return null;
}

export async function compactSignaturePages(pages, pageSize = PAGE) {
  const found = earliestSignature(pages, pageSize);
  const omitted = found ? pages.slice(0, -1) : pages;
  return {
    method: 'getSignaturesForAddress', complete: Boolean(found), signature: found?.signature ?? null, slot: found?.slot ?? null,
    contextSlot: null, pageSize, pagesRead: pages.length, lastPage: found ? pages.at(-1) : null,
    omittedPagesSha256: omitted.length ? await sha256(omitted) : null,
  };
}

/**
 * Build the four supply windows from recorded RPC results.
 * Opening window and later accumulation stay unknown: these reads do not define them.
 * Circulating supply stays unknown: no subtraction rule is defined.
 * @param {string} mint
 * @param {any} snapshot
 */
export function supplyFromReads(mint, snapshot) {
  const creation = emptyWindow('creation-slot', 'Creation slot', mint, 'The earliest returned mint signature is not a decoded creation instruction and is not the supply at that slot.');
  const opening = emptyWindow('opening-window', 'Opening window', mint, 'No opening-window token units were recorded.');
  const later = emptyWindow('later-accumulation', 'Later accumulation', mint, 'No later mint-supply movement was recorded.');
  const current = emptyWindow('current-holdings', 'Current holdings', mint, 'Current mint supply is the mint account at the recorded context slot. The holder sample is the largest token accounts, not every holder.');
  const earliest = provenEarliest(snapshot);
  if (earliest) {
    creation.anchor = {
      status: 'cited', method: earliest.method, value: String(earliest.slot), unit: 'slot',
      contextSlot: earliest.contextSlot ?? null, signature: earliest.signature, slot: earliest.slot,
      reason: 'Earliest signature returned for this mint address. This is not a decoded creation instruction and not the supply at that slot.',
    };
    creation.coverage.slot = earliest.slot;
    creation.coverage.slotStart = earliest.slot;
    creation.coverage.slotEnd = earliest.slot;
  } else {
    creation.anchor = {
      status: 'unknown', value: null, unit: null, method: null, contextSlot: null, signature: null, slot: null,
      reason: 'Signature history did not reach a short final page, so the earliest slot is unknown.',
    };
  }
  const account = mintInfo(snapshot?.mintAccount);
  const supply = tokenSupply(snapshot?.tokenSupply);
  if (account && (!supply || (supply.supply === account.supply && supply.decimals === account.decimals))) {
    current.denominators[0] = {
      id: 'mint-supply', label: 'On-chain mint supply', status: 'cited', value: account.supply, unit: 'raw-units',
      method: 'getAccountInfo', contextSlot: account.slot, signature: null, slot: null, decimals: account.decimals,
      confirmingMethod: supply ? 'getTokenSupply' : null, confirmingContextSlot: supply ? supply.slot : null,
      reason: 'Raw supply and decimals on the mint account. A matching getTokenSupply result is required when that read is present.',
    };
    current.coverage.slot = account.slot;
  } else if (supply && !account) {
    current.denominators[0] = {
      id: 'mint-supply', label: 'On-chain mint supply', status: 'cited', value: supply.supply, unit: 'raw-units',
      method: 'getTokenSupply', contextSlot: supply.slot, signature: null, slot: null, decimals: supply.decimals,
      confirmingMethod: null, confirmingContextSlot: null,
      reason: 'Raw supply from getTokenSupply. The mint account read was not usable.',
    };
    current.coverage.slot = supply.slot;
  }
  const holders = holderRows(mint, snapshot?.largest, snapshot?.owners, account?.decimals ?? supply?.decimals ?? null, snapshot?.ownerPrograms);
  if (holders) {
    const shared = { unit: 'raw-units', method: 'getTokenLargestAccounts', contextSlot: holders.largestSlot, ownerMethod: 'getMultipleAccounts', ownerContextSlot: holders.ownerSlot, signature: null, slot: null, owners: holders.owners };
    current.denominators[2] = {
      ...shared, id: 'observed-holder-supply', label: 'All resolved owners in this sample / observed holder supply',
      status: 'derived', value: holders.observed, topSampleRaw: holders.top,
      reason: 'Sum of every resolved owner in the largest-account sample, including labeled program-owned accounts. This is not mint supply.',
    };
    current.denominators[3] = {
      ...shared, id: 'excluding-program-owned', label: 'Resolved owners excluding labeled program-owned accounts / observed holder supply after exclusions',
      status: 'derived', value: holders.excluding, topSampleRaw: holders.excludingTop,
      reason: 'Same sample after removing owners labeled from a program id or the burn address. Unlabeled owners stay in.',
    };
    current.coverage.accountsExamined = holders.examined;
    current.coverage.resolvedOwners = holders.resolvedOwners;
    current.coverage.observedHolderSupply = holders.observed;
    current.coverage.programOwnedUnits = holders.programOwnedUnits;
    current.coverage.excludedUnits = holders.programOwnedUnits;
    current.coverage.unresolvedUnits = holders.unresolved;
    if (current.coverage.slot == null) current.coverage.slot = holders.largestSlot;
  }
  return { windows: [creation, opening, later, current] };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** One configured endpoint. This reader does not fail over to another provider. */
async function call(method, params, rpcUrl, sleep) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    try { return await readRpc(method, params, { endpoints: [rpcUrl], maxAttempts: 1, sleep, timeoutMs: 15000 }); }
    catch (error) {
      last = error;
      await sleep(error?.code === 'HTTP_429' ? 1500 * (attempt + 1) : 500);
    }
  }
  throw last;
}

function unsupported(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '');
  return code === 'RPC_-32601' || /method.*not found|unknown method|not supported/i.test(message);
}

function signatureRow(row) {
  return row && solanaBytes(row.signature, 64) && Number.isInteger(row.slot) && row.slot >= 0 ? { signature: row.signature, slot: row.slot } : null;
}

async function readEarliest(mint, read, sleep, pageSize, maxPages, onPage, gapMs) {
  try {
    const result = await read('getTransactionsForAddress', [mint, { transactionDetails: 'signatures', sortOrder: 'asc', limit: 1, commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
    const row = signatureRow(result?.value?.data?.[0] || result?.data?.[0]);
    if (row) return { method: 'getTransactionsForAddress', complete: true, ...row, contextSlot: contextSlot(result), raw: { context: result?.context || null, value: { data: [row] } }, pageSize: 1, pagesRead: 1, lastPage: null, omittedPagesSha256: null };
  } catch (error) { if (!unsupported(error)) throw error; }
  try {
    const newest = await read('getSignaturesForAddress', [mint, { limit: 1, commitment: 'finalized' }]);
    const oldest = await read('getSignaturesForAddress', [mint, { limit: 1, sortOrder: 'asc', commitment: 'finalized' }]);
    const first = signatureRow(newest?.[0]);
    const early = signatureRow(oldest?.[0]);
    if (early && first && first.signature !== early.signature) {
      return { method: 'getSignaturesForAddress', complete: true, ...early, contextSlot: null, raw: { sortOrder: 'asc', limit: 1, value: [early] }, pageSize: 1, pagesRead: 1, lastPage: [early], omittedPagesSha256: null };
    }
  } catch (error) { if (!unsupported(error)) throw error; }
  const pages = [];
  let before = null;
  for (let page = 0; page < maxPages; page++) {
    await sleep(gapMs);
    const query = { limit: pageSize, commitment: 'finalized' };
    if (before) query.before = before;
    const rows = await read('getSignaturesForAddress', [mint, query]);
    if (!Array.isArray(rows)) return { method: 'getSignaturesForAddress', complete: false, signature: null, slot: null, contextSlot: null, pageSize, pagesRead: pages.length, lastPage: null, omittedPagesSha256: pages.length ? await sha256(pages) : null };
    pages.push(rows.map(row => signatureRow(row) || { signature: null, slot: null }));
    onPage(pages.length, rows.length);
    if (rows.length < pageSize) return compactSignaturePages(pages, pageSize);
    before = rows.at(-1)?.signature;
    if (!solanaBytes(before, 64)) break;
  }
  return { method: 'getSignaturesForAddress', complete: false, signature: null, slot: null, contextSlot: null, pageSize, pagesRead: pages.length, lastPage: null, omittedPagesSha256: pages.length ? await sha256(pages) : null };
}

/**
 * One finalized snapshot from a single RPC URL.
 * The returned object is safe to write to disk: it has results only, never the endpoint.
 * Signature pages stop at a short page or at maxPages. A capped scan does not invent a creation slot.
 * @param {string} mint
 * @param {{ rpcUrl: string, request?: (method: string, params: unknown[]) => Promise<any>, sleep?: (ms: number) => Promise<void>, pageSize?: number, maxPages?: number, gapMs?: number, onPage?: (page: number, len: number) => void }} options
 */
export async function fetchSupplySnapshot(mint, { rpcUrl, request, sleep = pause, pageSize = PAGE, maxPages = 400, gapMs = 800, onPage = () => {} } = {}) {
  if (typeof rpcUrl !== 'string' || !rpcUrl.startsWith('https://')) throw new Error('An https RPC URL is required.');
  if (!solanaBytes(mint, 32)) throw new Error('Mint address is invalid.');
  const read = request || ((method, params) => call(method, params, rpcUrl, sleep));
  const config = { encoding: 'jsonParsed', commitment: 'finalized' };
  const mintAccount = await read('getAccountInfo', [mint, config]);
  await sleep(gapMs);
  let tokenSupplyRead = null;
  try { tokenSupplyRead = await read('getTokenSupply', [mint, { commitment: 'finalized' }]); }
  catch { tokenSupplyRead = null; }
  await sleep(gapMs);
  const largest = await readTokenAccounts(read, 'getTokenLargestAccounts', [mint, { commitment: 'finalized' }]);
  const addresses = Array.isArray(largest?.value) ? largest.value.map(row => solanaBytes(row?.address, 32) ? row.address : null) : [];
  const requested = addresses.filter(Boolean);
  await sleep(gapMs);
  const fetched = requested.length ? await read('getMultipleAccounts', [requested, config]) : { context: largest?.context, value: [] };
  const byAddress = new Map(requested.map((address, index) => [address, fetched?.value?.[index] ?? null]));
  const owners = { context: fetched?.context, value: addresses.map(address => address ? byAddress.get(address) ?? null : null) };
  const ownerIds = [...new Set(owners.value.map(account => account?.data?.parsed?.info?.owner).filter(owner => solanaBytes(owner, 32)))];
  await sleep(gapMs);
  const programRead = ownerIds.length ? await read('getMultipleAccounts', [ownerIds, config]) : { context: owners.context, value: [] };
  const ownerPrograms = { context: programRead?.context, addresses: ownerIds, value: ownerIds.map((address, index) => programRead?.value?.[index] ?? null) };
  const earliest = await readEarliest(mint, read, sleep, pageSize, maxPages, onPage, gapMs);
  return { mint, mintAccount, tokenSupply: tokenSupplyRead, largest, owners, ownerPrograms, earliest };
}
