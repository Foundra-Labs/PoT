import { solanaBytes } from './evidence-packet.mjs';
import { coverageWithLp } from './lp-checked.mjs';
import { readTokenAccounts } from './token-account-read.mjs';
import { holderClusterFact } from './holder-cluster.mjs';
import { knownIssuer } from './known-issuers.mjs';

export { coverageWithLp };

const tokenPrograms = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object ?? {}, key);
const slot = read => Number.isSafeInteger(read?.context?.slot) && read.context.slot > 0 ? read.context.slot : null;
const accountLink = address => 'https://solscan.io/account/' + address;
export const isMintAddress = value => typeof value === 'string' && value.length >= 32 && value.length <= 44 && Boolean(solanaBytes(value, 32));
/** Mint for the verdict receipt link. A client check wins; the SSR mint covers the first paint until New search. */
export function verdictReceiptMint(checkedMint, initialMint = '', cleared = false) {
  if (isMintAddress(checkedMint)) return checkedMint;
  if (!cleared && isMintAddress(initialMint)) return initialMint;
  return '';
}
/** Keep unrelated query pairs byte-for-byte, including order and repeats. */
function withoutMintQuery(search) {
  const pairs = search ? search.slice(1).split('&') : [];
  return pairs.filter(pair => {
    try { return decodeURIComponent(pair.split('=', 1)[0]) !== 'mint'; }
    catch { return true; }
  });
}

function mintInPath(pathname) {
  const match = /^\/t\/([^/]+)\/?$/.exec(pathname);
  try { return Boolean(match && isMintAddress(decodeURIComponent(match[1]))); }
  catch { return false; }
}

/** Relative address for the token check; never reloads or appends history. */
export function mintQuickSearchUrl({ pathname, search, hash }, mint = '') {
  const inPath = mintInPath(pathname);
  if (!inPath && pathname !== '/' && pathname !== '/public-alpha') return pathname + search + hash;
  const query = withoutMintQuery(search);
  if (mint && !inPath) query.push('mint=' + encodeURIComponent(mint));
  const path = inPath ? (mint ? '/t/' + encodeURIComponent(mint) : '/') : pathname;
  return path + (query.length ? '?' + query.join('&') : '') + hash;
}

const chainFactHref = /^https:\/\/solscan\.io\/(?:account\/[1-9A-HJ-NP-Za-km-z]{32,44}|token\/[1-9A-HJ-NP-Za-km-z]{32,44}#holders)$/;

/** A fact the token page can show. CoinGecko rows cite that source and do not invent a Solana slot. */
export function visibleMintFact(fact) {
  if (!fact || typeof fact.alert !== 'boolean' || typeof fact.title !== 'string' || typeof fact.detail !== 'string' || typeof fact.source !== 'string' || typeof fact.href !== 'string') return false;
  if (!chainFactHref.test(fact.href)) return false;
  const listed = /CoinGecko|GeckoTerminal/.test(fact.source);
  if (listed) return fact.slot == null || (Number.isSafeInteger(fact.slot) && fact.slot > 0);
  return Number.isSafeInteger(fact.slot) && fact.slot > 0;
}

export const HOLDER_FALLBACK_MS = 3_000;

function percentText(value) {
  const hundredths = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(hundredths) || hundredths < 0 || hundredths > 10000) return null;
  if (hundredths === 0 && Number(value) > 0) return 'less than 0.01%';
  return Math.trunc(hundredths / 100) + '.' + String(Math.abs(hundredths % 100)).padStart(2, '0') + '%';
}

