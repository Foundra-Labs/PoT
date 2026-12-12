import { decode58 } from './core.mjs';
import { retainMarketTask, retryAfterSeconds } from './gecko-transport.mjs';

/** Public, source-reported observations. A labelled trader is not a verified person or a current holder. */
export type TokenRowEvidence = {
  mint: string;
  launchpad?: { label: 'Pump.fun'; basis: 'launch-record' | 'trade-record'; sourceUrl: string; checkedAt: number; sourceAsOf: number | null };
  launch?: {
    createdAt: number; migratedAt: number | null; graduated: boolean | null;
    earlyBuyers: number | null; earlySupplyShare: number | null; earlyBuyShare: number | null;
    launchSlotBuyout: boolean | null; sourceUrl: string; checkedAt: number; sourceAsOf: number | null;
    queriedThrough?: number | null; earlySourceAsOf?: number | null;
  };
  kols?: { count: number; buyers: number; sellers: number; wallets: string[]; lastTradeAt: number;
    sourceUrl: string; checkedAt: number; sourceAsOf: number };
};
export type EvidenceCoverage = {
  status: 'available' | 'partial' | 'stale' | 'unavailable'; checkedAt: number | null;
  sourceAsOf: number | null; from: number | null; truncated: boolean; queriedThrough?: number | null;
};
export type TokenEvidenceCoverage = {
  launches: EvidenceCoverage;
  kols: EvidenceCoverage & { cohortSize: number; cohortAsOf: string | null; windowSeconds: 3600 };
};
export type TokenOpeningEvidence = {
  mint: string; createdAt: number; buyersFirst10s: number; supplyShareAt10s: number;
  sourceUrl: string; checkedAt: number; sourceAsOf: number;
};
export type TokenOpeningCoverage = {
  status: 'available' | 'settling' | 'awaiting-index' | 'unavailable' | 'stale' | 'invalid-response' |
    'not-found' | 'key-required' | 'payment-required' | 'rate-limited';
  detail: string; sourceUrl: string; checkedAt: number | null; sourceAsOf: number | null; reportAt: number | null;
};
export type KolActivityItem = {
  id: string; network: 'solana'; mint: string; wallet: string; kolName: string; kolSourceUrl: string;
  side: 'buy' | 'sell'; venue: 'curve' | 'pumpswap'; at: number;
  /** Source-reported SOL amount. USD stays unknown unless explicitly supplied; raw token units are not exposed. */
  sol: number; usd: number | null;
  signature: string | null; slot: number | null; transactionIndex: number | null; transactionUrl: string | null;
  sourceUrl: string; checkedAt: number; sourceAsOf: number;
};
export type KolActivityFeed = {
  items: KolActivityItem[];
  coverage: TokenEvidenceCoverage['kols'] & {
    limit: number; returned: number; omitted: number; identityMissing: number; duplicates: number;
  };
};
type KolActivityLabel = { address: string; name: string; sourceUrl: string };
type KolObservation = {
  mint: string; wallet: string; side: KolActivityItem['side']; venue: KolActivityItem['venue'];
  at: number; sol: number; raw: Fields;
};
export type PublicEvidenceSnapshot = { path: string; checkedAt: number; data: unknown };
type Fields = Record<string, unknown>;
const ORIGIN = 'https://pumpdata.fun';
export const TOKEN_EVIDENCE_MAX_AGE = 180;
const CACHE_SECONDS = 120;
const MAX_BYTES = 2_000_000;
const MAX_ROWS = 5000;
export const KOL_ACTIVITY_LIMIT = 100;
const record = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const count = (value: unknown): number | null => finite(value) && Number.isSafeInteger(value) && value >= 0 ? value : null;
const fraction = (value: unknown): number | null => finite(value) && value >= 0 && value <= 1 ? value : null;
const boolean = (value: unknown): boolean | null => typeof value === 'boolean' ? value : null;
const stamp = (value: unknown): number | null => {
  const time = typeof value === 'string' ? Date.parse(value) / 1000 : value;
  return finite(time) && time > 0 ? time : null;
};
const address = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  try { return decode58(value).length === 32; } catch { return false; }
};
const columns = (value: unknown): string[] | null => Array.isArray(value) && value.length <= 64 &&
  value.every(item => typeof item === 'string') && new Set(value).size === value.length ? value : null;
