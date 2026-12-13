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

function statusPill(row) {
  if (!row.level) return '<span class="scan-pill scan-pill--check">Check</span>';
  const word = String(row.level);
  const kind = word.toLowerCase();
  const concern = /concern|avoid|risk/.test(kind);
  const watch = !concern && /watch|caution/.test(kind);
  const clean = !concern && !watch && (row.green === true || /healthy|clean|known issuer/.test(kind));
  const tone = concern ? ' scan-pill--down' : watch ? ' scan-pill--watch' : clean ? ' scan-pill--up' : ' scan-pill--check';
  return '<span class="scan-pill scan-level' + tone + '">' + esc(word) + (row.green ? ' ✓' : '') + '</span>';
}

function money(value) {
  if (!Number.isFinite(value)) return '';
  return '$' + value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
}

const SCAN_HEAD = '<div class="scan-table__head" role="row"><span>Token</span><span>Price</span><span>1h</span><span>Liquidity</span><span>Volume</span><span>Status</span></div>';

export function scannerUpsellHtml() {
  return '<section class="scan-card scan-upsell scan-terminal"><header class="scan-terminal__head"><h1>Scanner</h1><p>Top movers and early token checks are part of Pro.</p></header><div class="scan-stage"><div class="scan-table" role="table" aria-label="Scanner">' + SCAN_HEAD + '<div class="scan-skel" aria-hidden="true"><i></i><i></i><i></i><i></i></div></div><aside class="scan-unlock"><h2>Scanner is part of Pro</h2><p>Top movers and early token checks are part of Pro.</p><a class="scan-cta" href="/pricing">See Pro pricing</a></aside></div></section>';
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
  if (!rows?.length) return stamp + '<div class="scan-table" role="table">' + SCAN_HEAD + '<p class="scan-empty">' + (tab === 'early' ? 'No early tokens passed the health checks.' : 'No 1h movers in this snapshot.') + '</p></div>';
  return '<div class="scan-table" role="table" aria-label="Scanner">' + SCAN_HEAD + '<ol class="scan-rows">' + rows.map(row => {
    const title = esc(row.symbol || row.name || row.mint.slice(0, 4) + '…' + row.mint.slice(-4));
    const mark = esc((row.symbol || row.name || row.mint).replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?');
    const blank = label => '<span class="scan-num" aria-label="' + esc(label) + '"><span class="scan-sr">' + esc(label) + '</span></span>';
    const price = priceText(row.price);
    const change = changeText(row.changeH1);
    const tone = row.changeH1 > 0 ? 'scan-up' : row.changeH1 < 0 ? 'scan-down' : '';
    const liq = money(row.liquidity);
    const vol = money(row.volume);
    const level = statusPill(row);
    const reasons = tab === 'early' && row.reasons?.length ? '<ul class="scan-reasons">' + row.reasons.map(line => '<li>' + esc(line) + '</li>').join('') + '</ul>' : '';
    return '<li><a class="scan-rowline" href="' + esc(row.href) + '"><span class="scan-token"><i class="scan-avatar" aria-hidden="true">' + mark + '</i><strong>' + title + '</strong></span>'
      + (price ? '<span class="scan-num">' + esc(price) + '</span>' : blank('no quote'))
      + (change ? '<span class="scan-num ' + tone + '">' + esc(change) + '</span>' : blank('no quote'))
      + (liq ? '<span class="scan-num scan-liq">' + esc(liq) + '</span>' : blank('not listed'))
      + (vol ? '<span class="scan-num scan-vol">' + esc(vol) + '</span>' : blank('not listed'))
      + level + '</a>' + reasons + '</li>';
  }).join('') + '</ol></div>' + stamp;
}