/** Facts from the same top_holders payload /api/holders returns. No rows means no holder fact. */
export function holderFactsFromCoinGecko(mint, map, issuer = null) {
  if (!isMintAddress(mint) || !map || map.kind !== 'holders' || !Array.isArray(map.rows)) return null;
  const rows = map.rows.filter(row => isMintAddress(row?.address) && Number.isFinite(row.percent) && row.percent >= 0 && row.percent <= 100);
  if (!rows.length) return null;
  const ranked = [...rows].sort((a, b) => b.percent - a.percent || String(a.address).localeCompare(String(b.address)));
  const sample = ranked.slice(0, 10);
  const share = sample.reduce((total, row) => total + row.percent, 0);
  if (share > 100.01) return null;
  const terminal = map.tier === 'geckoterminal';
  const source = terminal ? 'GeckoTerminal top holders' : 'CoinGecko top holders';
  const credit = typeof map.attribution === 'string' && map.attribution ? map.attribution : (terminal ? 'Data by GeckoTerminal' : 'Data by CoinGecko API');
  const api = [typeof map.endpoint === 'string' ? map.endpoint : '', credit, map.fetchedAt ? 'fetched ' + map.fetchedAt : null].filter(Boolean).join(' · ');
  const largestShare = percentText(ranked[0].percent);
  const totalShare = percentText(share);
  if (!largestShare || !totalShare) return null;
  const facts = [{
    id: 'holder-largest',
    alert: !issuer && ranked[0].percent >= 50,
    title: 'One token account holds ' + largestShare + ' of the reported supply',
    detail: 'Largest holder from ' + credit + '. This is not a same-slot Solana getTokenLargestAccounts read. It may be a pool or program account, not necessarily a wallet.',
    source,
    href: 'https://solscan.io/account/' + ranked[0].address,
    slot: null,
    api,
  }];
  if (sample.length > 1) {
    facts.push({
      id: 'holder-top',
      alert: false,
      title: 'Top ' + sample.length + ' token accounts hold ' + totalShare + ' of mint supply',
      detail: 'Shares come from ' + credit + '. This is not a same-slot Solana sample. It can include pools, vaults and program accounts.',
      source,
      href: 'https://solscan.io/token/' + mint + '#holders',
      slot: null,
      api,
    });
  }
  return facts;
}

const maxTokenUnits = (1n << 64n) - 1n;

function raw(value) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
  const units = BigInt(value);
  return units <= maxTokenUnits ? units : null;
}

function largestPositiveAccounts(reading) {
  if (!Array.isArray(reading?.value) || reading.value.length > 20) return [];
  const accounts = new Map();
  for (const row of reading.value) {
    const amount = raw(row?.amount);
    if (!isMintAddress(row?.address) || amount === null || accounts.has(row.address)) return [];
    accounts.set(row.address, amount);
  }
  return [...accounts.entries()]
    .filter(([, amount]) => amount > 0n)
    .sort(([, a], [, b]) => a === b ? 0 : a > b ? -1 : 1);
}

function extensionState(item) {
  return item?.state && typeof item.state === 'object' ? item.state : item ?? {};
}

function authoritySet(value) {
  return isMintAddress(value);
}

function extensionOn(item, key) {
  const name = item?.extension;
  const state = extensionState(item);
  if (key === 'defaultAccountState') {
    const accountState = state.accountState || state.state || (typeof item?.state === 'string' ? item.state : null);
    return name === 'defaultAccountState' && accountState === 'frozen';
  }
  if (key === 'nonTransferable') return name === 'nonTransferable';
  if (key === 'mintCloseAuthority') return name === 'mintCloseAuthority' && authoritySet(state.closeAuthority);
  if (key === 'permanentDelegate') return name === 'permanentDelegate' && authoritySet(state.delegate);
  if (key === 'transferHook') {
    if (name !== 'transferHook') return false;
    if (authoritySet(state.programId)) return true;
    return authoritySet(state.authority) && (state.programId === null || state.programId === undefined);
  }
  if (key === 'transferFeeConfig') {
    if (name !== 'transferFeeConfig') return false;
    const fee = state.newerTransferFee || state.olderTransferFee || {};
    const points = Number(fee.transferFeeBasisPoints);
    const maxFee = fee.maximumFee;
    const activeFee = (Number.isFinite(points) && points > 0) || (typeof maxFee === 'string' && /^[1-9]\d*$/.test(maxFee)) || (typeof maxFee === 'number' && maxFee > 0);
    return activeFee || authoritySet(state.transferFeeConfigAuthority) || authoritySet(state.withdrawWithheldAuthority);
  }
  if (key === 'confidentialTransferMint') {
    return (name === 'confidentialTransferMint' || name === 'confidentialTransfer') && authoritySet(state.authority);
  }
  if (key === 'pausableConfig') {
    return (name === 'pausableConfig' || name === 'pausable') && (authoritySet(state.authority) || state.paused === true);
  }
  return false;
}