const current = (time: number | null, now: number) => time !== null && time <= now + 30 && now - time <= TOKEN_EVIDENCE_MAX_AGE;
const unavailable = (): EvidenceCoverage => ({ status: 'unavailable', checkedAt: null, sourceAsOf: null, from: null, truncated: false });

function transactionIdentity(row: Fields) {
  let signature: string | null = null;
  if (typeof row.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature) && !/^1+$/.test(row.signature)) {
    try { if (decode58(row.signature).length === 64) signature = row.signature; } catch {}
  }
  const slot = count(row.slot), index = count(row.idx);
  const locator = slot !== null && slot > 0 && index !== null ? `${slot}:${index}` : null;
  return { signature, locator };
}

function activityFeed(observations: KolObservation[], base: TokenEvidenceCoverage['kols'], labels: readonly KolActivityLabel[],
  sourceUrl: string, rejected: number): { feed: KolActivityFeed; sourceRowsOmitted: boolean; accepted: KolActivityItem[] } {
  // https://pumpdata.fun/openapi.json documents slot/idx on wallet trades; the Times
  // section of https://pumpdata.fun/llms.txt identifies them as a transaction locator.
  // A transaction can contain multiple swaps. Never sum conflicting rows or invent a signature.
  const signatureLocations = new Map<string, Set<string>>(), locationSignatures = new Map<string, Set<string>>();
  for (const { raw } of observations) {
    const { signature, locator } = transactionIdentity(raw);
    if (!signature || !locator) continue;
    const locations = signatureLocations.get(signature) ?? new Set<string>();
    locations.add(locator); signatureLocations.set(signature, locations);
    const signatures = locationSignatures.get(locator) ?? new Set<string>();
    signatures.add(signature); locationSignatures.set(locator, signatures);
  }
  const names = new Map(labels.filter(label => address(label.address)).map(label => [label.address, label]));
  const records = new Map<string, { item: KolActivityItem; economics: string }>(), conflicts = new Set<string>();
  let omitted = rejected, identityMissing = 0, duplicates = 0;
  for (const observation of observations) {
    let { signature, locator } = transactionIdentity(observation.raw);
    if (!signature && !locator) { identityMissing++; omitted++; continue; }
    if ((signature && (signatureLocations.get(signature)?.size ?? 0) > 1) ||
        (locator && (locationSignatures.get(locator)?.size ?? 0) > 1)) { omitted++; continue; }
    locator ??= signature ? signatureLocations.get(signature)?.values().next().value ?? null : null;
    signature ??= locator ? locationSignatures.get(locator)?.values().next().value ?? null : null;
    if ((signature && (signatureLocations.get(signature)?.size ?? 0) > 1) ||
        (locator && (locationSignatures.get(locator)?.size ?? 0) > 1)) { omitted++; continue; }
    const { mint, wallet, side, venue, at, sol, raw } = observation;
    const id = `pumpdata:solana:${locator ? 'slot:' + locator : 'signature:' + signature}:${wallet}:${mint}:${side}:${venue}`;
    if (conflicts.has(id)) { omitted++; continue; }
    const usd = finite(raw.usd) && raw.usd >= 0 ? raw.usd : null;
    const tokens = (typeof raw.tokens === 'string' && raw.tokens.length <= 128) || finite(raw.tokens) ? String(raw.tokens) : null;
    const economics = JSON.stringify([at, sol, usd, tokens]);
    const prior = records.get(id);
    if (prior) {
      if (prior.economics === economics) { duplicates++; continue; }
      records.delete(id); conflicts.add(id); omitted += 2; continue;
    }
    const label = names.get(wallet);
    const kolName = typeof label?.name === 'string' ? label.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 100) : '';
    const [slot, transactionIndex] = locator ? locator.split(':').map(Number) : [null, null];
    records.set(id, { economics, item: {
      id, network: 'solana', mint, wallet, kolName: kolName || wallet,
      kolSourceUrl: 'https://kolscan.io/account/' + wallet,
      side, venue, at, sol, usd, signature, slot, transactionIndex,
      transactionUrl: signature ? 'https://solscan.io/tx/' + signature : null,
      sourceUrl, checkedAt: base.checkedAt!, sourceAsOf: base.sourceAsOf!,
    } });
  }
  const ordered = [...records.values()].map(record => record.item).sort((a, b) => b.at - a.at ||
    (b.slot ?? 0) - (a.slot ?? 0) || (b.transactionIndex ?? 0) - (a.transactionIndex ?? 0) || a.id.localeCompare(b.id));
  // A presentation limit does not weaken the wallet counts computed from all usable
  // source rows. Invalid or ambiguous source observations do weaken completeness.
  const sourceRowsOmitted = omitted > 0;
  const truncated = base.truncated || ordered.length > KOL_ACTIVITY_LIMIT;
  omitted += Math.max(0, ordered.length - KOL_ACTIVITY_LIMIT);
  const items = ordered.slice(0, KOL_ACTIVITY_LIMIT);
  return { sourceRowsOmitted, accepted: ordered, feed: { items, coverage: { ...base,
    status: base.status === 'available' && (omitted > 0 || truncated) ? 'partial' : base.status,
    truncated, limit: KOL_ACTIVITY_LIMIT, returned: items.length, omitted, identityMissing, duplicates } } };
}

