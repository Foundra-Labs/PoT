import { hasPoolMetrics, MIN_SETUP_LIQUIDITY, type Bond, type PoolSetup, type SetupNetwork } from './newly-bonded';
import { decode58 } from './core.mjs';
import { fetchPublicMarket, retainMarketTask, retryAfterSeconds } from './gecko-transport.mjs';

type Setup = Bond | PoolSetup;
type RiskInput = Pick<Bond, 'mint' | 'pool'> & { createdAt?: number };
type RiskCheck = {
  title: string;
  detail: string;
  level: 'avoid' | 'watch' | 'unknown' | 'observed';
  source?: string;
  url?: string;
};
export type RiskTarget = { network: SetupNetwork; mint: string; pool?: string; createdAt?: number };
export type OpeningEvidence = {
  mint: string; createdAt: number; buyersFirst10s: number | null; supplyShareAt10s: number | null;
  sourceUrl: string; checkedAt: number; sourceAsOf: number | null;
};
export type RiskSource = {
  name: string; url: string; checkedAt: number; sourceAsOf: number | null; reportAt: number | null;
  status: 'available' | 'not-found' | 'key-required' | 'payment-required' | 'rate-limited' | 'unavailable' | 'invalid-response';
  freshness: 'current' | 'historical' | 'unknown'; retryAfterSeconds?: number;
};
export type SetupRisk = {
  checkedAt: number; checks: RiskCheck[]; target?: RiskTarget; opening?: OpeningEvidence | null; sources?: RiskSource[];
};

/** Missing or unavailable checks cannot resolve a previously observed concern. */
export function retainRiskFindings(previous: SetupRisk | undefined, next: SetupRisk): SetupRisk {
  const retained = (previous?.checks ?? []).filter(check => {
    if (check.level !== 'avoid') return false;
    const same = next.checks.filter(current => current.title === check.title && current.source === check.source);
    if (check.source === 'RugCheck' && ['Mint authority active', 'Freeze authority active'].includes(check.title) &&
      next.checks.some(current => current.source === 'RugCheck' && current.title === 'Mint and freeze authorities' && current.level === 'observed')) return false;
    if (check.source === 'GoPlus report' && check.title === 'Concentrated unlocked liquidity' &&
      next.checks.some(current => current.source === 'GoPlus report' && current.title === 'Pool liquidity lock' && current.level === 'observed')) return false;
    return !same.length || same.every(current => current.level === 'unknown');
  }).map(check => ({ ...check, detail: check.detail.includes('Current recheck has not resolved this earlier finding.')
    ? check.detail : `${check.detail} Current recheck has not resolved this earlier finding.` }));
  return { ...next, checks: [...next.checks, ...retained] };
}

export const riskLabels = {
  avoid: 'Avoid buying',
  watch: 'Use caution',
  unknown: 'Risk unverified',
  observed: 'Screened · review details',
} as const;
const SOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const solanaAddress = (value: unknown): value is string => {
  if (typeof value !== 'string' || !SOL.test(value)) return false;
  try { return decode58(value).length === 32; } catch { return false; }
};
const EVM = /^0x[0-9a-f]{40}$/i;
const EVM_POOL = /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const TX = /^0x[0-9a-f]{64}$/i;
const BURN = /^0x(?:0{40}|0{36}dead)$/i;
const systemAccounts = new Set(['11111111111111111111111111111111', '1nc1nerator11111111111111111111111111111111']);
// Workers do not implement redirect:'error'; manual plus the non-OK check below refuses redirects.
const publicEvidence: RequestInit = { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'manual', headers: { accept: 'application/json' } };
const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

function num(value: unknown) {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
}

function fraction(value: unknown) {
  const parsed = num(value);
  return parsed !== null && parsed >= 0 && parsed <= 1 ? parsed : null;
}

function bit(value: unknown) {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  return null;
}
const lower = (value: unknown) => typeof value === 'string' ? value.toLowerCase() : undefined;

const unknown = (title: string, detail: string): RiskCheck => ({ title, detail, level: 'unknown' });

export function marketRisk(bond: Setup, fresh: boolean): RiskCheck | undefined {
  const market = bond.market;
  if (!fresh) return unknown('Live pool metrics', 'Showing saved market data. A fresh pool quote is needed before buying.');
  if (market?.liquidity != null && market.liquidity < MIN_SETUP_LIQUIDITY) {
    return { title: 'Thin pool liquidity', detail: `${usd.format(market.liquidity)} in the tracked pool.`, level: 'avoid' };
  }
  if (!hasPoolMetrics(market)) return unknown('Pool metrics incomplete', 'Liquidity, valuation, or recent trading data are missing for this pool.');
  if (market?.sells === 0 && (market.buys ?? 0) >= 10) {
    return { title: 'No recent sells observed', detail: `${market.buys} buys and zero sells in the last five minutes.`, level: 'watch' };
  }
}