function formatShare(amount, supply) {
  const hundredths = amount * 10000n / supply;
  if (hundredths === 0n && amount > 0n) return 'less than 0.01%';
  return String(hundredths / 100n) + '.' + String(hundredths % 100n).padStart(2, '0') + '%';
}

/**
 * @param {string} mint
 * @param {(method: string, params: unknown[]) => Promise<any>} read
 * @param {() => number} [now]
 * @param {{ includeHolders?: boolean, signal?: AbortSignal | null, holderFallback?: ((signal: AbortSignal) => Promise<any>) | null, classifyHolders?: ((addresses: string[], holderSlot: number) => Promise<{ rows?: { address: string, excluded?: boolean }[] } | null>) | null }} [options]
 */
export async function quickMintCheck(mint, read, now = Date.now, { includeHolders = true, holderFallback = null, classifyHolders = null, signal = null } = {}) {
  const config = { commitment: 'finalized' };
  const [account, largest] = await Promise.allSettled([
    read('getAccountInfo', [mint, { ...config, encoding: 'jsonParsed' }]),
    includeHolders ? readTokenAccounts(read, 'getTokenLargestAccounts', [mint, config]) : null,
  ]);
  const checkedAt = new Date(now()).toISOString();
  const reading = account.status === 'fulfilled' ? account.value : null;
  if (reading?.unavailable === 'source unavailable') return { kind: 'unavailable', unavailable: 'source unavailable', checkedAt };
  const mintSlot = slot(reading);
  if (!mintSlot || !own(reading, 'value')) return { kind: 'unavailable', checkedAt };
  if (reading.value === null) return { kind: 'missing', checkedAt };
  if (!tokenPrograms.has(reading.value?.owner)) return { kind: 'not-mint', checkedAt };

  const parsed = reading.value?.data?.parsed;
  if (!parsed?.type) return { kind: 'unavailable', checkedAt };
  if (parsed.type !== 'mint') return { kind: 'not-mint', checkedAt };
  const info = parsed.info;
  const authority = key => own(info, key) && (info[key] === null || isMintAddress(info[key]));
  if (!authority('mintAuthority') || !authority('freezeAuthority')) return { kind: 'unavailable', checkedAt };

  const facts = [];
  const mintSource = { href: accountLink(mint), slot: mintSlot, source: 'Solana mint account' };
  const issuer = knownIssuer(mint);
  if (info.freezeAuthority) facts.push({
    id: 'freeze-authority', ...mintSource, alert: !issuer, expected: Boolean(issuer),
    title: issuer ? 'Freeze authority is active, which is expected for ' + issuer.symbol : 'Freeze authority is active',
    detail: issuer
      ? 'Expected for ' + issuer.symbol + '. ' + issuer.issuer + ' can freeze token accounts for this mint (allowlist: ' + issuer.source + ').'
      : 'The authority can freeze token accounts for this mint.',
  });
  if (info.mintAuthority) facts.push({
    id: 'mint-authority', ...mintSource, alert: !issuer, expected: Boolean(issuer),
    title: issuer ? 'Mint authority is active, which is expected for ' + issuer.symbol : 'Mint authority is active',
    detail: issuer
      ? 'Expected for ' + issuer.symbol + '. ' + issuer.issuer + ' can issue more tokens (allowlist: ' + issuer.source + ').'
      : 'The authority can issue more tokens.',
  });
  const extensions = Array.isArray(info.extensions) ? info.extensions : [];
  const detected = [
    ['permanentDelegate', 'A permanent delegate is configured', 'This delegate can transfer or burn tokens from accounts for this mint.'],
    ['transferHook', 'A transfer hook is configured', 'The hook program can add conditions to transfers.'],
    ['transferFeeConfig', 'A transfer fee is configured', 'The fee configuration can affect how much arrives.'],
    ['nonTransferable', 'This mint is non-transferable', 'Token accounts cannot transfer this mint.'],
    ['defaultAccountState', 'New token accounts start frozen', 'The default account state is frozen.'],
    ['mintCloseAuthority', 'A mint close authority is set', 'The close authority can close the mint account.'],
    ['confidentialTransferMint', 'Confidential transfer is configured', 'This mint can move balances confidentially.'],
    ['pausableConfig', 'This mint can be paused', 'A pause authority can stop transfers.'],
  ];
  for (const [key, title, detail] of detected) {
    if (!extensions.some(item => extensionOn(item, key))) continue;
    facts.push({
      id: 'ext-' + key, ...mintSource, alert: !issuer, expected: Boolean(issuer),
      title: issuer ? title + ', which is expected for ' + issuer.symbol : title,
      detail: issuer ? 'Expected for ' + issuer.symbol + '. ' + detail + ' (allowlist: ' + issuer.source + ').' : detail,
    });
  }
  const supply = raw(info.supply);
  const metadataRow = extensions.find(item => item?.extension === 'tokenMetadata');
  const metadataState = metadataRow?.state && typeof metadataRow.state === 'object' ? metadataRow.state : null;
  const metadataName = typeof metadataState?.name === 'string' ? metadataState.name.trim().slice(0, 80) : '';
  const metadataSymbol = typeof metadataState?.symbol === 'string' ? metadataState.symbol.trim().slice(0, 16) : '';
  const metadataUri = typeof metadataState?.uri === 'string' && metadataState.uri.startsWith('https://') ? metadataState.uri.slice(0, 200) : '';
  const decimals = Number.isInteger(info.decimals) && info.decimals >= 0 && info.decimals <= 18 ? info.decimals : null;
  const mintAccount = {
    program: reading.value.owner === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' ? 'token-2022' : 'spl',
    decimals,
    supply: supply === null ? null : supply.toString(),
    mintAuthority: info.mintAuthority,
    freezeAuthority: info.freezeAuthority,
    metadata: metadataName || metadataSymbol || metadataUri ? { name: metadataName || null, symbol: metadataSymbol || null, uri: metadataUri || null, checkedAt } : null,
    slot: mintSlot,
  };

  if (!info.freezeAuthority && !info.mintAuthority) facts.push({
    id: 'no-mint-freeze', ...mintSource, alert: false, title: 'No mint or freeze authority is set',
    detail: 'This is one check, not a finding that the token is safe.',
  });

  const holders = largest.status === 'fulfilled' ? largest.value : null;
  const holderSlot = slot(holders);
  const accounts = largestPositiveAccounts(holders);
  const coverage = ['Mint account was read.'];
  const [largestAddress, largestAmount] = accounts[0] ?? [];
  const sampledUnits = accounts.reduce((sum, [, balance]) => sum + balance, 0n);
  if (holderSlot && holderSlot !== mintSlot && largestAddress) {
    coverage.unshift('Holder concentration was not checked at a matching finalized slot.');
  } else if (holderSlot && largestAddress && supply !== null && supply > 0n && sampledUnits <= supply) {
    facts.push({
      id: 'holder-largest', alert: !issuer && largestAmount * 2n >= supply,
      title: 'One token account holds ' + formatShare(largestAmount, supply) + ' of the reported supply',
      detail: 'Largest token account returned by Solana. Its balance and mint supply came from the same finalized slot. It may be a pool or program account, not necessarily a wallet.',
      source: 'Solana largest token accounts', href: accountLink(largestAddress), slot: holderSlot,
    });
    coverage.push('Holder balances were read at one finalized slot.');
    if (accounts.length > 1) {
      const top = accounts.slice(0, 10);
      const total = top.reduce((sum, [, balance]) => sum + balance, 0n);
      facts.push({
        id: 'holder-top', alert: false,
        title: 'Top ' + top.length + ' token accounts hold ' + formatShare(total, supply) + ' of mint supply',
        detail: 'Balances and mint supply come from the same finalized slot. This counts token accounts, not people or wallets; it can include pools, vaults and program accounts.',
        source: 'Solana token holders', href: 'https://solscan.io/token/' + mint + '#holders', slot: holderSlot,
      });
    }
    if (typeof classifyHolders === 'function') {
      let sample = null;
      try { sample = await classifyHolders(accounts.map(([address]) => address), holderSlot); }
      catch { sample = null; }
      const marked = sample?.rows;
      if (Array.isArray(marked) && marked.length === accounts.length) {
        const excluded = new Map(marked.map(row => [row?.address, row?.excluded === true]));
        if (accounts.every(([address]) => excluded.has(address))) {
          const cluster = holderClusterFact(accounts.map(([address, amount]) => ({
            address, amount, excluded: excluded.get(address) === true,
          })), {
            supply,
            source: 'Solana token holders',
            slot: holderSlot,
            sampleSize: accounts.length,
            asOf: checkedAt,
            provenance: 'Balances and mint supply are from the same finalized slot. Known program, LP, and burn accounts are excluded. Near-equal balances can be one entity using several wallets. Common control is not proven.',
          });
          if (cluster) facts.push(cluster);
        }
      }
    }
  } else if (includeHolders && typeof holderFallback === 'function') {
    let mapped = null;
    const limit = AbortSignal.timeout(HOLDER_FALLBACK_MS);
    const fallbackSignal = signal ? AbortSignal.any([signal, limit]) : limit;
    try { mapped = await holderFallback(fallbackSignal); } catch { mapped = null; }
    const extra = holderFactsFromCoinGecko(mint, mapped, issuer);
    if (extra?.length) facts.push(...extra);
    else coverage.unshift('A usable holder balance was not available.');
  } else coverage.unshift(includeHolders ? 'A usable holder balance was not available.' : 'Holder balances are not included in this quick check.');
  return { kind: 'checked', checkedAt, facts, coverage, account: mintAccount };
}


