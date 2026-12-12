function esc(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

export function priceText(value) {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  const text = abs >= 1
    ? value.toLocaleString('en-US', { maximumSignificantDigits: 6 })
    : value.toPrecision(4);
  return '$' + text;
}

export function changeText(value) {
  if (!Number.isFinite(value)) return '';
  const arrow = value > 0 ? '▲ +' : value < 0 ? '▼ ' : '';
  const digits = Math.abs(value) >= 100 ? 0 : 1;
  return arrow + value.toFixed(digits) + '%';
}

function money(value) {
  if (!Number.isFinite(value)) return '';
  return '$' + value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
}

export function scannerUpsellHtml() {
  return '<section class="scan-card scan-upsell"><h1>Scanner</h1><p>Top movers and early token checks are part of Pro.</p><a class="scan-cta" href="/pricing">See Pro pricing</a></section>';
}

export function asOfClock(value) {
  const ms = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Number.NaN;
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export function scannerRowsHtml(tab, rows, asOf) {
  const clock = asOfClock(asOf);
  const stamp = clock ? '<p class="scan-asof">As of ' + esc(clock) + '</p>' : '';
  if (!rows?.length) return stamp + '<p class="scan-empty">' + (tab === 'early' ? 'No early tokens passed the health checks.' : 'No 1h movers in this snapshot.') + '</p>';
  return '<ol class="scan-rows">' + rows.map(row => {
    const title = esc(row.symbol || row.name || row.mint.slice(0, 4) + '…' + row.mint.slice(-4));
    const price = priceText(row.price);
    const change = changeText(row.changeH1);
    const tone = row.changeH1 > 0 ? 'scan-up' : row.changeH1 < 0 ? 'scan-down' : '';
    const liq = money(row.liquidity);
    const vol = money(row.volume);
    const green = tab === 'early' && row.green ? ' scan-green' : '';
    const level = tab === 'early' && row.level ? '<span class="scan-level' + green + '">' + esc(row.level) + (row.green ? ' ✓' : '') + '</span>' : '';
    const reasons = tab === 'early' && row.reasons?.length ? '<ul class="scan-reasons">' + row.reasons.map(line => '<li>' + esc(line) + '</li>').join('') + '</ul>' : '';
    return '<li><a href="' + esc(row.href) + '"><strong>' + title + '</strong>'
      + (price ? '<span>' + esc(price) + '</span>' : '')
      + (change ? '<span class="' + tone + '">' + esc(change) + ' 1h</span>' : '')
      + (liq ? '<span>Liquidity ' + esc(liq) + '</span>' : '')
      + (vol ? '<span>Volume ' + esc(vol) + '</span>' : '')
      + level + '</a>' + reasons + '</li>';
  }).join('') + '</ol>' + stamp;
}