export function riskLevel(checks: RiskCheck[]): RiskCheck['level'] {
  if (checks.some(check => check.level === 'avoid')) return 'avoid';
  if (checks.some(check => check.level === 'watch')) return 'watch';
  return !checks.length || checks.some(check => check.level === 'unknown') ? 'unknown' : 'observed';
}

export function setupRiskLevel(checks: RiskCheck[], screened: boolean) {
  const level = riskLevel(checks);
  return screened || level === 'avoid' ? level : 'unknown';
}

type PumpLaunch = {
  mint?: string;
  created?: unknown;
  settling?: boolean;
  bundle_at_creation?: { supply_share?: unknown; buyers_first_10s?: unknown };
  insider_supply_share?: unknown;
  curve_bought_at_launch?: { yes?: boolean };
  sold_together?: { wallets?: unknown; supply_share?: unknown };
};

function pumpSource(mint: string) {
  return { source: 'PumpData', url: `https://pumpdata.fun/check/${mint}` };
}

export function launchBuyout(bond: Bond, atCreation = false): RiskCheck | undefined {
  if (bond.sameSecond || atCreation) return {
    ...pumpSource(bond.mint), title: 'Curve bought out at launch',
    detail: 'The curve was filled at creation. Early holders could sell into later demand.', level: 'avoid',
  };
}

export function solanaOpening(bond: Bond, report: { mint?: string; launch?: PumpLaunch } | null): RiskCheck[] {
  const source = pumpSource(bond.mint);
  const launch = report?.mint === bond.mint && report.launch?.mint === bond.mint && report.launch.settling !== true ? report.launch : null;
  const opening = fraction(launch?.bundle_at_creation?.supply_share);
  const buyers = num(launch?.bundle_at_creation?.buyers_first_10s);
  const current = fraction(launch?.insider_supply_share);
  const sold = fraction(launch?.sold_together?.supply_share);
  const sellers = num(launch?.sold_together?.wallets);
  const checks: RiskCheck[] = [];
  const buyout = launchBuyout(bond, launch?.curve_bought_at_launch?.yes === true);
  if (buyout) checks.push(buyout);
  if (opening !== null && buyers !== null && Number.isSafeInteger(buyers) && buyers >= 0 && (buyers > 0 || opening === 0)) {
    checks.push({
      ...source, title: 'Early-buyer concentration',
      detail: `${buyers} ${buyers === 1 ? 'wallet held' : 'wallets held'} ${pct.format(opening)} of supply at 10 seconds.`,
      level: opening >= 0.5 ? 'avoid' : opening >= 0.25 ? 'watch' : 'observed',
    });
  } else {
    checks.push({ ...unknown('Early-buyer concentration', 'Launch-window holdings are still unverified.'), ...source });
  }
  if (current !== null) {
    checks.push({ ...source, title: 'Launch group holdings', detail: `Deployer and first buyers held ${pct.format(current)} of supply at the last indexed trade.`,
      level: current >= 0.30 ? 'avoid' : current >= 0.15 ? 'watch' : 'observed' });
  } else {
    checks.push({ ...unknown('Launch group holdings', 'Current holdings of early buyers are unverified.'), ...source });
  }
  if (sold !== null && sellers !== null && Number.isSafeInteger(sellers) && sellers >= 3) {
    checks.push({ ...source, title: 'Same-block selling', detail: `${sellers} wallets sold ${pct.format(sold)} of supply in one block.`,
      level: sold >= 0.10 ? 'avoid' : 'observed' });
  }
  return checks;
}

type SolMarket = {
  pubkey?: string; mintA?: string; mintB?: string; liquidityA?: string; liquidityB?: string;
  liquidityAAccount?: { owner?: string }; liquidityBAccount?: { owner?: string };
  lp?: { quoteUSD?: unknown; baseUSD?: unknown; lpLockedPct?: unknown; lpTotalSupply?: unknown };
};
type RugCheck = {
  mint?: string;
  mintAuthority?: unknown;
  freezeAuthority?: unknown;
  rugged?: boolean;
  markets?: SolMarket[];
  topHolders?: { address?: string; owner?: string; pct?: unknown }[];
};