/** A null account is retried. An error tries the next endpoint. 'No account' needs a null answer and no errors. */
export async function readUntilMintAccount(endpoints, call) {
  if (!Array.isArray(endpoints) || !endpoints.length) throw new Error('No RPC endpoint.');
  let nullReading = null;
  let errored = false;
  for (const endpoint of endpoints) {
    try {
      const value = await call(endpoint);
      const missing = Boolean(value) && Object.prototype.hasOwnProperty.call(value, 'value') && value.value === null;
      if (!missing) return value;
      nullReading = value;
    } catch {
      errored = true;
    }
  }
  if (errored || nullReading === null) return { unavailable: 'source unavailable' };
  return nullReading;
}

/** Cache only successful, timestamped observations; never cache an outage. */
export function createQuickMintReadCache(now = Date.now, ttl = 60_000, max = 128) {
  const recent = new Map();
  const inflight = new Map();
  return async function read(mint, load) {
    const prior = recent.get(mint);
    if (prior && now() < prior.until) return prior.value;
    if (prior) recent.delete(mint);
    if (inflight.has(mint)) return inflight.get(mint);
    // Distinct concurrent mints are also bounded. A busy isolate degrades explicitly.
    if (inflight.size >= 32) return { kind: 'unavailable' };
    const pending = Promise.resolve().then(load).then(value => {
      if (value.kind === 'checked') {
        const at = Date.parse(value.checkedAt);
        const current = now();
        recent.set(mint, { value, until: (Number.isFinite(at) ? Math.min(current, at) : current) + ttl });
        if (recent.size > max) recent.delete(recent.keys().next().value);
      }
      return value;
    }).finally(() => inflight.delete(mint));
    inflight.set(mint, pending);
    return pending;
  };
}
