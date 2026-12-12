// Volume / point-in-time liquidity is a screening heuristic, not proof of wash trading.
const rules = {
  m5: { review: 8, avoid: 15, minTrades: 100 },
  h1: { review: 20, avoid: 25, minTrades: 500 },
  h24: { review: 80, avoid: 150, minTrades: 3000 },
};
const finite = value => typeof value === 'number' && Number.isFinite(value);
const validCount = value => Number.isSafeInteger(value) && value >= 0;

/** Use the report time for a saved snapshot, or current time for a live selection. */
export function rankedAnomaly(row, window, now) {
  const rule = Object.hasOwn(rules, window) ? rules[window] : null;
  if (!rule || !row?.pool || !finite(now) || !finite(row.checkedAt) ||
      row.checkedAt <= 0 || now - row.checkedAt > 120 || row.checkedAt - now > 5 ||
      !finite(row.liquidity) || row.liquidity < 25_000) return null;
  const volume = row.volume?.[window];
  if (!finite(volume) || volume < 100_000) return null;
  const turnover = volume / row.liquidity;
  if (turnover < rule.review) return null;
  const { buys, sells } = row.txns?.[window] ?? {};
  const total = validCount(buys) && validCount(sells) && Number.isSafeInteger(buys + sells) ? buys + sells : 0;
  const smallerSide = total > 0 ? Math.min(buys, sells) / total : 0;
  const extreme = turnover >= rule.avoid && total >= rule.minTrades && smallerSide >= 0.35;
  const summary = `${turnover.toFixed(1)}× reported volume to sampled pool liquidity in this window.`;
  const reason = extreme
    ? `${summary} ${total.toLocaleString('en-US')} trades, with ${Math.round(smallerSide * 100)}% on the smaller side. This combination triggered an activity warning; it does not identify who traded or prove manipulation.`
    : `${summary} High turnover merits review, but it does not establish manipulation.`;
  return { level: extreme ? 'avoid' : 'review', reason, turnover, total, smallerSide };
}