function holderRisk(share: number, source: Pick<RiskCheck, 'source' | 'url'>): RiskCheck {
  return {
    ...source, title: 'Largest sampled holder', detail: `One sampled address holds ${pct.format(share)} of supply outside identified pool and burn addresses.`,
    level: share >= 0.20 ? 'avoid' : share >= 0.10 ? 'watch' : 'observed',
  };
}

export function solanaSecurity(bond: Bond, report: RugCheck | null): RiskCheck[] {
  const source = { source: 'RugCheck', url: `https://rugcheck.xyz/tokens/${bond.mint}` };
  if (report?.mint !== bond.mint) return [
    { ...unknown('Mint, holders and liquidity lock', 'Risk data for this mint did not return.'), ...source },
  ];
  const checks: RiskCheck[] = [];
  if (report.rugged === true) {
    checks.push({ ...source, title: 'Rug reported', detail: 'RugCheck marks this mint as rugged.', level: 'avoid' });
  }
  if (solanaAddress(report.mintAuthority)) {
    checks.push({ ...source, title: 'Mint authority active', detail: 'An address can mint more supply.', level: 'avoid' });
  }
  if (solanaAddress(report.freezeAuthority)) {
    checks.push({ ...source, title: 'Freeze authority active', detail: 'An address can freeze token accounts.', level: 'avoid' });
  }
  if (report.mintAuthority === null && report.freezeAuthority === null) {
    checks.push({ ...source, title: 'Mint and freeze authorities', detail: 'RugCheck reports both authorities revoked.', level: 'observed' });
  } else if ([report.mintAuthority, report.freezeAuthority].some(value => value !== null && !solanaAddress(value))) {
    checks.push({ ...unknown('Mint and freeze authorities', 'One or both authorities could not be checked.'), ...source });
  }

  const markets = Array.isArray(report.markets) ? report.markets.filter(row => row?.mintA === bond.mint || row?.mintB === bond.mint) : [];
  const selected = markets.find(row => row.pubkey === bond.pool);
  const locked = fraction((num(selected?.lp?.lpLockedPct) ?? -1) / 100);
  const lpSupply = num(selected?.lp?.lpTotalSupply);
  if (locked !== null && lpSupply !== null && lpSupply > 0) {
    checks.push({ ...source, title: 'Pool liquidity lock', detail: `RugCheck reports ${pct.format(locked)} of this pool’s LP supply locked or burned.`,
      level: locked < 0.50 ? 'watch' : 'observed' });
  } else {
    checks.push({ ...unknown('Pool liquidity lock', 'No lock data matched this exact pool.'), ...source });
  }
  const quoteReserve = num(selected?.mintA === bond.mint ? selected.lp?.quoteUSD : selected?.lp?.baseUSD);
  if (quoteReserve !== null && quoteReserve >= 0) {
    checks.push({ ...source, title: 'Quote reserves', detail: `${usd.format(quoteReserve)} on the paired asset side of this pool.`,
      level: quoteReserve < 2_500 ? 'avoid' : 'observed' });
  } else {
    checks.push({ ...unknown('Quote reserves', 'The amount of the paired asset available in this pool is unverified.'), ...source });
  }
  const excludes = new Set<unknown>(systemAccounts);
  for (const row of markets) {
    excludes.add(row.pubkey);
    excludes.add(row.liquidityA);
    excludes.add(row.liquidityB);
    excludes.add(row.liquidityAAccount?.owner);
    excludes.add(row.liquidityBAccount?.owner);
  }
  const grouped = new Map<string, number>();
  const accounts = new Set<string>();
  if (selected && Array.isArray(report.topHolders)) for (const row of report.topHolders) {
    if (!solanaAddress(row?.address) || accounts.has(row.address) ||
        !solanaAddress(row.owner) || excludes.has(row.owner) || excludes.has(row.address)) continue;
    accounts.add(row.address);
    const share = fraction((num(row.pct) ?? -1) / 100);
    if (share !== null && share > 0) grouped.set(row.owner, (grouped.get(row.owner) ?? 0) + share);
  }
  const top = Math.max(0, ...grouped.values());
  if (top > 0 && top <= 1.000001) checks.push(holderRisk(Math.min(top, 1), source));
  else checks.push({ ...unknown('Holder concentration', 'No usable holder sample with the tracked pool excluded.'), ...source });
  return checks;
}

