import { PublicKey, Transaction } from '@solana/web3.js';
import { createRevokeInstruction } from '@solana/spl-token';
import { isMintAddress } from './mint-quick-check.mjs';
import { knownIssuer } from './known-issuers.mjs';
import { TOKEN_PROGRAMS } from './wallet.mjs';
import { healthVerdict } from './token-health.mjs';
import { allowlistedQuote, flagPools, formatTokenPrice, toneCounts } from './readout.mjs';
import { flaggedHoldings } from './wallet-sections.mjs';
import { lpIsChecked } from './lp-checked.mjs';
import { foundraMarkLogo } from './share-card.mjs';
import { renderShareCard } from './case-card.mjs';
import { withProof } from './reason-proof.mjs';

export const WALLET_HEALTH_PAGE = 5;
export const WALLET_HEALTH_TTL_MS = 90_000;
export const WALLET_CARD_TTL_MS = 7 * 86_400_000;
/** Post-quantum cat. Rug Pull Radar lists this PumpSwap liquidity pull: https://rugpullradar.online/rug/solana/G7fcWrHj97mNSFUmpbqi9jqh4XZQYNyE1Kcj8AZH7777 */
export const QUANTUM_RUG_MINT = 'G7fcWrHj97mNSFUmpbqi9jqh4XZQYNyE1Kcj8AZH7777';
export const QUANTUM_RUG_SOURCE = 'https://rugpullradar.online/rug/solana/' + QUANTUM_RUG_MINT;

const EXTENSION_NAMES = {
  transferFeeConfig: 'transferFee',
  permanentDelegate: 'permanentDelegate',
  transferHook: 'transferHook',
  mintCloseAuthority: 'mintCloseAuthority',
  confidentialTransferMint: 'confidentialTransfer',
  pausableConfig: 'pausable',
  nonTransferable: 'nonTransferable',
};

const DEFAULT_PUBKEY = '11111111111111111111111111111111';

export function solscan(kind, id) {
  if (id === DEFAULT_PUBKEY) return '';
  if (!isMintAddress(id) && kind !== 'tx') return '';
  if (kind === 'tx' && typeof id === 'string' && id.length >= 64) return 'https://solscan.io/tx/' + id;
  if (kind === 'token') return 'https://solscan.io/token/' + id;
  if (kind === 'account' && isMintAddress(id)) return 'https://solscan.io/account/' + id;
  return '';
}