function coverage(snapshot: PublicEvidenceSnapshot | null, asOf: unknown, from: unknown, now: number): EvidenceCoverage {
  if (!snapshot) return unavailable();
  const checkedAt = stamp(snapshot.checkedAt), sourceAsOf = stamp(asOf), start = stamp(from);
  const validTimes = checkedAt !== null && sourceAsOf !== null && start !== null && start <= sourceAsOf &&
    checkedAt <= now + 30 && sourceAsOf <= now + 30 && sourceAsOf <= checkedAt + 30;
  return { status: !validTimes ? 'unavailable' : !current(checkedAt, now) || !current(sourceAsOf, now) ? 'stale' : 'available',
    checkedAt, sourceAsOf, from: start, truncated: false };
}

/** Reuse one exact-mint check for dated opening holdings. This is never a bundle-membership claim. */
export function exactOpeningEvidence(mint: string, snapshot: PublicEvidenceSnapshot | null, now = Date.now() / 1000): {
  opening: TokenOpeningEvidence | null; openingCoverage: TokenOpeningCoverage;
} {
  const data = record(snapshot?.data), launch = record(data.launch);
  const checkedAt = stamp(snapshot?.checkedAt), sourceAsOf = stamp(data.data_as_of), reportAt = stamp(data.checked_at);
  const result: { opening: TokenOpeningEvidence | null; openingCoverage: TokenOpeningCoverage } = { opening: null,
    openingCoverage: { status: 'unavailable', detail: 'Opening concentration could not be checked. No bundle membership has been established.',
      sourceUrl: ORIGIN + '/check/' + mint, checkedAt, sourceAsOf, reportAt } };
  const stop = (status: TokenOpeningCoverage['status'], detail: string) => {
    if (status === 'invalid-response') {
      result.openingCoverage.sourceAsOf = null; result.openingCoverage.reportAt = null;
      if (checkedAt === null || checkedAt > now + 30) result.openingCoverage.checkedAt = null;
    }
    result.openingCoverage.status = status; result.openingCoverage.detail = detail; return result;
  };
  if (!snapshot) return result;
  let request: URL;
  try { request = new URL(snapshot.path, ORIGIN); } catch { return stop('invalid-response', 'The opening record source could not be verified.'); }
  if (!address(mint) || request.origin !== ORIGIN || request.username || request.password || request.search || request.hash ||
      request.pathname !== '/check/' + mint + '.json' || data.mint !== mint || launch.mint !== mint) {
    return stop('invalid-response', 'The source record did not match this exact token. Its opening figures were excluded.');
  }
  if (checkedAt === null || checkedAt > now + 30) return stop('invalid-response', 'The opening record retrieval time was invalid.');
  if (!current(checkedAt, now)) return stop('stale', 'This opening check needs to be refreshed. Its earlier figures are not shown as a current check.');
  const createdAt = stamp(launch.created);
  if (createdAt === null || createdAt > now || createdAt > checkedAt ||
      (launch.settling != null && typeof launch.settling !== 'boolean')) {
    return stop('invalid-response', 'The source launch time or settling state was invalid. Opening figures were excluded.');
  }
  if (launch.settling === true || createdAt + 10 > Math.min(now, checkedAt)) {
    return stop('settling', 'The opening interval is still settling. Its first-ten-second holdings are not yet established.');
  }
  if (sourceAsOf === null || reportAt === null) {
    return stop('unavailable', 'The provider did not supply the source and report timestamps needed to verify opening holdings.');
  }
  if (sourceAsOf > now + 30 || sourceAsOf > checkedAt + 30 || reportAt > now + 30 || reportAt > checkedAt + 30 || sourceAsOf > reportAt + 30) {
    return stop('invalid-response', 'The provider timestamps were inconsistent. Opening figures were excluded.');
  }
  if (sourceAsOf < createdAt + 10) {
    return stop('awaiting-index', 'The provider’s indexed record has not reached the first ten seconds of this launch. Opening holdings may appear after its hourly fill.');
  }
  const fields = record(launch.bundle_at_creation), buyersFirst10s = count(fields.buyers_first_10s), supplyShareAt10s = fraction(fields.supply_share);
  if (buyersFirst10s === null || supplyShareAt10s === null) {
    return stop('unavailable', 'This exact-mint report does not contain complete first-ten-second holdings. Missing values remain unknown.');
  }
  if (buyersFirst10s === 0 && supplyShareAt10s > 0) {
    return stop('invalid-response', 'The source reported opening holdings without any opening buyers. The contradictory figures were excluded.');
  }
  result.opening = { mint, createdAt, buyersFirst10s, supplyShareAt10s, sourceUrl: result.openingCoverage.sourceUrl, checkedAt, sourceAsOf };
  return stop('available', 'Historical supply held at ten seconds, retrieved for this exact token. This does not prove transaction bundle membership.');
}

