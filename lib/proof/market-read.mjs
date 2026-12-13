/** Classify a DEX Screener token response without treating a failed read as an empty market. */
export function classifyDexList(payload, mint) {
  if (!Array.isArray(payload)) return { status: 'unavailable' };
  const pair = payload.filter(row => row?.baseToken?.address === mint)
    .sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0];
  return pair ? { status: 'ready', pair } : { status: 'missing' };
}