function norm(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function uiAmount(amount, decimals) {
  try {
    if (!/^\d+$/.test(String(amount || ''))) return null;
    const scale = Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 ? decimals : 0;
    const raw = BigInt(amount);
    if (scale === 0) return Number(raw);
    const base = 10n ** BigInt(scale);
    const whole = raw / base;
    const fraction = (raw % base).toString().padStart(scale, '0').replace(/0+$/, '');
    const text = fraction ? whole.toString() + '.' + fraction : whole.toString();
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  } catch { return null; }
}

export function closeAuthorityOf(info) {
  if (isMintAddress(info?.closeAuthority)) return info.closeAuthority;
  for (const ext of info?.extensions || []) {
    const authority = ext?.state?.closeAuthority;
    if ((ext?.extension === 'mintCloseAuthority' || ext?.extension === 'closeAuthority') && isMintAddress(authority)) return authority;
  }
  return '';
}

/**
 * Lamports the owner could reclaim by closing empty token accounts.
 * Only a token amount of exactly "0" counts. A dust or worthless balance
 * stays put until it is zero. Left out because they cannot be closed: a
 * frozen account, a close authority that is not the owner, a Token-2022
 * withheld transfer fee, and a confidential pending or available balance.
 * A confidential balance that cannot be read as zero is left out too.
 * The sum uses each account's lamports from the getTokenAccountsByOwner
 * response. A missing lamport value is unavailable, never a guessed rent.
 */
export function reclaimableRent(rows, owner) {
  if (!Array.isArray(rows) || !isMintAddress(owner)) return { status: 'unavailable' };
  let lamports = 0n;
  const entries = [];
  const seen = new Set();
  for (const row of rows) {
    const candidate = rentCandidate(row, owner);
    if (candidate.kind === 'skip' || seen.has(candidate.address)) continue;
    if (candidate.kind === 'missing') return { status: 'unavailable' };
    seen.add(candidate.address);
    lamports += candidate.lamports;
    entries.push({ address: candidate.address, lamports: candidate.lamports.toString() });
  }
  if (!entries.length) return { status: 'none' };
  entries.sort((a, b) => a.address.localeCompare(b.address));
  return { status: 'ok', lamports: lamports.toString(), accounts: entries.length, empty: true, entries };
}

/** Mints the existing verdict already classes as dead or worthless. */
export function classifiedDeadMints(rows) {
  const dead = new Set();
  for (const row of rows || []) {
    if (!isMintAddress(row?.mint) || row.expectedIssuer || knownIssuer(row.mint)) continue;
    const dust = (row.reasons || []).some(reason => reason?.severity === 'avoid' && String(reason.text || '').includes('near zero'));
    if (dust || row.airdrop) dead.add(row.mint);
  }
  return dead;
}

function rentLamports(value) {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

function extensionLabel(ext) {
  return String(ext?.extension || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function plainUnits(value) {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

/** A withheld transfer fee above zero cannot be closed away. An unreadable fee is left out. */
function withheldFeeBlocksClose(extensions) {
  for (const ext of extensions) {
    if (extensionLabel(ext) !== 'transferfeeamount') continue;
    const withheld = plainUnits(ext?.state?.withheldAmount);
    if (withheld == null || withheld > 0n) return true;
  }
  return false;
}

/**
 * Confidential pending and available balances are ciphertext unless the
 * parsed state gives a plain integer. Anything other than a proven zero
 * blocks the close.
 */
function confidentialBlocksClose(extensions) {
  for (const ext of extensions) {
    const label = extensionLabel(ext);
    if (!label.includes('confidential') || label.includes('mint')) continue;
    if (!label.includes('account') && !label.includes('balance')) continue;
    const state = ext?.state;
    if (!state || typeof state !== 'object') return true;
    const keys = Object.keys(state).filter(key => /pending|available/i.test(key) && /balance|amount/i.test(key));
    if (!keys.length) return true;
    for (const key of keys) {
      const amount = plainUnits(state[key]);
      if (amount == null || amount > 0n) return true;
    }
  }
  return false;
}

function rentCandidate(row, owner) {
  const info = row?.account?.data?.parsed?.info || row?.info;
  const address = row?.pubkey || row?.address;
  if (!info || !isMintAddress(address) || !isMintAddress(info.mint)) return { kind: 'skip' };
  const amount = String(info?.tokenAmount?.amount ?? '');
  if (amount !== '0') return { kind: 'skip' };
  const tokenOwner = isMintAddress(info.owner) ? info.owner : '';
  if (tokenOwner !== owner) return { kind: 'skip' };
  if (info.state === 'frozen') return { kind: 'skip' };
  const closeAuthority = closeAuthorityOf(info);
  if (closeAuthority && closeAuthority !== owner) return { kind: 'skip' };
  if (info.extensions === 'extensions-unknown' || (info.extensions != null && !Array.isArray(info.extensions))) return { kind: 'skip' };
  const extensions = info.extensions || [];
  if (withheldFeeBlocksClose(extensions) || confidentialBlocksClose(extensions)) return { kind: 'skip' };
  const lamports = rentLamports(row?.account?.lamports ?? row?.lamports);
  if (lamports == null) return { kind: 'missing', address };
  if (lamports === 0n) return { kind: 'skip' };
  return { kind: 'keep', address, lamports };
}

export function parseTokenAccount(row, programId) {
  const info = row?.account?.data?.parsed?.info || row?.info;
  const address = row?.pubkey || row?.address;
  const amount = String(info?.tokenAmount?.amount || '');
  if (!isMintAddress(address) || !isMintAddress(info?.mint) || !isMintAddress(programId) || !/^\d+$/.test(amount) || amount === '0') return null;
  const delegated = String(info?.delegatedAmount?.amount || '0');
  return {
    address,
    mint: info.mint,
    owner: isMintAddress(info.owner) ? info.owner : '',
    programId,
    amount,
    decimals: Number.isInteger(info.tokenAmount?.decimals) ? info.tokenAmount.decimals : 0,
    delegate: isMintAddress(info.delegate) ? info.delegate : '',
    delegatedAmount: /^\d+$/.test(delegated) ? delegated : '0',
    closeAuthority: closeAuthorityOf(info),
    extensions: Array.isArray(info.extensions) ? info.extensions : [],
  };
}

export function delegateApprovals(accounts) {
  return (accounts || []).filter(account => account?.delegate && /^[1-9]\d*$/.test(String(account.delegatedAmount || '')));
}

export const AUTHORITY_SIG_PER_ACCOUNT = 3;
export const AUTHORITY_SIG_CAP = 12;
export const AUTHORITY_TX_CAP = 8;
const OWNER_AUTHORITY = new Set(['accountOwner', 'AccountOwner']);
const CLOSE_AUTHORITY = new Set(['closeAccount', 'CloseAccount']);

export function setAuthorityChanges(tx, signature, account) {
  if (!isMintAddress(account?.address) || typeof signature !== 'string' || signature.length < 64) return [];
  const outer = tx?.transaction?.message?.instructions || [];
  const inner = (tx?.meta?.innerInstructions || []).flatMap(group => group?.instructions || []);
  const rows = [];
  for (const ix of [...outer, ...inner]) {
    if (ix?.programId !== account.programId || ix?.parsed?.type !== 'setAuthority') continue;
    const info = ix.parsed.info || {};
    if (info.account !== account.address) continue;
    const owner = OWNER_AUTHORITY.has(info.authorityType);
    const close = CLOSE_AUTHORITY.has(info.authorityType);
    if (!owner && !close) continue;
    const next = isMintAddress(info.newAuthority) ? info.newAuthority : '';
    rows.push({
      kind: owner ? 'owner' : 'close-change',
      account: account.address,
      signature,
      newAuthority: next,
      inbound: owner && isMintAddress(account.owner) && next === account.owner,
      programId: account.programId,
      href: solscan('tx', signature),
      text: owner ? 'The token account owner was changed.' : 'The close authority was changed.',
    });
  }
  return rows;
}

/** Recent owner and close-authority changes. The signature and transaction caps are hard stops. */
export async function readSetAuthorityChanges(rpc, accounts) {
  const list = (accounts || []).filter(account => isMintAddress(account?.address));
  const accountCap = Math.ceil(AUTHORITY_SIG_CAP / AUTHORITY_SIG_PER_ACCOUNT);
  const sample = list.slice(0, accountCap);
  let sigBudget = AUTHORITY_SIG_CAP;
  let txBudget = AUTHORITY_TX_CAP;
  const changes = [];
  let checked = 0;
  let failed = false;
  for (const account of sample) {
    if (sigBudget <= 0 || txBudget <= 0) break;
    const limit = Math.min(AUTHORITY_SIG_PER_ACCOUNT, sigBudget);
    sigBudget -= limit;
    let sigs;
    try {
      sigs = await rpc('getSignaturesForAddress', [account.address, { limit, commitment: 'finalized' }]);
    } catch {
      failed = true;
      break;
    }
    if (!Array.isArray(sigs)) {
      failed = true;
      break;
    }
    checked += 1;
    for (const row of sigs) {
      if (txBudget <= 0) break;
      if (!row || row.err || typeof row.signature !== 'string') continue;
      txBudget -= 1;
      try {
        const tx = await rpc('getTransaction', [row.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' }]);
        if (!tx) { failed = true; break; }
        changes.push(...setAuthorityChanges(tx, row.signature, account));
      } catch {
        failed = true;
        break;
      }
    }
    if (failed) break;
  }
  const covered = !failed && checked === list.length;
  return {
    status: failed ? 'unavailable' : covered ? 'ok' : 'partial',
    changes,
    accountsChecked: checked,
  };
}

export function authorityFindings(wallet, accounts) {
  const rows = [];
  for (const account of accounts || []) {
    if (!isMintAddress(account?.address)) continue;
    const token2022 = account.programId === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
    const legacy = account.programId === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
    if ((token2022 || legacy) && account.closeAuthority && account.closeAuthority !== wallet) {
      if (account.closeAuthority === DEFAULT_PUBKEY) {
        rows.push({
          kind: 'close',
          account: account.address,
          closeAuthority: '',
          text: 'Close authority is set to the System Program, so the account cannot be closed.',
          href: solscan('token', account.mint),
        });
        continue;
      }
      rows.push({
        kind: 'close',
        account: account.address,
        closeAuthority: account.closeAuthority,
        text: token2022 ? 'A Token-2022 close authority is set.' : 'A close authority is set on this token account.',
        href: solscan('account', account.closeAuthority) || solscan('token', account.mint),
      });
    }
  }
  return rows;
}

export function metadataFromMint(info) {
  const ext = (info?.extensions || []).find(row => row?.extension === 'tokenMetadata');
  const name = typeof ext?.state?.name === 'string' ? ext.state.name.trim() : '';
  const symbol = typeof ext?.state?.symbol === 'string' ? ext.state.symbol.trim() : '';
  if (!name && !symbol) return null;
  return { name, symbol, href: '' };
}

export function mintAccountEvidence(info, slot) {
  if (!info) return { ok: false, read: 'getMultipleAccounts' };
  const extensions = [];
  const extensionAccounts = {};
  for (const ext of info.extensions || []) {
    const name = EXTENSION_NAMES[ext?.extension];
    if (name) {
      extensions.push(name);
      const authority = ext?.state?.delegate || ext?.state?.programId || ext?.state?.closeAuthority || ext?.state?.authority;
      if (authority === DEFAULT_PUBKEY || isMintAddress(authority)) extensionAccounts[name] = authority;
    }
    if (ext?.extension === 'defaultAccountState' && Number(ext.state?.state) === 2) extensions.push('defaultFrozen');
  }
  return {
    ok: true,
    slot: Number.isSafeInteger(slot) ? slot : null,
    supply: String(info.supply || '0'),
    mintAuthority: info.mintAuthority && info.mintAuthority !== DEFAULT_PUBKEY ? info.mintAuthority : null,
    freezeAuthority: info.freezeAuthority && info.freezeAuthority !== DEFAULT_PUBKEY ? info.freezeAuthority : null,
    extensions,
    extensionAccounts,
    metadata: metadataFromMint(info),
  };
}

/** Name or symbol matches a listed project while the mint does not. */
export function matchImpersonation({ mint, name, symbol }, listings) {
  const rows = listings || [];
  if (rows.some(row => row?.mint === mint)) return [];
  const tokenName = norm(name);
  const tokenSymbol = norm(symbol);
  const hits = [];
  for (const row of rows) {
    if (!isMintAddress(row?.mint) || row.mint === mint) continue;
    const sameSymbol = tokenSymbol.length >= 2 && norm(row.symbol) === tokenSymbol;
    const sameName = tokenName.length >= 3 && norm(row.name) === tokenName;
    if (!sameSymbol && !sameName) continue;
    hits.push({
      mint: row.mint,
      name: row.name || '',
      symbol: row.symbol || '',
      id: row.id || '',
      matched: sameSymbol ? 'symbol' : 'name',
    });
  }
  return hits;
}

/** Someone else delivered the tokens and the pool is dust or empty. */
export function unsolicitedAirdrop({ known, inbound, liquidityUsd }) {
  if (known) return false;
  if (!inbound || inbound.selfSigned !== false || typeof inbound.signature !== 'string' || inbound.signature.length < 64) return false;
  return Number.isFinite(liquidityUsd) && liquidityUsd < 1000;
}

export function holdingVerdict(mint, mintAccount, liquidity, lp) {
  const checked = lpIsChecked(lp);
  const scope = liquidity && checked ? ['mint', 'liquidity'] : liquidity ? ['mint', 'pool'] : ['mint'];
  const evidence = { mint, scope, mintAccount };
  if (liquidity) evidence.liquidity = checked ? { ...liquidity, lpStatus: lp.status, lpAccount: lp.account || liquidity.pool } : liquidity;
  return healthVerdict(evidence);
}

export function poolChecked(market) {
  return Boolean(market?.pool && Number.isFinite(market.liquidityUsd));
}

export function toneFor(level, { impersonation = false, airdrop = false, unavailable = false, pool = false } = {}) {
  if (unavailable) return '';
  if (impersonation || airdrop || level === 'Avoid') return 'red';
  if (level === 'Known issuer') return 'amber';
  if (level === 'Caution') return 'amber';
  if (level === 'Healthy' && pool) return 'green';
  if (level === 'Healthy') return 'grey';
  return '';
}

export function usdAtRisk(row) {
  if (row?.tone !== 'red' && row?.tone !== 'amber') return 0;
  return Number.isFinite(row.usd) ? row.usd : 0;
}

export function rankHoldings(rows) {
  return [...(rows || [])].sort((a, b) => {
    const risk = usdAtRisk(b) - usdAtRisk(a);
    if (risk) return risk;
    const aRisk = a.tone === 'red' || a.tone === 'amber' ? 1 : 0;
    const bRisk = b.tone === 'red' || b.tone === 'amber' ? 1 : 0;
    if (bRisk !== aRisk) return bRisk - aRisk;
    const usd = (Number.isFinite(b.usd) ? b.usd : -1) - (Number.isFinite(a.usd) ? a.usd : -1);
    if (usd) return usd;
    return String(a.mint).localeCompare(String(b.mint));
  });
}

function presentReasons(verdict, mint) {
  const failed = (verdict?.reasons || []).some(row => row.severity === 'failed');
  if (verdict?.level === 'Unverified' || (failed && verdict?.level !== 'Avoid' && verdict?.level !== 'Caution')) {
    const href = solscan('token', mint);
    return { unavailable: true, reasons: href ? [{ severity: 'failed', text: 'source unavailable', href }] : [] };
  }
  return {
    unavailable: false,
    reasons: (verdict?.reasons || []).filter(row => row.severity !== 'failed').map(withProof).filter(row => row.proof === 'evidence' || row.proof === 'third-party').map(row => ({
      severity: row.severity,
      text: row.text,
      href: row.href,
      proof: row.proof,
      thirdParty: row.thirdParty,
    })),
  };
}

function compact(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (value == null || value === '') continue;
    out[key] = value;
  }
  return out;
}

export function assembleBriefing({ wallet, accounts, mints, prices, listings, inbound, priceStatus, listingStatus, verdictMints, authorityChanges = [] }) {
  const priceMap = prices || {};
  const listingRows = Array.isArray(listings) ? listings : [];
  const allow = verdictMints ? new Set(verdictMints) : null;
  const holdings = [];
  for (const account of accounts || []) {
    if (allow && !allow.has(account.mint)) continue;
    const read = mints?.[account.mint];
    const meta = read?.metadata || null;
    const market = priceMap[account.mint] || null;
    const liquidity = market?.pool && Number.isFinite(market.liquidityUsd)
      ? { ok: true, amount: '$' + market.liquidityUsd.toLocaleString('en-US'), pool: market.pool, slot: null }
      : null;
    const verdict = read ? holdingVerdict(account.mint, read.ok === false ? read : {
      ok: true,
      slot: read.slot,
      supply: read.supply,
      mintAuthority: read.mintAuthority,
      freezeAuthority: read.freezeAuthority,
      extensions: read.extensions,
      extensionAccounts: read.extensionAccounts,
    }, liquidity, market?.lp) : null;
    const shown = verdict ? presentReasons(verdict, account.mint) : { unavailable: true, reasons: [] };
    const impersonations = meta && listingStatus !== 'unavailable'
      ? matchImpersonation({ mint: account.mint, name: meta.name, symbol: meta.symbol }, listingRows)
      : [];
    const liquidityUsd = Number.isFinite(market?.liquidityUsd) ? market.liquidityUsd : null;
    const delivery = inbound?.[account.address] || null;
    const airdrop = unsolicitedAirdrop({
      known: Boolean(knownIssuer(account.mint)),
      inbound: delivery,
      liquidityUsd: liquidityUsd == null ? NaN : liquidityUsd,
    });
    const balance = uiAmount(account.amount, account.decimals);
    const unit = Number(market?.usd);
    const usd = balance != null && Number.isFinite(unit) && unit > 0 ? balance * unit : null;
    const usdText = formatTokenPrice(usd) || '';
    const pool = poolChecked(market);
    const issuer = knownIssuer(account.mint);
    const issuerPowers = Boolean(issuer && read && read.ok !== false && [read.mintAuthority, read.freezeAuthority].some(authority => authority && authority !== DEFAULT_PUBKEY));
    const tone = issuerPowers ? 'green' : toneFor(verdict?.level, { impersonation: impersonations.length > 0, airdrop, unavailable: shown.unavailable, pool });
    const href = solscan('token', account.mint);
    holdings.push(compact({
      mint: account.mint,
      account: account.address,
      name: meta?.name || '',
      symbol: meta?.symbol || '',
      balance,
      usd,
      usdText,
      source: usdText && market?.source ? market.source : '',
      savedAt: usdText && Number.isFinite(market?.savedAt) ? market.savedAt : '',
      skipped: usdText && typeof market?.skipped === 'string' ? market.skipped : '',
      pricesUnread: usdText ? '' : 'prices not read',
      tone,
      expectedIssuer: issuerPowers,
      note: issuerPowers ? (issuer.symbol === 'wSOL' ? 'Wrapped SOL can freeze or mint; expected for this native wrapper' : 'Issuer can freeze or mint; expected for this stablecoin') : tone === 'grey' ? 'mint controls clear; liquidity not checked' : shown.unavailable ? 'source unavailable' : '',
      level: shown.unavailable ? '' : verdict?.level || '',
      reasons: shown.reasons,
      href,
      impersonation: impersonations[0] ? {
        matched: impersonations[0].matched,
        listedMint: impersonations[0].mint,
        symbol: impersonations[0].symbol,
        name: impersonations[0].name,
        href,
        text: (impersonations[0].matched === 'symbol' ? 'Symbol' : 'Name') + ' matches a CoinGecko listing whose mint is different.',
      } : null,
      airdrop: airdrop ? {
        href: solscan('tx', delivery.signature),
        text: 'Tokens arrived from another signer and the pool is under $1,000.',
      } : null,
    }));
  }
  const ranked = rankHoldings(holdings);
  const authorities = [...authorityFindings(wallet, accounts), ...(authorityChanges || [])];
  const delegates = delegateApprovals(accounts).map(account => compact({
    account: account.address,
    mint: account.mint,
    delegate: account.delegate,
    programId: account.programId,
    amount: account.delegatedAmount,
    href: solscan('account', account.address) || solscan('token', account.mint),
    optional: true,
    text: 'A delegate can move this delegated amount.',
  }));
  const expected = ranked.filter(row => row.expectedIssuer);
  const counted = ranked.filter(row => !row.expectedIssuer);
  // A mint that was read, with no pool price, is unpriced. It is not an unread check.
  const tallied = counted.filter(row => !(row.tone === 'grey' && row.pricesUnread === 'prices not read' && row.note === 'mint controls clear; liquidity not checked'));
  const holdingChecks = tallied.map(row => row.tone === 'red' ? { id: row.mint, alert: true, title: row.level || 'At risk' }
    : row.tone === 'amber' ? { id: row.mint, watch: true, title: row.level || 'Caution' }
    : row.tone === 'green' ? { id: 'mint', title: 'Mint authority and freeze authority are both revoked.' }
    : row.tone === 'grey' ? { id: row.mint, unknown: true, title: 'mint controls clear; liquidity not checked' }
    : { id: row.mint, unknown: true, title: 'source unavailable' });
  const checks = [];
  for (const row of delegates) checks.push({ id: 'delegate:' + row.account, title: 'Delegate approval' });
  for (const row of authorities) {
    const change = row.kind === 'owner' || row.kind === 'close-change';
    checks.push({
      id: (change ? 'change:' : 'close:') + row.account + (row.signature ? ':' + row.signature : ''),
      title: change ? 'Authority change' : 'Close authority',
    });
  }
  if (priceStatus === 'unavailable') checks.push({ id: 'prices', title: 'Prices' });
  if (listingStatus === 'unavailable') checks.push({ id: 'listings', title: 'Listings' });
  const counts = toneCounts(holdingChecks);
  counts.green += expected.length;
  return {
    counts,
    checks,
    total: ranked.length,
    expected,
    risky: counted.filter(row => row.tone !== 'green'),
    clear: ranked.filter(row => row.tone === 'green').length,
    delegates,
    authorities,
    priceStatus: priceStatus === 'unavailable' ? 'unavailable' : 'ok',
    listingStatus: listingStatus === 'unavailable' ? 'unavailable' : listingStatus === 'hidden' ? 'hidden' : 'ok',
    holdings: ranked.filter(row => row.pricesUnread),
    checkedAt: new Date().toISOString(),
  };
}

export function pageBriefing(briefing, offset = 0) {
  const start = Number.isInteger(offset) && offset > 0 ? offset : 0;
  const risky = briefing?.risky || [];
  const next = start + WALLET_HEALTH_PAGE < risky.length ? start + WALLET_HEALTH_PAGE : null;
  return {
    counts: briefing?.counts || { green: 0, amber: 0, red: 0, grey: 0 },
    total: briefing?.total || 0,
    checked: briefing?.checked || 0,
    cardId: briefing?.cardId || '',
    clear: briefing?.clear || 0,
    checkedAt: briefing?.checkedAt || '',
    priceStatus: briefing?.priceStatus || '',
    priceSource: briefing?.priceSource || '',
    listingStatus: briefing?.listingStatus || '',
    listingSource: briefing?.listingSource || '',
    mintStatus: briefing?.mintStatus || '',
    airdropStatus: briefing?.airdropStatus || '',
    coverage: start === 0 ? briefing?.coverage || [] : [],
    checks: start === 0 ? briefing?.checks || [] : [],
    risky: risky.slice(start, start + WALLET_HEALTH_PAGE),
    holdings: start === 0 ? briefing?.holdings || [] : [],
    expected: start === 0 ? briefing?.expected || [] : [],
    flagged: flaggedHoldings(risky),
    nextOffset: next,
    delegates: start === 0 ? briefing?.delegates || [] : [],
    authorities: start === 0 ? briefing?.authorities || [] : [],
    authorityStatus: briefing?.authorityStatus || '',
    ...(Number.isSafeInteger(briefing?.accountsChecked) ? { accountsChecked: briefing.accountsChecked } : {}),
    ...(briefing?.rent ? { rent: briefing.rent } : {}),
    ...(Array.isArray(briefing?.partials) && briefing.partials.length ? { partials: briefing.partials } : {}),
  };
}

export function cacheFresh(saved, now) {
  if (!saved?.briefing) return false;
  if (Number.isFinite(saved.expires)) return saved.expires > now;
  return Number.isFinite(saved.at) && now >= saved.at && now - saved.at < WALLET_HEALTH_TTL_MS;
}

export function cardFresh(saved, now) {
  const counts = saved?.counts;
  const ready = counts && ['green', 'amber', 'red', 'grey'].every(tone => Number.isFinite(Number(counts[tone])));
  return Boolean(ready && Number.isFinite(saved.expires) && saved.expires > now);
}

export function shortAddress(address) {
  return isMintAddress(address) ? address.slice(0, 4) + '...' + address.slice(-4) : '';
}

/** Unchecked mints stay in the grey count so the card cannot say every holding was clear. */
export function includeUnchecked(briefing, total, checked) {
  const missed = Math.max(0, Number(total) - Number(checked));
  const counts = { green: 0, amber: 0, red: 0, grey: 0, ...(briefing?.counts || {}) };
  counts.grey += missed;
  return { ...briefing, counts, total, checked };
}

export function walletCardRecord({ briefing, now, share = false, address = '' }) {
  const short = share ? shortAddress(address) : '';
  const counts = briefing?.counts || {};
  const delegateCount = Array.isArray(briefing?.delegates) ? briefing.delegates.length : (Number.isInteger(briefing?.delegateCount) ? briefing.delegateCount : 0);
  return {
    counts: {
      green: Number(counts.green) || 0,
      amber: Number(counts.amber) || 0,
      red: Number(counts.red) || 0,
      grey: Number(counts.grey) || 0,
    },
    delegateCount,
    expires: now + WALLET_CARD_TTL_MS,
    ...(short ? { short } : {}),
    ...(typeof briefing?.checkedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(briefing.checkedAt) ? { checkedAt: briefing.checkedAt } : {}),
  };
}

const PURGE_LIMIT = 40;
const purgeSql = `DELETE FROM system_state WHERE key IN (
  SELECT key FROM system_state
  WHERE key >= ? AND key < ?
  AND (json_extract(value_json,'$.expires') IS NULL OR CAST(json_extract(value_json,'$.expires') AS INTEGER) <= ?)
  LIMIT ${PURGE_LIMIT}
)`;

export async function purgeExpiredWalletRows(store, now = Date.now()) {
  for (const prefix of ['wallet-card:v1:', 'wallet-health:v1:']) {
    await store.run(purgeSql, prefix, prefix.slice(0, -1) + ';', now);
  }
}

/** Unsigned revoke. The owner is the only signer. */
export function buildRevokeTransaction({ owner, tokenAccount, programId, recentBlockhash }) {
  if (!isMintAddress(owner) || !isMintAddress(tokenAccount) || !TOKEN_PROGRAMS.includes(programId) || typeof recentBlockhash !== 'string' || recentBlockhash.length < 32) {
    throw Object.assign(new Error('Revoke needs the owner, token account, token program, and a recent blockhash.'), { status: 400 });
  }
  const ownerKey = new PublicKey(owner);
  const instruction = createRevokeInstruction(new PublicKey(tokenAccount), ownerKey, [], new PublicKey(programId));
  if (instruction.data.length !== 1 || instruction.data[0] !== 5) throw new Error('Revoke instruction is wrong.');
  const signers = instruction.keys.filter(key => key.isSigner).map(key => key.pubkey.toBase58());
  if (signers.length !== 1 || signers[0] !== owner) throw new Error('Revoke has a signer besides the owner.');
  const tx = new Transaction({ feePayer: ownerKey, recentBlockhash });
  tx.add(instruction);
  const message = tx.compileMessage();
  const required = message.accountKeys.slice(0, message.header.numRequiredSignatures).map(key => key.toBase58());
  if (message.header.numRequiredSignatures !== 1 || required[0] !== owner) throw new Error('The transaction asks for a signer besides the owner.');
  return {
    optional: true,
    label: 'Optional revoke',
    transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64'),
  };
}

export function walletShareLines({ green = 0, amber = 0, red = 0, grey = 0, delegates = 0, includeAddress = false, address = '', checkedAt = '' } = {}) {
  const lines = [red + ' AT RISK', amber + ' CAUTION', green + ' CLEAR'];
  if (grey > 0) lines.push(grey + ' NOT CHECKED');
  if (delegates > 0) lines.push(delegates + ' DELEGATE APPROVALS');
  if (includeAddress && typeof address === 'string' && address) {
    const line = isMintAddress(address) ? shortAddress(address).toUpperCase() : address.toUpperCase();
    if (!isMintAddress(address) || line.length < address.length) lines.push(line);
  }
  const stamp = typeof checkedAt === 'string' ? checkedAt.slice(0, 16).replace('T', ' ') : '';
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(stamp) && lines.length < 7) lines.push(stamp + ' UTC');
  if (lines.length < 8) lines.push('PROOF OF TOUCH.COM');
  return lines;
}

export function cardLinesFromBriefing(briefing, { includeAddress = false, address = '' } = {}) {
  const counts = briefing?.counts || {};
  return walletShareLines({
    red: counts.red || 0,
    amber: counts.amber || 0,
    green: counts.green || 0,
    grey: counts.grey || 0,
    delegates: briefing?.delegates?.length || 0,
    includeAddress,
    address,
  });
}

export function renderWalletShareCard(input) {
  const lines = walletShareLines(input);
  if (!input?.includeAddress && input?.address && lines.join(' ').includes(String(input.address).slice(0, 4).toUpperCase())) {
    throw new Error('Share card included the wallet.');
  }
  return renderShareCard({ lines, logo: foundraMarkLogo() });
}

/** Public preview. A stored briefing keeps its counts. A miss stays a receipt with no invented numbers and no address. */
export function renderWalletPreviewCard(briefing) {
  const counts = briefing?.counts;
  if (!counts) return renderShareCard({ lines: ['WALLET HEALTH', 'RECEIPT NOT STORED', 'PROOF OF TOUCH.COM'], logo: foundraMarkLogo() });
  return renderWalletShareCard({
    red: Number(counts.red) || 0,
    amber: Number(counts.amber) || 0,
    green: Number(counts.green) || 0,
    grey: Number(counts.grey) || 0,
    delegates: Array.isArray(briefing?.delegates) ? briefing.delegates.length : 0,
    checkedAt: typeof briefing?.checkedAt === 'string' ? briefing.checkedAt : '',
  });
}

export function pricesFromDex(payload, mints) {
  if (!Array.isArray(payload)) return null;
  const prices = {};
  for (const mint of mints || []) {
    const rows = payload.filter(row => row?.baseToken?.address === mint).map(row => ({
      liquidityUsd: Number(row?.liquidity?.usd),
      volumeUsd: Number(row?.volume?.h24),
      quoteMint: row?.quoteToken?.address || '',
      pair: row,
    })).filter(row => Number.isFinite(row.liquidityUsd) && row.liquidityUsd >= 0);
    const usable = flagPools(rows).filter(row => !row.flagged && allowlistedQuote(row.quoteMint))
      .sort((a, b) => b.liquidityUsd - a.liquidityUsd);
    const best = usable[0];
    if (!best) continue;
    const usd = Number(best.pair?.priceUsd);
    prices[mint] = {
      usd: Number.isFinite(usd) && usd > 0 ? usd : null,
      liquidityUsd: best.liquidityUsd,
      pool: isMintAddress(best.pair?.pairAddress) ? best.pair.pairAddress : '',
    };
  }
  return prices;
}

export function pricesFromGeckoTerminal(payload, mints) {
  const map = payload?.data?.attributes?.token_prices;
  if (!map || typeof map !== 'object') return null;
  const prices = {};
  for (const mint of mints || []) {
    const usd = Number(map[mint]);
    if (Number.isFinite(usd)) prices[mint] = { usd, liquidityUsd: null, pool: '' };
  }
  return prices;
}

export function searchHit(payload, symbol) {
  const want = String(symbol || '').trim().toLowerCase();
  if (want.length < 2) return null;
  const coins = Array.isArray(payload?.coins) ? payload.coins : [];
  return coins.find(row => String(row?.symbol || '').trim().toLowerCase() === want) || null;
}

export function solanaMintFromCoin(coin) {
  const mint = coin?.platforms?.solana || coin?.detail_platforms?.solana?.contract_address || '';
  return isMintAddress(mint) ? mint : '';
}

export async function withProOrPublic(reservePro, proCall, publicCall) {
  let allowed = true;
  if (reservePro) {
    try { await reservePro(); }
    catch { allowed = false; }
  }
  if (allowed && proCall) {
    try {
      const result = await proCall();
      if (result != null) return { source: 'coingecko-pro', result };
    } catch { /* The public host is the fallback. */ }
  }
  try {
    const result = await publicCall();
    if (result != null) return { source: 'public', result };
  } catch { /* Both hosts failed. */ }
  return { source: 'unavailable', result: null };
}