/** Bulk launch records attest to origin; trade venues, address suffixes and DEX names are not substituted for a launch record. */
export function launchTokenEvidence(snapshot: PublicEvidenceSnapshot | null, now = Date.now() / 1000) {
  const data = record(snapshot?.data);
  const checkedAt = stamp(snapshot?.checkedAt), from = stamp(data.since), through = stamp(data.to);
  const watermark = (value: unknown) => {
    const at = stamp(value);
    return at !== null && at <= now + 30 && checkedAt !== null && at <= checkedAt + 30 ? at : null;
  };
  const tableAt = watermark(data.tables_as_of), filledAt = watermark(data.recorder_filled_to);
  const sourceAsOf = tableAt === null ? filledAt : filledAt === null ? tableAt : Math.max(tableAt, filledAt);
  const result: { tokens: Record<string, TokenRowEvidence>; coverage: EvidenceCoverage } = {
    tokens: {}, coverage: { status: 'unavailable', checkedAt, sourceAsOf, from, queriedThrough: through, truncated: false },
  };
  if (checkedAt === null || from === null || through === null || from > through || checkedAt > now + 30 || through > checkedAt + 30 || through > now + 30) return result;
  if (!current(checkedAt, now)) { result.coverage.status = 'stale'; return result; }
  // `to` is the requested range end, not a source watermark. Exact historical launch facts can
  // remain useful when live-source completeness is unknown; they never make current KOL zeros safe.
  result.coverage.status = current(sourceAsOf, now) ? 'available' : 'partial';
  const names = columns(data.columns), rows = data.launches, checkNames = columns(data.check_columns), checks = data.checks;
  if (!names || !['mint', 'created', 'creator'].every(name => names.includes(name)) || !Array.isArray(rows)) {
    result.coverage.status = 'unavailable'; return result;
  }
  const at = through;
  let partial = result.coverage.status === 'partial' || data.more !== false || count(data.count) !== rows.length;
  result.coverage.truncated = data.more !== false || rows.length > MAX_ROWS;
  const checkRows = checkNames && Array.isArray(checks) && checks.length === rows.length ? checks : null;
  if (!checkRows) partial = true;
  const identities = new Map<string, string>(), conflicts = new Set<string>();
  rows.slice(0, MAX_ROWS).forEach((raw, index) => {
    if (!Array.isArray(raw) || raw.length !== names.length) { partial = true; return; }
    const field = (name: string) => raw[names.indexOf(name)];
    const mint = field('mint'), creator = field('creator'), createdAt = stamp(field('created'));
    if (!address(mint) || !address(creator) || createdAt === null || createdAt < result.coverage.from! || createdAt > at || createdAt > now + 30) {
      partial = true; return;
    }
    if (conflicts.has(mint)) return;
    const identity = `${creator}:${createdAt}`, prior = identities.get(mint);
    if (prior && prior !== identity) {
      delete result.tokens[mint]; conflicts.add(mint); partial = true; return;
    }
    identities.set(mint, identity);
    const rawCheck = checkRows?.[index];
    const hasCheck = Array.isArray(rawCheck) && rawCheck.length === checkNames!.length;
    const check = (name: string) => hasCheck ? rawCheck[checkNames!.indexOf(name)] : undefined;
    if (!hasCheck) partial = true;
    const migrated = stamp(field('migrated_at'));
    const migratedAt = migrated !== null && migrated >= createdAt && migrated <= at ? migrated : null;
    const rowSourceAt = field('source') === 'fill' ? filledAt : field('source') === 'tables' ? tableAt : null;
    const earlySourceAsOf = rowSourceAt !== null && rowSourceAt >= createdAt + 10 ? rowSourceAt : null;
    // These two historical fields describe holders at ten seconds, not a transaction bundle receipt.
    let earlyBuyers = count(field('buyers_first_10s')), earlySupplyShare = fraction(field('bundle_supply_share'));
    if (earlySourceAsOf === null || createdAt + 10 > at ||
        earlyBuyers === null || earlySupplyShare === null || (earlyBuyers === 0 && earlySupplyShare > 0)) {
      earlyBuyers = null; earlySupplyShare = null;
    }
    const sourceUrl = ORIGIN + '/check/' + mint;
    const launch: NonNullable<TokenRowEvidence['launch']> = { createdAt, migratedAt,
      graduated: migratedAt !== null ? true : boolean(check('graduated')),
      earlyBuyers, earlySupplyShare,
      // Live purchase share is not the same quantity as the settled early-holder supply share.
      earlyBuyShare: createdAt + 10 <= at ? fraction(check('early_buy_share')) : null,
      launchSlotBuyout: boolean(check('launch_slot_buyout')), sourceUrl, checkedAt,
      // Live check fields have no independent source watermark in this bulk schema.
      sourceAsOf: null, queriedThrough: through, earlySourceAsOf };
    const previous = result.tokens[mint]?.launch;
    if (previous && JSON.stringify(previous) !== JSON.stringify(launch)) {
      delete result.tokens[mint]; conflicts.add(mint); partial = true; return;
    }
    result.tokens[mint] = { mint, launchpad: { label: 'Pump.fun', basis: 'launch-record', sourceUrl, checkedAt,
      sourceAsOf: rowSourceAt !== null && rowSourceAt >= createdAt ? rowSourceAt : null }, launch };
  });
  if (partial || result.coverage.truncated) result.coverage.status = 'partial';
  return result;
}

