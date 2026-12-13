/** Browser-safe liquidity line. Kept out of the pool reader so the page does not load Solana libraries. */

export function shownPoolLiquidity(market) {
  if (!market) return null;
  const warnings = Array.isArray(market.vaultWarnings) ? market.vaultWarnings : [];
  const note = warnings.some(row => row?.status === 'drained') ? 'Drained'
    : warnings.some(row => row?.status === 'imbalanced') ? 'Imbalanced' : '';
  const observed = typeof market.vaultObservedAt === 'string' && Number.isFinite(Date.parse(market.vaultObservedAt))
    ? 'as of ' + market.vaultObservedAt.slice(11, 16) + ' UTC' : '';
  if (market.liquiditySource === 'vaults' && Number.isFinite(market.vaultLiquidityUsd)) {
    const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 }).format(market.vaultLiquidityUsd);
    return [amount, note, observed].filter(Boolean).join(' · ');
  }
  if (market.liquiditySource === 'warning') return [note || 'Imbalanced', observed].filter(Boolean).join(' · ');
  return null;
}