type EvmHolder = { address?: string; percent?: unknown; is_locked?: unknown; is_contract?: unknown };
type EvmSecurity = {
  is_in_dex?: unknown; dex?: { pair?: string; liquidity_type?: string; pool_manager?: string }[];
  holder_count?: unknown; holders?: EvmHolder[]; lp_holders?: EvmHolder[];
  sell_tax?: unknown; is_honeypot?: unknown; cannot_sell_all?: unknown; transfer_pausable?: unknown;
  owner_change_balance?: unknown; is_mintable?: unknown; is_proxy?: unknown; is_open_source?: unknown;
  is_blacklisted?: unknown; slippage_modifiable?: unknown;
};

const evmSecurityUrl = (network: Exclude<SetupNetwork, 'solana'>, mint: string) =>
  `https://api.gopluslabs.io/api/v1/token_security/${network === 'bsc' ? 56 : 4663}?contract_addresses=${mint.toLowerCase()}`;

export function evmSecurity(network: Exclude<SetupNetwork, 'solana'>, bond: Pick<PoolSetup, 'mint' | 'pool'>, data: EvmSecurity | undefined): RiskCheck[] {
  const source = { source: 'GoPlus report', url: evmSecurityUrl(network, bond.mint) };
  if (!data || typeof data !== 'object') return [{ ...unknown('Contract, holders and liquidity lock', 'GoPlus has no usable response for this token yet.'), ...source }];
  const checks: RiskCheck[] = [];
  const dex = Array.isArray(data.dex) ? data.dex : [];
  const selected = dex.find(row => lower(row?.pair) === bond.pool.toLowerCase());
  const sellTax = selected && dex.length === 1 && bit(data.is_in_dex) === true ? fraction(data.sell_tax) : null;
  const flags: Array<[unknown, string, RiskCheck['level']]> = [
    [data.is_honeypot, 'GoPlus flags a honeypot', 'avoid'],
    [data.cannot_sell_all, 'Contract can restrict selling all tokens', 'avoid'],
    [data.transfer_pausable, 'Contract can pause transfers', 'avoid'],
    [data.owner_change_balance, 'Owner can change balances', 'avoid'],
    [data.is_mintable, 'Contract can mint more supply', 'avoid'],
    [data.is_blacklisted, 'Contract can blacklist addresses', 'watch'],
    [data.slippage_modifiable, 'Trading tax can be changed', 'watch'],
    [data.is_proxy, 'Proxy contract', 'watch'],
  ];
  const restrictions = flags.filter(([value]) => bit(value) === true);
  for (const [, title, level] of restrictions) checks.push({ ...source, title, detail: 'Reported by GoPlus contract screening.', level });
  if (bit(data.is_open_source) === false) checks.push({ ...source, title: 'Contract source unavailable', detail: 'GoPlus reports the contract source is closed.', level: 'watch' });
  if (sellTax !== null && [data.is_honeypot, data.cannot_sell_all, data.transfer_pausable, data.is_mintable]
    .every(value => bit(value) !== null)) {
    checks.push({ ...source, title: 'Reported sell tax', detail: `${pct.format(sellTax)} for the indexed trading market.`,
      level: sellTax >= 0.20 ? 'avoid' : sellTax >= 0.10 ? 'watch' : 'observed' });
  } else {
    checks.push({ ...unknown('Sell check incomplete', 'No complete sell-test result matched this exact pool.'), ...source });
  }

  const excluded = new Set([bond.pool.toLowerCase(), bond.mint.toLowerCase(), ...dex.flatMap(row =>
    [lower(row?.pair), lower(row?.pool_manager)])]);
  let largest = 0;
  if ((num(data.holder_count) ?? 0) > 0 && Array.isArray(data.holders)) for (const row of data.holders) {
    const addr = lower(row?.address);
    if (!addr || !EVM.test(addr) || BURN.test(addr) || excluded.has(addr) ||
        bit(row.is_locked) !== false || bit(row.is_contract) !== false) continue;
    largest = Math.max(largest, fraction(row.percent) ?? 0);
  }
  if (largest > 0) checks.push(holderRisk(largest, source));
  else checks.push({ ...unknown('Holder concentration', 'No usable sample of unlocked wallet balances.'), ...source });

  const lpHolders = selected?.liquidity_type === 'UniV2' && dex.length === 1 && Array.isArray(data.lp_holders) ? data.lp_holders : [];
  const lp = new Map<string, { share: number; locked: boolean }>();
  for (const row of lpHolders) {
    const addr = lower(row?.address);
    const share = fraction(row?.percent);
    if (!addr || !EVM.test(addr) || share === null || share <= 0) continue;
    if (BURN.test(addr) || bit(row.is_locked) === true) lp.set(addr, { share, locked: true });
    else if (bit(row.is_locked) === false && bit(row.is_contract) === false) lp.set(addr, { share, locked: false });
  }
  const locked = [...lp.values()].reduce((sum, row) => sum + (row.locked ? row.share : 0), 0);
  const unlocked = Math.max(0, ...[...lp.values()].map(row => row.locked ? 0 : row.share));
  if (unlocked >= 0.50) checks.push({ ...source, title: 'Concentrated unlocked liquidity', detail: `One wallet holds ${pct.format(unlocked)} of this pool’s LP tokens unlocked.`, level: 'avoid' });
  else if (locked >= 0.5 && locked <= 1.000001) checks.push({ ...source, title: 'Pool liquidity lock', detail: `GoPlus reports at least ${pct.format(Math.min(locked, 1))} of LP supply locked or burned in its sample.`, level: 'observed' });
  else checks.push({ ...unknown('Pool liquidity lock', 'No conclusive LP ownership or lock data matched this pool.'), ...source });
  return checks;
}