/** One bounded page of actual trades by a named sample of published wallet labels. Absence is not a holder count. */
export function kolTokenEvidence(snapshot: PublicEvidenceSnapshot | null, cohort: string[], cohortAsOf: string | null,
  now = Date.now() / 1000, labels: readonly KolActivityLabel[] = []) {
  const wallets = [...new Set(cohort.filter(address))].slice(0, 50), labelsAt = stamp(cohortAsOf);
  const data = record(snapshot?.data), base = coverage(snapshot, data.as_of, data.since, now);
  const result: { tokens: Record<string, TokenRowEvidence>; coverage: TokenEvidenceCoverage['kols'] } = {
    tokens: {}, coverage: { ...base, cohortSize: wallets.length, cohortAsOf, windowSeconds: 3600 },
  };
  const observations: KolObservation[] = [];
  let sourceUrl = ORIGIN + '/trades/since.json', rejected = 0;
  const finish = () => {
    const activity = activityFeed(observations, result.coverage, labels, sourceUrl, rejected);
    if (result.coverage.status === 'available' && activity.sourceRowsOmitted) result.coverage.status = 'partial';
    // Token badges and detailed activity must agree about which observations are usable.
    // Count all accepted identities before the presentation cap, never ambiguous raw rows.
    const grouped = new Map<string, { buys: Set<string>; sells: Set<string>; last: number; curve: boolean }>();
    for (const item of activity.accepted) {
      const group = grouped.get(item.mint) ?? { buys: new Set<string>(), sells: new Set<string>(), last: item.at, curve: false };
      (item.side === 'buy' ? group.buys : group.sells).add(item.wallet);
      group.last = Math.max(group.last, item.at); group.curve ||= item.venue === 'curve'; grouped.set(item.mint, group);
    }
    for (const [mint, group] of grouped) {
      const matched = [...new Set([...group.buys, ...group.sells])].sort();
      result.tokens[mint] = { mint,
        ...(group.curve ? { launchpad: { label: 'Pump.fun' as const, basis: 'trade-record' as const,
          sourceUrl: ORIGIN + '/check/' + mint, checkedAt: base.checkedAt!, sourceAsOf: base.sourceAsOf! } } : {}),
        kols: { count: matched.length, buyers: group.buys.size, sellers: group.sells.size, wallets: matched,
          lastTradeAt: group.last, sourceUrl, checkedAt: base.checkedAt!, sourceAsOf: base.sourceAsOf! } };
    }
    return { ...result, activity: activity.feed };
  };
  if (!wallets.length || labelsAt === null || labelsAt > now + 30 || now - labelsAt > 6 * 3600) {
    result.coverage.status = 'unavailable'; return finish();
  }
  if (base.status !== 'available' || !snapshot) return finish();
  const expected = new Set(wallets), reported = Array.isArray(data.wallets) ? data.wallets : [];
  const from = base.from!, at = base.sourceAsOf!;
  let request: URL;
  try { request = new URL(snapshot.path, ORIGIN); } catch { result.coverage.status = 'unavailable'; return finish(); }
  const requestedSince = Number(request.searchParams.get('since'));
  const requestedWallets = request.searchParams.get('wallets')?.split(',') ?? [];
  if (request.origin !== ORIGIN || request.pathname !== '/trades/since.json' ||
      !Number.isSafeInteger(requestedSince) || requestedSince !== from || at - from < 3500 || at - from > 3780 ||
      reported.length !== expected.size || new Set(reported).size !== expected.size || reported.some(wallet => !expected.has(wallet)) ||
      requestedWallets.length !== expected.size || new Set(requestedWallets).size !== expected.size || requestedWallets.some(wallet => !expected.has(wallet)) ||
      data.min_sol !== 0 || !Array.isArray(data.trades)) {
    result.coverage.status = 'unavailable'; return finish();
  }
  sourceUrl = request.href;
  const rows = data.trades, keptSince = stamp(data.kept_since);
  const windowFrom = at - 3600;
  let partial = data.more !== false || data.complete === false || count(data.count) !== rows.length || keptSince === null || keptSince > windowFrom || from > windowFrom;
  result.coverage.truncated = data.more !== false || rows.length > MAX_ROWS || (keptSince !== null && keptSince > windowFrom) || from > windowFrom;
  rejected = Math.max(0, rows.length - MAX_ROWS);
  for (const raw of rows.slice(0, MAX_ROWS)) {
    const row = record(raw), mint = row.mint, wallet = row.wallet, ts = stamp(row.ts);
    if (!address(mint) || !address(wallet) || !expected.has(wallet) || ts === null || ts < from || ts > at || ts > now + 30 ||
        (row.side !== 'buy' && row.side !== 'sell') || (row.venue !== 'curve' && row.venue !== 'pumpswap') || !finite(row.sol) || row.sol <= 0) {
      partial = true; rejected++; continue;
    }
    // Query/cache timing may include a few older rows. Count only the exact source's trailing hour.
    if (ts < windowFrom) continue;
    observations.push({ mint, wallet, side: row.side, venue: row.venue, at: ts, sol: row.sol, raw: row });
  }
  if (partial || result.coverage.truncated) result.coverage.status = 'partial';
  return finish();
}

