/** 24h and 1h OHLCV together, bounded. Prefer 24h. A failure or a short series hides the chart. */
export async function loadTokenSparkline(fetchChart, timeoutMs = 5000) {
  let timer;
  try {
    const pair = await Promise.race([
      Promise.all([
        Promise.resolve().then(() => fetchChart('24H')).then(value => ({ ok: true, value }), () => ({ ok: false })),
        Promise.resolve().then(() => fetchChart('1H')).then(value => ({ ok: true, value }), () => ({ ok: false })),
      ]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('ohlcv slow')), timeoutMs); }),
    ]);
    const pick = (result, window) => {
      const closes = result?.ok && Array.isArray(result.value?.bars) ? result.value.bars.map(bar => bar.close).filter(value => typeof value === 'number' && value > 0) : [];
      return closes.length >= 2 ? { closes, source: 'GeckoTerminal', window } : null;
    };
    return pick(pair[0], '24h') || pick(pair[1], '1h');
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A 24h close series becomes a sparkline, or nothing when the read failed. */
export function sparklineModel(closes, width = 128, height = 36) {
  if (!Array.isArray(closes)) return null;
  const values = closes.filter(value => typeof value === 'number' && Number.isFinite(value) && value > 0);
  if (values.length < 2) return null;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || 1;
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * width;
    const y = height - 3 - ((value - low) / span) * (height - 6);
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
  return { points, width, height };
}