type EvmTrade = { attributes?: {
  block_number?: unknown; block_timestamp?: string; tx_hash?: string; tx_from_address?: string; kind?: string;
  to_token_address?: string; volume_in_usd?: unknown; is_anomalous?: boolean;
} };

export function evmOpening(network: Exclude<SetupNetwork, 'solana'>, bond: Pick<PoolSetup, 'mint' | 'pool' | 'createdAt'>, trades: EvmTrade[] | undefined): RiskCheck {
  const source = { source: 'GeckoTerminal', url: `https://www.geckoterminal.com/${network}/pools/${bond.pool}` };
  const unknownOpening = () => ({ ...unknown('Opening-buy cluster', 'The first minute of pool trading was outside the available sample.'), ...source });
  if (!Array.isArray(trades) || !trades.length) return unknownOpening();
  const opening = new Map<string, { block: number; sender: string; volume: number }>();
  let oldest = Infinity;
  for (const row of trades) {
    const a = row?.attributes;
    if (!a) continue;
    const at = Date.parse(a.block_timestamp ?? '') / 1000;
    if (Number.isFinite(at)) oldest = Math.min(oldest, at);
    const block = num(a.block_number);
    const sender = lower(a.tx_from_address);
    const hash = lower(a.tx_hash);
    const volume = num(a.volume_in_usd);
    if (!Number.isFinite(at) || at < bond.createdAt || at >= bond.createdAt + 60 || a.kind !== 'buy' || a.is_anomalous ||
        lower(a.to_token_address) !== bond.mint.toLowerCase() || block === null || !Number.isSafeInteger(block) || block < 0 ||
        !sender || !EVM.test(sender) || BURN.test(sender) || !hash || !TX.test(hash) || volume === null || volume <= 0) continue;
    if ((opening.get(hash)?.volume ?? 0) < volume) opening.set(hash, { block, sender, volume });
  }
  if (!opening.size) return unknownOpening();
  const blocks = new Map<number, { wallets: Set<string>; volume: number; tx: string }>();
  let volume = 0;
  for (const [hash, trade] of opening) {
    const block = blocks.get(trade.block) ?? { wallets: new Set<string>(), volume: 0, tx: hash };
    block.volume += trade.volume;
    block.wallets.add(trade.sender);
    blocks.set(trade.block, block);
    volume += trade.volume;
  }
  const cluster = [...blocks.entries()].filter(([, block]) => block.wallets.size >= 3 && block.volume >= 500)
    .sort((a, b) => b[1].volume - a[1].volume)[0];
  if (cluster && cluster[1].volume >= volume * 0.5) {
    const [blockNumber, block] = cluster;
    const explorer = network === 'bsc' ? 'https://bscscan.com/tx/' : 'https://robinhoodchain.blockscout.com/tx/';
    return {
      title: 'Opening buys clustered in one block', level: 'watch',
      detail: `${block.wallets.size} sending addresses bought ${usd.format(block.volume)} in block ${blockNumber}, ${pct.format(block.volume / volume)} of sampled opening buy volume.`,
      source: 'Sample transaction', url: explorer + block.tx,
    };
  }
  if (trades.length >= 300 && oldest > bond.createdAt) return unknownOpening();
  return { ...source, title: 'Opening-buy cluster', detail: `${opening.size} opening buy transactions sampled in this pool’s first minute.`, level: 'observed' };
}