export function combineTokenEvidence(launches: ReturnType<typeof launchTokenEvidence>, kols: ReturnType<typeof kolTokenEvidence>) {
  const tokenEvidence: Record<string, TokenRowEvidence> = { ...kols.tokens };
  for (const [mint, launch] of Object.entries(launches.tokens)) tokenEvidence[mint] = { ...tokenEvidence[mint], ...launch };
  return { tokenEvidence, tokenEvidenceCoverage: { launches: launches.coverage, kols: kols.coverage } satisfies TokenEvidenceCoverage,
    kolActivity: kols.activity };
}

type CacheOptions = { fetch?: typeof fetch; clock?: () => number;
  readState?: (key: string) => Promise<unknown>; writeState?: (key: string, snapshot: PublicEvidenceSnapshot) => Promise<unknown> };

/** Only two free public bulk routes. No credentials, paid paths, automatic pagination, or per-token work. */
export function createPublicEvidenceReader(options: CacheOptions = {}) {
  const get = options.fetch ?? ((input, init) => fetch(input, init)), clock = options.clock ?? Date.now;
  const memory = new Map<string, PublicEvidenceSnapshot>();
  const pending = new Map<string, { identity: string; task: Promise<PublicEvidenceSnapshot> }>();
  const failures = new Map<string, number>();
  const fingerprint = (path: string) => {
    const url = new URL(path, ORIGIN);
    if (url.origin !== ORIGIN || url.username || url.password || url.hash ||
        !['/launches/since.json', '/trades/since.json'].includes(url.pathname)) throw Error('Unsupported public evidence route');
    if (url.pathname === '/trades/since.json') url.searchParams.delete('since');
    url.searchParams.sort(); return url.href;
  };
  const saveMemory = (key: string, snapshot: PublicEvidenceSnapshot) => {
    memory.delete(key); memory.set(key, snapshot);
    if (memory.size > 16) memory.delete(memory.keys().next().value!);
  };
  return async (key: string, path: string): Promise<PublicEvidenceSnapshot> => {
    const identity = fingerprint(path);
    const valid = (candidate: unknown): candidate is PublicEvidenceSnapshot => {
      const value = record(candidate), at = stamp(value.checkedAt);
      if (at === null || at > clock() / 1000 || clock() / 1000 - at >= CACHE_SECONDS || typeof value.path !== 'string' || !value.data) return false;
      try { return fingerprint(value.path) === identity; } catch { return false; }
    };
    const cached = memory.get(key);
    if (valid(cached)) return cached;
    if ((failures.get(key) ?? 0) > clock()) throw Error('Public evidence is temporarily unavailable');
    const shared = pending.get(key);
    if (shared) {
      if (shared.identity !== identity) throw Error('Public evidence cache identity mismatch');
      return shared.task;
    }
    if (pending.size >= 8) throw Error('Public evidence is busy');
    const task = (async () => {
      try {
        const saved = await options.readState?.(key);
        if (valid(saved)) { saveMemory(key, saved); return saved; }
      } catch { /* Public reads remain available when optional caching is unavailable. */ }
      let retrySeconds = 30;
      try {
        const response = await get(new URL(path, ORIGIN).href, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'manual',
          headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5500) });
        if (!response.ok || response.status >= 300) {
          if (response.status === 429 || response.status === 402) retrySeconds = Math.min(86400, retryAfterSeconds(response.headers.get('Retry-After'), clock()));
          await response.body?.cancel().catch(() => {}); throw Error('Public evidence source unavailable');
        }
        if (!response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
          await response.body?.cancel().catch(() => {}); throw Error('Public evidence response is too large');
        }
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let text = '', bytes = 0;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > MAX_BYTES) { await reader.cancel(); throw Error('Public evidence response is too large'); }
            text += decoder.decode(value, { stream: true });
          }
          text += decoder.decode();
        } finally { reader.releaseLock(); }
        const snapshot = { path, checkedAt: Math.floor(clock() / 1000), data: JSON.parse(text) as unknown };
        saveMemory(key, snapshot); failures.delete(key);
        try { await options.writeState?.(key, snapshot); } catch { /* Retain the bounded in-memory cache. */ }
        return snapshot;
      } catch (error) {
        failures.set(key, clock() + retrySeconds * 1000);
        if (failures.size > 16) failures.delete(failures.keys().next().value!);
        throw error;
      }
    })().finally(() => pending.delete(key));
    pending.set(key, { identity, task }); retainMarketTask(task);
    return task;
  };
}
