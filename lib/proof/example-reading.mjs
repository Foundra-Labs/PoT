/** Saved ABR buyer sample. Figures come only from that frozen report. */
const ABR_MINT = 'hGenTvzmwK6VxwCsNXabhmrdiByCpENiyyxFyNYpump';

export function savedStamp(iso) {
  const time = Date.parse(iso || '');
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  const pad = value => String(value).padStart(2, '0');
  return date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate())
    + ' ' + pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) + ' UTC';
}

/** Dated ABR sample stays hidden once live Trending has loaded. */
export function showSavedExample(reading, trending) {
  if (!reading || trending !== 'unavailable') return null;
  return reading;
}

export function exampleReading(body) {
  const chain = body?.report?.chain;
  if (!chain || chain.symbol !== 'ABR' || chain.mint !== ABR_MINT) return null;
  const saved = savedStamp(chain.observedAt);
  if (!saved) return null;
  const slots = Array.isArray(chain.slots) ? chain.slots : null;
  if (!Number.isSafeInteger(chain.buys) || chain.buys < 1 || !slots || slots.length < 2) return null;
  const slotStart = slots[0];
  const slotEnd = slots[slots.length - 1];
  if (!Number.isSafeInteger(slotStart) || !Number.isSafeInteger(slotEnd) || slotEnd < slotStart) return null;
  const quoted = Array.isArray(chain.spend?.amounts)
    ? chain.spend.amounts.find(row => row?.asset === 'SOL' && typeof row.total === 'number' && Number.isFinite(row.total) && row.total > 0)
    : null;
  return {
    symbol: 'ABR',
    mint: chain.mint,
    buys: chain.buys,
    slotStart,
    slotEnd,
    sol: quoted ? quoted.total : null,
    observedAt: new Date(chain.observedAt).toISOString(),
    saved,
    href: '/mint-investigation?report=abr',
  };
}