const RISK_CACHE_SECONDS = 120;
const RISK_MAX_BYTES = 2_000_000;
type Fields = Record<string, unknown>;
type RiskRead = { checkedAt: number; data: Fields | null; status: RiskSource['status']; dataAsOf: string | null; retryAfterSeconds?: number };
const object = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
function stamp(value: unknown, at: number): number | null {
  const time = typeof value === 'string' ? (/^\d+(?:\.\d+)?$/.test(value) ? Number(value) : Date.parse(value) / 1000) : value;
  return typeof time === 'number' && Number.isFinite(time) && time > 0 && time <= at + 30 ? time : null;
}

/** Canonical addresses only: callers cannot turn the same-origin proxy into an arbitrary fetch. */
export function setupRiskTarget(network: unknown, mint: unknown, pool?: unknown, createdAt?: unknown, now = Date.now() / 1000): RiskTarget {
  if (network !== 'solana' && network !== 'bsc' && network !== 'robinhood') throw new Error('Choose a supported network.');
  const hasPool = pool !== undefined && pool !== null && pool !== '';
  if (network === 'solana') {
    if (!solanaAddress(mint) || (hasPool && (!solanaAddress(pool) || pool === mint))) throw new Error('Use an exact token and pool address.');
  } else if (typeof mint !== 'string' || !EVM.test(mint) || !hasPool || typeof pool !== 'string' || !EVM_POOL.test(pool) || lower(pool) === lower(mint)) {
    throw new Error('Use an exact token and pool address.');
  }
  const target: RiskTarget = { network, mint: network === 'solana' ? mint as string : (mint as string).toLowerCase() };
  if (hasPool) target.pool = network === 'solana' ? pool as string : (pool as string).toLowerCase();
  const opened = stamp(createdAt, now);
  if (network !== 'solana' && opened !== null && opened <= now) target.createdAt = opened;
  return target;
}

function source(name: string, url: string, read: RiskRead, now: number): RiskSource {
  // PumpData documents data_as_of / X-Data-As-Of as the indexed-data watermark.
  // RugCheck detectedAt (token discovery) and HTTP Date are not report observation times.
  const sourceAsOf = name === 'PumpData' ? stamp(read.data?.data_as_of ?? read.dataAsOf, Math.min(now, read.checkedAt)) : null;
  const reportAt = name === 'PumpData' ? stamp(read.data?.checked_at, Math.min(now, read.checkedAt)) : null;
  return { name, url, status: read.status, checkedAt: read.checkedAt, sourceAsOf, reportAt,
    freshness: sourceAsOf === null ? 'unknown' : now - sourceAsOf <= 180 && now - read.checkedAt <= 180 ? 'current' : 'historical',
    ...(read.retryAfterSeconds ? { retryAfterSeconds: read.retryAfterSeconds } : {}) };
}

function sourceCheck(value: RiskSource): RiskCheck | null {
  const messages: Partial<Record<RiskSource['status'], string>> = {
    'not-found': 'No report for this exact token was returned.',
    'key-required': 'The provider’s access allowance is unavailable for this check. No paid request was made.',
    'payment-required': 'The provider requires paid access for this response. No payment was made.',
    'rate-limited': `The provider is rate limited.${value.retryAfterSeconds ? ` Retry after ${value.retryAfterSeconds} seconds.` : ''}`,
    'unavailable': 'The provider did not return a usable response. Try again shortly.',
    'invalid-response': 'The report was malformed or did not match this exact token. Its values were excluded.',
  };
  const detail = messages[value.status] ?? (value.freshness !== 'current'
    ? value.sourceAsOf === null ? 'The provider did not supply a verified observation time. Current holder and liquidity figures are unverified.'
      : 'The provider’s indexed data is older than three minutes. Only dated historical opening evidence is used.' : null);
  return detail ? { ...unknown(value.name + (value.status === 'available' ? ' observation time' : ' unavailable'), detail),
    source: value.name, url: value.url } : null;
}

function openingEvidence(target: RiskTarget, read: RiskRead, observed: RiskSource, now: number): OpeningEvidence | null {
  const launch = object(read.data?.launch);
  if (read.status !== 'available' || read.data?.mint !== target.mint || launch.mint !== target.mint || launch.settling === true) return null;
  const createdAt = stamp(launch.created, now), fields = object(launch.bundle_at_creation);
  const buyers = num(fields.buyers_first_10s), supply = fraction(fields.supply_share);
  if (createdAt === null || createdAt + 10 > now || createdAt + 10 > read.checkedAt || observed.sourceAsOf === null || observed.sourceAsOf < createdAt + 10 ||
      buyers === null || !Number.isSafeInteger(buyers) || buyers < 0 || supply === null || (buyers === 0 && supply > 0)) return null;
  return { mint: target.mint, createdAt, buyersFirst10s: buyers, supplyShareAt10s: supply,
    sourceUrl: observed.url, checkedAt: read.checkedAt, sourceAsOf: observed.sourceAsOf };
}

