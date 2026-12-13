const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Other Solana mints returned for this exact ticker. Null means the market search could not be checked. */
export async function otherMintsForTicker(mint: string, cashtag: string): Promise<string[] | null> {
  try {
    const response = await fetch('https://api.dexscreener.com/latest/dex/search?q=' + encodeURIComponent(cashtag.replace(/^\$/, '')),
      { signal: AbortSignal.timeout(4000), redirect: 'manual' });
    if (!response.ok) return null;
    const result = await response.json() as { pairs?: { chainId?: string; baseToken?: { address?: string; symbol?: string } }[] };
    if (!Array.isArray(result.pairs)) return null;
    const ticker = cashtag.replace(/^\$/, '').toUpperCase();
    return [...new Set(result.pairs.flatMap(pair =>
      pair.chainId === 'solana' && pair.baseToken?.symbol?.toUpperCase() === ticker && pair.baseToken.address &&
        pair.baseToken.address !== mint && MINT.test(pair.baseToken.address) ? [pair.baseToken.address] : []))].slice(0, 8);
  } catch { return null; }
}
