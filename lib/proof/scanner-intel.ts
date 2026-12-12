import { accountAgeLabel } from './cited-claim.mjs';
import { decode58 } from './core.mjs';
import type { KolActivityFeed, TokenEvidenceCoverage, TokenRowEvidence } from './token-row-evidence';

export type Deployer = {
  mint: string; wallet: string; prior: number | null; graduated: number | null; day: number | null; at: string | null;
};
export type Kol = {
  wallet: string; name: string; rank: number; source: string; coins: number | null; flow: number | null;
  hold: number | null; flips: number | null; label: string;
};
export type IntelBoard = {
  deployers: Deployer[]; kols: Kol[]; launchTime: string | null; kolTime: string | null;
  launchError: boolean; kolError: boolean; recordTime: string | null; recordsError: boolean;
  tokenEvidence?: Record<string, TokenRowEvidence>; tokenEvidenceCoverage?: TokenEvidenceCoverage;
  kolActivity?: KolActivityFeed;
};
export const walletId = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return false;
  try { return decode58(v).length === 32; } catch { return false; }
};
type CurrentKolLabel = { address: string; name: string; sourceUrl: string };
/** Expand only the current published directory snapshot, never the dated reference-label fallback. */
export function currentKolCohort(directory: unknown, now = Date.now()): CurrentKolLabel[] {
  const value = directory && typeof directory === 'object' ? directory as Record<string, unknown> : {};
  const collectedAt = typeof value.collectedAt === 'string' ? Date.parse(value.collectedAt) : NaN;
  if (value.status !== 'available' || !Number.isFinite(collectedAt) || collectedAt <= 0 ||
      collectedAt > now + 30_000 || now - collectedAt > 6 * 3600_000) return [];
  const leaders = Array.isArray(value.leaders) ? value.leaders : [];
  const records = Array.isArray(value.records) ? value.records.filter(row => row && typeof row === 'object' &&
    row.collectedAt === value.collectedAt && row.source === 'Kolscan' && row.directoryUrl === 'https://kolscan.io/leaderboard') : [];
  const result = new Map<string, CurrentKolLabel>();
  for (const row of [...leaders, ...records]) {
    if (!row || typeof row !== 'object' || !walletId(row.address) || typeof row.name !== 'string' ||
        row.sourceUrl !== 'https://kolscan.io/account/' + row.address) continue;
    const name = row.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 100);
    if (!name || result.has(row.address)) continue;
    result.set(row.address, { address: row.address, name, sourceUrl: row.sourceUrl });
    // The public trade-feed contract accepts at most 50 exact wallet addresses.
    if (result.size === 50) break;
  }
  return [...result.values()];
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const count = (v: unknown) => finite(v) && Number.isSafeInteger(v) && v >= 0 ? v : null;
const stamp = (v: unknown) => {
  const t = typeof v === 'string' ? Date.parse(v) : finite(v) ? v * 1000 : NaN;
  return Number.isFinite(t) && t > 0 && t <= Date.now() + 60000 ? new Date(t).toISOString() : null;
};
export function launchRows(body: {columns?: string[]; launches?: unknown[][]}): Deployer[] {
  if (!body || !Array.isArray(body.columns) || !Array.isArray(body.launches) ||
    body.columns.some(column => typeof column !== 'string') || new Set(body.columns).size !== body.columns.length ||
    !['mint','creator','deployer_launches_before'].every(k => body.columns!.includes(k))) throw Error('Launch feed format unavailable');
  const cols = body.columns;
  const byMint = new Map<string, Deployer>(), conflicts = new Set<string>();
  for (const row of body.launches) {
    if (!Array.isArray(row)) continue;
    const field = (k: string) => row[cols.indexOf(k)];
    const mint = field('mint'), wallet = field('creator');
    if (!walletId(mint) || !walletId(wallet) || conflicts.has(mint)) continue;
    const prior = count(field('deployer_launches_before')), grads = count(field('deployer_graduations_before'));
    const candidate = { mint, wallet, prior, graduated: grads !== null && prior !== null && grads <= prior ? grads : null,
      day: count(field('deployer_launches_last_day')), at: stamp(field('created')) };
    const previous = byMint.get(mint);
    if (previous && previous.wallet !== wallet) { byMint.delete(mint); conflicts.add(mint); }
    else if (!previous || (candidate.at ?? '') > (previous.at ?? '')) byMint.set(mint, candidate);
  }
  return [...byMint.values()].sort((a,b) => (b.at || '').localeCompare(a.at || ''));
}
export function exactDeployer(mint: string, report: any): Deployer | null {
  const launch = report?.launch, d = launch?.deployer;
  if (!walletId(mint) || report?.mint !== mint || launch?.mint !== mint || !walletId(d?.address) || launch.settling === true) return null;
  const launches = count(d.launches), prior = launches ? launches - 1 : null, grads = count(d.graduations);
  return { mint, wallet:d.address, prior, graduated:prior !== null && grads !== null && grads <= prior ? grads : null, day:count(d.launches_last_day), at:stamp(launch.created) };
}
export function kolRecord(leader: {address:string;name:string;sourceUrl:string}, rank: number, row: any): Kol {
  const flips = row?.recent?.flip_share, hold = row?.recent?.median_hold_s;
  const labels: Record<string,string> = { winner:'Winner', bot:'Bot activity', supply_seller:'Supply seller', net_loser:'Net loser', new:accountAgeLabel('newly-seen-in-sample').label, none:'Unclassified' };
  return { wallet:leader.address, name:leader.name, source:leader.sourceUrl, rank, coins:count(row?.coins),
    flow:finite(row?.pnl_sol) ? row.pnl_sol : null, hold:finite(hold) && hold >= 0 ? hold : null,
    flips:finite(flips) && flips >= 0 && flips <= 1 ? flips : null, label:labels[String(row?.class)] || 'Unrated' };
}
