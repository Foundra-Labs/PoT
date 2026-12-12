/** Explicit coverage, never a probability of safety. */
export function evidenceCoverage(mint, holders, launch) {
  const sources = [mint, holders, launch];
  const verified = sources.filter(status => status === true).length;
  const pending = sources.some(status => status === null);
  return { verified, total: sources.length, label: pending ? 'Checking' : verified === 3 ? 'Full core coverage' : verified ? 'Partial coverage' : 'Unverified' };
}

export function buyerOutcomes(buyers, sold, decreased) {
  if (![buyers, sold, decreased].every(value => Number.isSafeInteger(value) && value >= 0) ||
      !buyers || sold + decreased > buyers) return [];
  return [
    { key:'sold', count:sold, label:'Later sell observed' },
    { key:'decreased', count:decreased, label:'Other balance decrease' },
    { key:'unseen', count:buyers - sold - decreased, label:'No exit observed in sample' },
  ];
}

export function holderPercent(title) {
  const match = /^Top \d+ token accounts hold (less than )?(\d+(?:\.\d+)?)% of mint supply$/.exec(title ?? '');
  if (!match) return null;
  const amount = Number(match[2]);
  return !match[1] && amount >= 0 && amount <= 100 ? amount : null;
}