async function readJson(response: Response): Promise<Fields> {
  if (Number(response.headers.get('Content-Length')) > RISK_MAX_BYTES || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Invalid report');
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > RISK_MAX_BYTES) { await reader.cancel(); throw new Error('Report exceeds limit'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const buffer = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.length; }
  const parsed = JSON.parse(new TextDecoder().decode(buffer));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid report');
  return parsed;
}

function waitFor<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    task.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

/** Bounded anonymous provider reads, reused by both the brief and the same-origin risk route. */
export function createSetupRiskLoader(options: { fetch?: typeof fetch; clock?: () => number; timeoutMs?: number } = {}) {
  const get = options.fetch ?? fetchPublicMarket, clock = options.clock ?? (() => Date.now() / 1000);
  const cache = new Map<string, RiskRead>(), pending = new Map<string, Promise<RiskRead>>();
  const cooldowns = new Map<string, { until: number; result: RiskRead }>();
  async function read(url: string, signal: AbortSignal): Promise<RiskRead> {
    signal.throwIfAborted();
    const now = clock(), cached = cache.get(url), origin = new URL(url).origin;
    const ttl = cached?.status === 'available' ? RISK_CACHE_SECONDS : 15;
    if (cached && cached.checkedAt <= now && now - cached.checkedAt < ttl) return cached;
    const blocked = cooldowns.get(origin);
    if (blocked && blocked.until > now) return { ...blocked.result, retryAfterSeconds: Math.ceil(blocked.until - now) };
    let task = pending.get(url);
    if (!task) {
      if (pending.size >= 12) return { checkedAt: now, data: null, dataAsOf: null, status: 'rate-limited', retryAfterSeconds: 5 };
      task = (async (): Promise<RiskRead> => {
        let status: RiskSource['status'] = 'unavailable', data: Fields | null = null, dataAsOf: string | null = null;
        let retry: number | undefined;
        try {
          const response = await get(url, { ...publicEvidence, signal: AbortSignal.timeout(options.timeoutMs ?? 9000) });
          if (response.ok && response.status < 300) {
            try { data = await readJson(response); status = 'available'; dataAsOf = response.headers.get('X-Data-As-Of'); }
            catch { status = 'invalid-response'; }
          } else {
            status = response.status === 401 || response.status === 403 ? 'key-required' : response.status === 402 ? 'payment-required'
              : response.status === 429 ? 'rate-limited' : response.status === 404 ? 'not-found' : 'unavailable';
            if (status === 'rate-limited' || status === 'key-required' || status === 'payment-required') {
              retry = Math.min(3600, retryAfterSeconds(response.headers.get('Retry-After'), clock() * 1000));
            }
            await response.body?.cancel().catch(() => {});
          }
        } catch { /* Failed provider access is surfaced below, never retried or paid automatically. */ }
        const result: RiskRead = { checkedAt: Math.floor(clock()), data, dataAsOf, status, ...(retry ? { retryAfterSeconds: retry } : {}) };
        if (retry) cooldowns.set(origin, { until: clock() + retry, result });
        cache.delete(url); cache.set(url, result);
        while (cache.size > 64) cache.delete(cache.keys().next().value!);
        return result;
      })().finally(() => pending.delete(url));
      pending.set(url, task); retainMarketTask(task);
    }
    return waitFor(task, signal);
  }
  return async (network: SetupNetwork, bond: RiskInput, signal: AbortSignal): Promise<SetupRisk> => {
    const target = setupRiskTarget(network, bond.mint, bond.pool, 'createdAt' in bond ? bond.createdAt : undefined, clock());
    signal.throwIfAborted();
    const sources: RiskSource[] = []; let checks: RiskCheck[]; let opening: OpeningEvidence | null = null;
    if (target.network === 'solana') {
      const [pumpRead, rugRead] = await Promise.all([
        read(`https://pumpdata.fun/check/${target.mint}.json`, signal),
        read(`https://api.rugcheck.xyz/v1/tokens/${target.mint}/report`, signal),
      ]);
      const pump = { ...pumpRead, data: pumpRead.data?.mint === target.mint && object(pumpRead.data?.launch).mint === target.mint ? pumpRead.data : null };
      const rug = { ...rugRead, data: rugRead.data?.mint === target.mint ? rugRead.data : null };
      const p = source('PumpData', pumpSource(target.mint).url, { ...pump, status: pump.status === 'available' && !pump.data ? 'invalid-response' : pump.status }, clock());
      const r = source('RugCheck', `https://rugcheck.xyz/tokens/${target.mint}`, { ...rug, status: rug.status === 'available' && !rug.data ? 'invalid-response' : rug.status }, clock());
      sources.push(p, r); opening = openingEvidence(target, pump, p, clock());
      const launch = object(pump.data?.launch);
      const boundedLaunch: PumpLaunch = { mint: target.mint, settling: launch.settling === true,
        ...(opening ? { bundle_at_creation: { buyers_first_10s: opening.buyersFirst10s, supply_share: opening.supplyShareAt10s } } : {}),
        ...(p.freshness === 'current' ? { insider_supply_share: launch.insider_supply_share,
          sold_together: launch.sold_together as PumpLaunch['sold_together'] } : {}) };
      // A dated launch buyout is historical; do not trust caller-supplied sameSecond flags in the proxy.
      if (opening && object(launch.curve_bought_at_launch).yes === true) boundedLaunch.curve_bought_at_launch = { yes: true };
      const rugData = rug.data as RugCheck | null;
      const boundedRug = rugData && { ...rugData, ...(r.freshness !== 'current' ? { markets: undefined, topHolders: undefined } : {}) };
      checks = [...solanaOpening({ mint: target.mint, pool: target.pool }, pump.data ? { mint: target.mint, launch: boundedLaunch } : null),
        ...solanaSecurity({ mint: target.mint, pool: target.pool }, boundedRug)];
    } else {
      const { mint, pool, createdAt } = target;
      const [security, trades] = await Promise.all([
        read(evmSecurityUrl(target.network, mint), signal),
        createdAt ? read(`https://api.geckoterminal.com/api/v2/networks/${target.network}/pools/${pool}/trades`, signal) : Promise.resolve(null),
      ]);
      const s = source('GoPlus report', evmSecurityUrl(target.network, mint), security, clock()); sources.push(s);
      const report = object(security.data?.result)[mint] as EvmSecurity | undefined;
      // The free response has no verified full-report watermark; current holder/LP quantities stay unknown.
      const boundedSecurity = report ? { ...report, holders: undefined, lp_holders: undefined } : undefined;
      if (trades) sources.push(source('GeckoTerminal', `https://www.geckoterminal.com/${target.network}/pools/${pool}`, trades, clock()));
      const timing = createdAt ? evmOpening(target.network, { mint, pool: pool!, createdAt }, trades?.data?.data as EvmTrade[] | undefined)
        : { ...unknown('Opening-buy cluster', 'A valid pool creation time was unavailable, so opening-trade timing could not be checked.'), source: 'GeckoTerminal', url: `https://www.geckoterminal.com/${target.network}/pools/${pool}` };
      checks = [timing, ...evmSecurity(target.network, { mint, pool: pool! }, security.data?.code === 1 ? boundedSecurity : undefined)];
    }
    signal.throwIfAborted();
    checks.push(...sources.flatMap(value => { const check = sourceCheck(value); return check ? [check] : []; }));
    return { checkedAt: Math.min(...sources.map(value => value.checkedAt)), target, opening, sources, checks };
  };
}

export const loadSetupRisk = createSetupRiskLoader();

/** Browsers use the app proxy so CORS and provider authentication failures are visible. */
export async function requestSetupRisk(network: SetupNetwork, bond: Setup, signal: AbortSignal): Promise<SetupRisk> {
  const target = setupRiskTarget(network, bond.mint, bond.pool, 'createdAt' in bond ? bond.createdAt : undefined);
  const params = new URLSearchParams({ network: target.network, mint: target.mint });
  if (target.pool) params.set('pool', target.pool);
  if (target.createdAt) params.set('createdAt', String(target.createdAt));
  const response = await fetch('/api/setup-risk?' + params, { credentials: 'same-origin', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  if (!response.ok) throw new Error('The risk check is unavailable. Try again shortly.');
  const report = await response.json() as SetupRisk;
  if (!report || report.target?.network !== target.network || report.target?.mint !== target.mint ||
      report.target?.pool !== target.pool || !Array.isArray(report.checks) || !Number.isFinite(report.checkedAt)) {
    throw new Error('The risk report did not match this token.');
  }
  return report;
}
