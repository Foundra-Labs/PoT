import type { Bond, SetupNetwork } from '@/lib/proof/newly-bonded';
import type { ScannerToken } from '@/lib/proof/token-scanner';
import type { TokenEvidenceCoverage, TokenRowEvidence } from '@/lib/proof/token-row-evidence';

export type SourceCategory = 'all' | 'new' | 'trending';
export type RowFact = { value: string; detail: string; sourceUrl?: string; tone?: 'positive' | 'muted' | 'caution' };
type OpeningEvidence = {
  mint: string; createdAt: number; buyersFirst10s: number | null; supplyShareAt10s: number | null;
  sourceUrl: string; checkedAt: number; sourceAsOf: number | null;
};
export const tokenSourceMatches = (token: Pick<ScannerToken, 'sources'>, category: SourceCategory) =>
  category === 'all' || token.sources.some(source => new RegExp('^' + category + '-\\d+$').test(source));

const observed = (time: number | null | undefined) => typeof time === 'number' && Number.isFinite(time) && time > 0
  ? new Date(time * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : 'time unavailable';
const fresh = (at: number | null | undefined, now: number) => typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= now + 30 && now - at <= 180;
const historical = (at: number | null | undefined, now: number) => typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= now + 30;
const receipt = (checkedAt: number | null | undefined, sourceAsOf: number | null | undefined, now: number, historicalSource = false) =>
  fresh(checkedAt, now) && (historicalSource ? historical(sourceAsOf, now) : fresh(sourceAsOf, now)) && sourceAsOf! <= checkedAt! + 30;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const provenance = (sourceAsOf: number | null | undefined, checkedAt: number | null | undefined) =>
  `${sourceAsOf ? `Source as of ${observed(sourceAsOf)}` : 'Source observation time unavailable'}; checked ${observed(checkedAt)}.`;
const sourceLink = (value: string | undefined) => {
  try { const url = new URL(value || ''); return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
};
const share = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
  ? (value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : null;

/** Row facts come from exact mint evidence. A trading venue never establishes a launchpad. */
export function tokenRowFacts({ network, mint, evidence, coverage, bond, bondCheckedAt, bondSourceAsOf, opening, now }: {
  network: SetupNetwork; mint: string; evidence?: TokenRowEvidence; coverage?: TokenEvidenceCoverage;
  bond?: Pick<Bond, 'mint' | 'bondedAt' | 'migratedAt' | 'eventOrigin'>;
  bondCheckedAt?: number; bondSourceAsOf?: number | null; opening?: OpeningEvidence | null; now: number;
}): { launchpad: RowFact; kols: RowFact; bundle: RowFact; bonded: RowFact } {
  const row = network === 'solana' && evidence?.mint === mint ? evidence : undefined;
  const launch = fresh(row?.launch?.checkedAt, now) ? row?.launch : undefined;
  const exactBond = network === 'solana' && bond?.mint === mint ? bond : undefined;
  const origin = exactBond?.eventOrigin;
  const eventUrl = sourceLink(origin?.sourceUrl);
  const eventSource = eventUrl ? new URL(eventUrl) : undefined;
  const originTime = origin?.kind === 'graduation' ? exactBond?.bondedAt : origin?.kind === 'migration' ? exactBond?.migratedAt : undefined;
  const validOrigin = origin?.network === 'solana' && origin.mint === mint && origin.launchpad === 'Pump.fun' &&
    origin.provider === 'PumpData' && origin.eventAt === originTime && historical(origin.eventAt, now) &&
    receipt(origin.checkedAt, origin.sourceAsOf, now, true) && origin.eventAt <= origin.checkedAt &&
    origin.eventAt <= origin.sourceAsOf! + 30 &&
    eventSource?.origin === 'https://pumpdata.fun' && eventSource.pathname === '/events/since.json';
  const sourceLaunchpad = row?.launchpad;
  const validLaunchpad = sourceLaunchpad?.label === 'Pump.fun' &&
    ['launch-record', 'trade-record'].includes(sourceLaunchpad.basis) &&
    receipt(sourceLaunchpad.checkedAt, sourceLaunchpad.sourceAsOf, now, sourceLaunchpad.basis === 'launch-record');
  const launchpad: RowFact = validLaunchpad ? {
    value: sourceLaunchpad.label,
    detail: `${sourceLaunchpad.basis === 'launch-record' ? 'Exact token launch record' : 'Exact token trade record on the covered launch venue'}. ${provenance(sourceLaunchpad.sourceAsOf, sourceLaunchpad.checkedAt)}`,
    sourceUrl: sourceLink(sourceLaunchpad.sourceUrl),
  } : validOrigin ? {
    value: 'Pump.fun',
    detail: `Exact token ${origin.kind} event reported by PumpData, observed ${observed(origin.eventAt)}. ${provenance(origin.sourceAsOf, origin.checkedAt)}`,
    sourceUrl: eventUrl,
  } : { value: 'Unknown', detail: 'No exact token launchpad evidence is available. The selected DEX is shown separately.' };

  const cohort = network === 'solana' ? coverage?.kols : undefined;
  const current = !!cohort && (cohort.status === 'available' || cohort.status === 'partial') &&
    receipt(cohort.checkedAt, cohort.sourceAsOf, now) && count(cohort.cohortSize) && cohort.cohortSize > 0 &&
    historical(cohort.from, now) && cohort.from! <= cohort.sourceAsOf! && cohort.windowSeconds === 3600;
  const kolRow = row?.kols;
  const validCount = kolRow && count(kolRow.count) && kolRow.count > 0 && kolRow.count <= (cohort?.cohortSize ?? 0) &&
    count(kolRow.buyers) && count(kolRow.sellers) && kolRow.buyers <= kolRow.count && kolRow.sellers <= kolRow.count &&
    kolRow.buyers + kolRow.sellers >= kolRow.count &&
    receipt(kolRow.checkedAt, kolRow.sourceAsOf, now) && kolRow.sourceAsOf === cohort?.sourceAsOf && kolRow.checkedAt === cohort?.checkedAt &&
    historical(kolRow.lastTradeAt, now) && kolRow.lastTradeAt <= kolRow.sourceAsOf && kolRow.lastTradeAt >= kolRow.sourceAsOf - 3600;
  let kols: RowFact = { value: 'Unknown', detail: 'Recent trading by the labelled KOL cohort is unavailable. This is a trading count, not a count of current holders.' };
  if (current && validCount) {
    kols = {
      value: `${cohort.status === 'partial' ? '≥' : ''}${kolRow.count} traded`,
      detail: `${kolRow.count} distinct labelled wallets traded this token in the last hour on the covered venues. ${kolRow.buyers} buyers; ${kolRow.sellers} sellers. Sample: ${cohort.cohortSize} labelled wallets; ${cohort.status === 'partial' ? 'partial coverage' : 'complete covered feed'}. Source as of ${observed(kolRow.sourceAsOf)}. This does not establish current holdings.`,
      sourceUrl: sourceLink(kolRow.sourceUrl),
    };
  } else if (current && cohort.status === 'available' && !cohort.truncated && cohort.from! <= cohort.sourceAsOf! - 3600 && !kolRow) {
    kols = { value: '0 traded', detail: `No trades by the ${cohort.cohortSize} sampled labelled wallets were observed for this token on the covered venues in the hour ending ${observed(cohort.sourceAsOf)}. Other wallets and venues are not covered. This does not establish current holdings.` };
  } else if (cohort && (!current || cohort.status === 'stale')) {
    kols = { value: 'Unknown', detail: `KOL trading coverage is ${cohort.status === 'unavailable' ? 'unavailable' : 'out of date'}. Last source timestamp: ${observed(cohort.sourceAsOf)}. Refresh to obtain a current last-hour count.` };
  }

  // Opening holdings are immutable historical facts, but only a fresh retrieval with
  // a real source watermark covering the full first ten seconds can display them here.
  const earlyAt = launch?.earlySourceAsOf ?? launch?.sourceAsOf;
  const validEarly = launch && receipt(launch.checkedAt, earlyAt, now, true) && historical(launch.createdAt, now) &&
    launch.createdAt + 10 <= Math.min(now, launch.checkedAt) && earlyAt! >= launch.createdAt + 10 &&
    count(launch.earlyBuyers) && (launch.earlyBuyers > 0 || launch.earlySupplyShare === 0);
  const validOpening = network === 'solana' && opening?.mint === mint &&
    receipt(opening.checkedAt, opening.sourceAsOf, now, true) && historical(opening.createdAt, now) &&
    opening.createdAt + 10 <= Math.min(now, opening.checkedAt) && opening.sourceAsOf! >= opening.createdAt + 10 &&
    count(opening.buyersFirst10s) && (opening.buyersFirst10s > 0 || opening.supplyShareAt10s === 0);
  const held = validEarly && share(launch.earlySupplyShare) !== null ? {
    share: share(launch.earlySupplyShare)!, buyers: launch.earlyBuyers, sourceAsOf: earlyAt, checkedAt: launch.checkedAt, sourceUrl: launch.sourceUrl,
  } : validOpening && share(opening.supplyShareAt10s) !== null ? {
    share: share(opening.supplyShareAt10s)!, buyers: opening.buyersFirst10s, sourceAsOf: opening.sourceAsOf, checkedAt: opening.checkedAt, sourceUrl: opening.sourceUrl,
  } : undefined;
  const purchases = launch && receipt(launch.checkedAt, launch.sourceAsOf, now) ? share(launch.earlyBuyShare) : null;
  const bundle: RowFact = held ? {
    value: `${held.share} early`,
    detail: `${held.share} of supply held at the first 10 seconds${held.buyers == null ? '' : `; ${held.buyers} early buyers`}. Early concentration is a risk signal; bundle membership is unproven. ${provenance(held.sourceAsOf, held.checkedAt)}`,
    sourceUrl: sourceLink(held.sourceUrl), tone: 'caution',
  } : purchases !== null ? {
    value: `${purchases} bought`,
    detail: `${purchases} of supply bought in the reported opening window. This is purchase volume, not retained ownership or proof of bundle membership. ${provenance(launch?.sourceAsOf, launch?.checkedAt)}`,
    sourceUrl: sourceLink(launch?.sourceUrl), tone: 'caution',
  } : { value: 'Unknown', detail: 'Bundle membership has not been established. A fresh check with a valid source timestamp is needed for opening concentration evidence.' };

  const validBond = validOrigin || receipt(bondCheckedAt, bondSourceAsOf, now);
  const datedLaunch = launch && receipt(launch.checkedAt, launch.sourceAsOf, now, true);
  const migratedAt = validBond && historical(exactBond?.migratedAt, now) ? exactBond!.migratedAt : datedLaunch ? launch.migratedAt : undefined;
  const bondedAt = validBond && historical(exactBond?.bondedAt, now) ? exactBond!.bondedAt : undefined;
  const currentGraduation = launch && receipt(launch.checkedAt, launch.sourceAsOf, now);
  const bonded: RowFact = historical(migratedAt, now) ? {
    value: 'Migrated', detail: `Migration observed ${observed(migratedAt)}. Historical progress does not establish current liquidity or safety.`,
    sourceUrl: sourceLink(launch?.sourceUrl), tone: 'positive',
  } : bondedAt || (currentGraduation && launch.graduated === true) ? {
    value: 'Bonded', detail: `Bonding completion was observed${bondedAt ? ' ' + observed(bondedAt) : '; source as of ' + observed(launch?.sourceAsOf)}. A migration has not been confirmed in this evidence.`,
    sourceUrl: sourceLink(launch?.sourceUrl), tone: 'positive',
  } : currentGraduation && launch.graduated === false ? {
    value: 'Not observed', detail: `Graduation was not observed in the launch record as of ${observed(launch.sourceAsOf)}. This historical snapshot may have changed.`,
    sourceUrl: sourceLink(launch.sourceUrl),
  } : { value: 'Unknown', detail: 'No explicit bonding or migration event is available. A pool address or DEX name does not prove bonding status.' };
  return { launchpad, kols, bundle, bonded };
}
