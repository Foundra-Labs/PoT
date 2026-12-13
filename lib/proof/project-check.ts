import type { Bond, PoolSetup, SetupNetwork } from './newly-bonded';
import { launchBuyout, type SetupRisk } from './setup-risk';

export type ProjectEvidence = {
  title: string;
  detail: string;
  level: 'observed' | 'watch' | 'avoid' | 'unknown';
  source?: string;
  url?: string;
};
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function evidenceUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {}
}

export function projectReview(bond: Bond | PoolSetup, network: SetupNetwork, fresh: boolean,
  risk: (SetupRisk & { saved?: boolean }) | undefined, now: number) {
  const market = bond.market;
  const pool = bond.pool;
  const source = bond.marketSource === 'GeckoTerminal' || network !== 'solana' ? 'GeckoTerminal' : 'DEX Screener';
  const url = pool ? (source === 'GeckoTerminal' ? 'https://www.geckoterminal.com/' + network + '/pools/' : 'https://dexscreener.com/' + network + '/') + encodeURIComponent(pool) : undefined;
  const marketEvidence: ProjectEvidence[] = [];
  if (!fresh) {
    marketEvidence.push({ title: 'Fresh market reading needed', detail: 'Saved or unavailable prices cannot establish current demand or exit conditions.', level: 'unknown' });
  } else {
    marketEvidence.push(nonnegative(market?.liquidity) ? {
      title: 'Pool liquidity', detail: usd.format(market.liquidity) + ' reported in this pool. Total pool value is not the cash available for your exit.',
      level: market.liquidity < 10_000 ? 'avoid' : 'observed', source, url,
    } : { title: 'Pool liquidity', detail: 'No usable liquidity value was returned.', level: 'unknown' });
    marketEvidence.push(nonnegative(market?.volume) ? {
      title: 'Recent activity', detail: usd.format(market.volume) + ' reported volume in the last five minutes. Volume alone does not establish independent demand.', level: 'observed', source, url,
    } : { title: 'Recent activity', detail: 'Five-minute trading volume is unavailable.', level: 'unknown' });
    if (nonnegative(market?.buys) && nonnegative(market?.sells)) {
      marketEvidence.push({ title: 'Buy and sell transactions',
        detail: market.buys + ' buys / ' + market.sells + ' sells in five minutes. These are transaction counts, not unique people or wallets.',
        level: market.sells === 0 && market.buys >= 10 ? 'watch' : 'observed', source, url });
    } else marketEvidence.push({ title: 'Buy and sell transactions', detail: 'Both transaction counts are needed to compare the recent activity.', level: 'unknown' });
    marketEvidence.push(nonnegative(market?.marketCap) ? {
      title: 'Reported market cap', detail: usd.format(market.marketCap) + '. This is the measure used for the $1M milestone.', level: 'observed', source, url,
    } : { title: 'Reported market cap', detail: 'Market cap is unavailable. FDV is not used as a substitute for the $1M milestone.', level: 'unknown' });
  }
  const riskFresh = !!risk && !risk.saved && Number.isFinite(risk.checkedAt) && risk.checkedAt <= now && now - risk.checkedAt <= 180;
  const riskEvidence: ProjectEvidence[] = [];
  const opening = network === 'solana' && !('createdAt' in bond) ? launchBuyout(bond) : undefined;
  if (opening) riskEvidence.push(opening);
  for (const check of risk?.checks ?? []) {
    if (!check || typeof check.title !== 'string' || typeof check.detail !== 'string' ||
      !['observed', 'watch', 'avoid', 'unknown'].includes(check.level)) continue;
    if (!riskFresh && check.level !== 'avoid') continue;
    if (opening?.title === check.title) continue;
    riskEvidence.push({ ...check, url: evidenceUrl(check.url),
      detail: check.detail + (!riskFresh ? ' Previously flagged; recheck to establish its current state.' : '') });
  }
  if (!riskFresh || !riskEvidence.length) riskEvidence.push({ title: 'Current wallet and contract checks',
    detail: 'Concentration, launch activity, authorities and pool controls still need a current risk check.', level: 'unknown' });
  const questions = [
    'Independent buyers: repeated wallets and manufactured activity are not ruled out by trade counts.',
    'Project promises: a listed website, repository or social account does not verify that its claims are delivered.',
    'Team and execution: identity, past launches, actual users and ongoing delivery have not been independently reviewed here.',
  ];
  const all = [...marketEvidence, ...riskEvidence];
  return {
    marketEvidence, riskEvidence, questions, riskFresh,
    concerns: all.filter(row => row.level === 'avoid' || row.level === 'watch'),
    observed: all.filter(row => row.level === 'observed'),
    unknown: all.filter(row => row.level === 'unknown').length + questions.length,
    critical: all.some(row => row.level === 'avoid'),
  };
}
