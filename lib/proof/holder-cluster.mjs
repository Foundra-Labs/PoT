/**
 * Near-equal balances in one on-chain largest-account sample.
 * One entity splitting its supply often leaves three or more wallets in a
 * tight band. 1% relative is tight enough that unrelated holder sizes do
 * not line up, and wide enough for rounding on the same split. A pair is
 * not a cluster. Combined supply over 10% is large enough to matter on
 * its own, so that cluster is a concern; a smaller one is only a watch.
 * No cluster produces no fact, so this check never clears a token.
 */
export const CLUSTER_MIN_HOLDERS = 3;
export const CLUSTER_RELATIVE_BAND = 0.01;
export const CLUSTER_CONCERN_SUPPLY_SHARE = 0.10;

const SCALE = 10000n;
const BAND_UNITS = BigInt(Math.round(CLUSTER_RELATIVE_BAND * Number(SCALE)));
const CONCERN_UNITS = BigInt(Math.round(CLUSTER_CONCERN_SUPPLY_SHARE * Number(SCALE)));
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Same incinerator account the supply read classifies as burn. */
const BURN_ADDRESS = '1nc1nerator11111111111111111111111111111111';
/** Types the existing owner and holder-map classifiers already assign. */
const EXCLUDED_TYPES = new Set(['vault', 'pda', 'exchange', 'burn']);

export function holderAccountHref(address) {
  return ADDRESS.test(address) ? 'https://solscan.io/account/' + address : null;
}

/** Same clock as the wallet briefing: `checkedAt.slice(11, 16) + ' UTC'`. */
export function clusterAsOfLabel(iso) {
  if (typeof iso !== 'string' || iso.length < 16 || !Number.isFinite(Date.parse(iso))) return null;
  return iso.slice(11, 16) + ' UTC';
}

/**
 * Program, LP, and burn rows, plus a type the existing classifier already set.
 * An unverified row is left out of the cluster. A name that only looks like
 * an exchange is not, unless that classifier marked the type.
 */
export function holderIsExcluded(row) {
  if (!row || typeof row !== 'object') return true;
  if (row.type === 'unverified') return true;
  if (row.excluded === true || row.programOwned === true) return true;
  if (EXCLUDED_TYPES.has(row.type) || row.label === 'burn') return true;
  if (row.owner === BURN_ADDRESS || row.address === BURN_ADDRESS) return true;
  return false;
}

function withinBand(low, high) {
  if (low <= 0n || high < low) return false;
  return (high - low) * SCALE <= low * BAND_UNITS;
}

function formatSupplyShare(amount, supply) {
  if (amount <= 0n || amount > supply) return null;
  const hundredths = amount * SCALE / supply;
  if (hundredths === 0n) return 'less than 0.01%';
  return String(hundredths / 100n) + '.' + String(hundredths % 100n).padStart(2, '0') + '%';
}

function bandText() {
  const pct = CLUSTER_RELATIVE_BAND * 100;
  return (Number.isInteger(pct) ? String(pct) : pct.toFixed(2)) + '%';
}

function largestBand(rows) {
  const sorted = [...rows].sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : a.address.localeCompare(b.address)));
  let best = null;
  for (let start = 0; start < sorted.length; start += 1) {
    for (let end = start + CLUSTER_MIN_HOLDERS - 1; end < sorted.length; end += 1) {
      if (!withinBand(sorted[start].amount, sorted[end].amount)) break;
      const members = sorted.slice(start, end + 1);
      const amount = members.reduce((sum, row) => sum + row.amount, 0n);
      const key = [...members].map(row => row.address).sort().join('\n');
      const closer = !best || amount > best.amount
        || (amount === best.amount && members.length > best.members.length)
        || (amount === best.amount && members.length === best.members.length && key < best.key);
      if (closer) best = { members, amount, key };
    }
  }
  if (!best) return null;
  best.members.sort((a, b) => (a.amount === b.amount ? a.address.localeCompare(b.address) : a.amount > b.amount ? -1 : 1));
  return best;
}

/**
 * On-chain sample only. `sampleSize` is the number of accounts in that read.
 * `asOf` is the clock time of the read. A missing slot or time emits nothing.
 * @param {Array<{ address?: string, amount?: bigint | string, excluded?: boolean, type?: string }>} rows
 * @param {{ supply: bigint | string, source: string, slot?: number | null, asOf?: string, sampleSize?: number, provenance: string }} context
 */
export function holderClusterFact(rows, { supply, source, slot = null, asOf, sampleSize, provenance } = {}) {
  if (typeof source !== 'string' || !source || typeof provenance !== 'string' || !provenance) return null;
  if (!Number.isSafeInteger(slot) || slot <= 0) return null;
  if (typeof asOf !== 'string' || !Number.isFinite(Date.parse(asOf))) return null;
  let whole;
  try { whole = BigInt(supply); } catch { return null; }
  if (whole <= 0n) return null;
  const list = Array.isArray(rows) ? rows : [];
  const size = Number.isSafeInteger(sampleSize) && sampleSize >= list.length ? sampleSize : list.length;
  const eligible = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || row.excluded === true || holderIsExcluded(row)) continue;
    if (seen.has(row.address)) return null;
    const href = holderAccountHref(row.address);
    let amount;
    try { amount = BigInt(row.amount); } catch { return null; }
    if (!href) return null;
    if (amount <= 0n) continue;
    seen.add(row.address);
    eligible.push({ address: row.address, amount, href });
  }
  const group = largestBand(eligible);
  if (!group || size < group.members.length) return null;
  const share = formatSupplyShare(group.amount, whole);
  if (!share) return null;
  const level = group.amount * SCALE > whole * CONCERN_UNITS ? 'concern' : 'watch';
  const links = group.members.map(row => row.href);
  const counted = group.members.length + ' of ' + size + ' sampled accounts hold ' + share;
  const clock = clusterAsOfLabel(asOf);
  if (!clock) return null;
  return {
    id: 'holder-cluster',
    alert: level === 'concern',
    level,
    title: counted + ' of supply in balances within ' + bandText() + ' of each other as of ' + clock,
    detail: counted + ' combined, as of ' + clock + '. ' + provenance,
    source,
    href: links[0],
    links,
    slot,
    asOf,
  };
}
