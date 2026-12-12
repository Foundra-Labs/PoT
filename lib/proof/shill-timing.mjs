const week = 7 * 86_400;

function duration(seconds) {
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  const spareSeconds = seconds % 60;
  if (minutes < 60) return spareSeconds ? minutes + 'm ' + spareSeconds + 's' : minutes + 'm';
  const hours = Math.floor(minutes / 60);
  const spareMinutes = minutes % 60;
  return spareMinutes ? hours + 'h ' + spareMinutes + 'm' : hours + 'h';
}

function sampledBuys(buyers) {
  return (Array.isArray(buyers) ? buyers : []).flatMap(row => {
    const at = Date.parse(row?.buy?.time ?? '');
    if (!Number.isFinite(at) || typeof row.wallet !== 'string' || typeof row.buy?.signature !== 'string') return [];
    return [{ wallet: row.wallet, signature: row.buy.signature, at }];
  }).sort((left, right) => left.at - right.at);
}

/**
 * Compare one post timestamp with sampled opening buys.
 * Returns null when either clock is missing. The line uses only that difference.
 */
export function shillTiming(post, buyers) {
  const posted = Date.parse(post?.createdAt ?? '');
  const buys = sampledBuys(buyers);
  if (!Number.isFinite(posted) || !buys.length || typeof post?.url !== 'string') return null;
  const before = buys.filter(row => row.at <= posted);
  const anchor = before.length ? before : [buys[0]];
  const seconds = Math.round((before.length ? posted - before[0].at : buys[0].at - posted) / 1000);
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > week) return null;
  const shown = anchor.slice(0, 8).map(row => ({
    wallet: row.wallet,
    href: 'https://solscan.io/tx/' + row.signature,
  }));
  const count = before.length ? before.length : 1;
  const line = before.length
    ? 'posted ' + duration(seconds) + ' after these ' + count + (count === 1 ? ' wallet' : ' wallets') + ' bought'
    : 'posted ' + duration(seconds) + ' before the first sampled buy';
  return { line, postUrl: post.url, buys: shown };
}
