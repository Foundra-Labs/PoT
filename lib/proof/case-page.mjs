const CANONICAL_ORIGIN = 'https://proofoftouch.com';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const PUBLIC_HOSTS = new Set(['proofoftouch.com', 'www.proofoftouch.com']);

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

/** Use the request origin only for hosts this app serves. Never echo an arbitrary Host header. */
export function caseOrigin(requestUrl) {
  let url;
  try { url = new URL(requestUrl); }
  catch { return CANONICAL_ORIGIN; }
  const local = LOCAL_HOSTS.has(url.hostname) && (url.protocol === 'http:' || url.protocol === 'https:');
  const published = PUBLIC_HOSTS.has(url.hostname) && url.protocol === 'https:';
  return local || published ? url.origin : CANONICAL_ORIGIN;
}

const FILES = { abr: 'pot-case-abr.json', dolly: 'pot-case-dolly.json' };

export function guestHeaders(kind, caseId) {
  const headers = new Headers();
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  headers.set('X-Frame-Options', 'DENY');
  if (kind === 'html') {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Content-Security-Policy', "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    headers.set('Cache-Control', 'public, max-age=300, must-revalidate');
  } else if (kind === 'json') {
    const filename = FILES[caseId];
    if (!filename) throw new Error('Unknown packet file.');
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Content-Disposition', `attachment; filename="${filename}"`);
    headers.set('Cache-Control', 'public, max-age=300, must-revalidate');
  } else if (kind === 'png') {
    headers.set('Content-Type', 'image/png');
    headers.set('Content-Security-Policy', "default-src 'none'");
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    headers.set('Cache-Control', 'public, max-age=300, must-revalidate');
  } else {
    headers.set('Content-Type', 'text/plain; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
  }
  return headers;
}

const missed = () => new Response('Not found.\n', { status: 404, headers: guestHeaders('miss') });

function data(value) {
  const text = escapeHtml(value);
  return `<data value="${text}">${text}</data>`;
}

function parts(list) {
  return list.map(part => part.value != null ? data(part.value) : escapeHtml(part.text)).join('');
}

function ownerLines(row) {
  if (!Array.isArray(row?.owners) || !row.owners.length) return '';
  return `<ul>${row.owners.map(owner => `<li>${escapeHtml(owner.label || 'unlabeled')} ${data(owner.owner)} ${data(owner.amount)} raw-units</li>`).join('')}</ul>`;
}

function readEvidence(row) {
  const parts = [];
  const cited = (method, slot) => {
    if (!method) return;
    parts.push(slot == null ? escapeHtml(method) : `${escapeHtml(method)} context slot ${data(String(slot))}`);
  };
  cited(row.method, row.contextSlot);
  cited(row.confirmingMethod, row.confirmingContextSlot);
  cited(row.ownerMethod, row.ownerContextSlot);
  parts.push(row.signature ? `signature ${data(row.signature)}` : 'signature unknown');
  if (row.slot != null) parts.push(`slot ${data(String(row.slot))}`);
  if (row.decimals != null) parts.push(`decimals ${data(String(row.decimals))}`);
  return parts.join(' · ');
}

function denominatorLine(row) {
  if (!row || row.status === 'unknown' || row.value == null) return `<div><dt>${escapeHtml(row?.label || '')}</dt><dd>unknown</dd></div>`;
  return `<div><dt>${escapeHtml(row.label)}</dt><dd>${data(row.value)} ${escapeHtml(row.unit || '')}</dd><dd>${readEvidence(row)}</dd>${ownerLines(row)}</div>`;
}

function coverageList(coverage = {}) {
  const cell = (label, value, unit) => `<div><dt>${escapeHtml(label)}</dt><dd>${value == null ? 'unknown' : `${data(String(value))}${unit ? ` ${escapeHtml(unit)}` : ''}`}</dd></div>`;
  return `<dl>${cell('Accounts examined', coverage.accountsExamined)}${cell('Resolved owners', coverage.resolvedOwners)}${cell('Observed holder supply', coverage.observedHolderSupply, 'raw-units')}${cell('Excluded units', coverage.excludedUnits, 'raw-units')}${cell('Unresolved units', coverage.unresolvedUnits, 'raw-units')}${cell('Slot', coverage.slot)}</dl>`;
}

function anchorLine(anchor) {
  if (anchor?.status !== 'cited') return '';
  const method = anchor.method ? ` ${escapeHtml(anchor.method)}` : '';
  const signature = anchor.signature ? ` ${data(anchor.signature)}` : ' signature unknown';
  const slot = anchor.slot == null ? '' : ` slot ${data(String(anchor.slot))}`;
  const context = anchor.contextSlot == null ? '' : ` context slot ${data(String(anchor.contextSlot))}`;
  return `<p>Earliest signature${method}${signature}${slot}${context}</p>`;
}

function supplyHeadline(packet) {
  const windows = packet.supply?.windows || [];
  if (!windows.length) return '';
  const rich = windows.some(window => window.anchor?.status === 'cited' || window.denominators?.some(row => row.value != null));
  const cards = rich
    ? windows.map(window => `<article><h3>${escapeHtml(window.label)}</h3><p>${escapeHtml(window.note)}</p><p>Mint ${data(window.mint)}</p>${anchorLine(window.anchor)}<dl>${(window.denominators || []).map(denominatorLine).join('')}</dl>${coverageList(window.coverage)}</article>`).join('')
    : windows.map(window => `<article><h3>${escapeHtml(window.label)}</h3><p>${escapeHtml(window.note)}</p><p>Mint ${data(window.mint)}</p><dl>${window.denominators.map(row => `<div><dt>${escapeHtml(row.label)}</dt><dd>unknown</dd></div>`).join('')}</dl><p>Accounts examined: unknown. Resolved owners: unknown. Observed holder supply: unknown. Excluded units: unknown. Unresolved units: unknown. Slot: unknown.</p></article>`).join('');
  return `<section><h2>Supply windows</h2><p class="limit">Grouped by token-account owner authority, not a person. A token account is not an owner. Labeled program-owned accounts stay in one denominator and out of the other.</p>${cards}</section>`;
}

function receiptLinks(citations) {
  return citations.map(cite => {
    const signature = cite.signature;
    return `<a href="https://explorer.solana.com/tx/${escapeHtml(signature)}">slot ${data(String(cite.slot))}</a>`;
  }).join(', ');
}

const CSS = `*{box-sizing:border-box}html{color-scheme:dark}body{margin:0;background:#10261c;color:#d7e6da;font:1rem/1.5 Georgia,serif}main{max-width:46rem;margin:auto;padding:1.5rem 1.1rem 3rem}a{color:#f4efe2}code,data{font:0.92em/1.4 ui-monospace,monospace;overflow-wrap:anywhere}.mark{margin:0;letter-spacing:.14em;text-transform:uppercase;color:#f4efe2;font:700 .78rem/1.4 system-ui,sans-serif}h1{margin:.2rem 0;color:#f4efe2;font-size:2rem;line-height:1.15}h2{margin:1.4rem 0 .4rem;font-size:1.15rem;color:#f4efe2}.lede,.limit{color:#c5d5c8}dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:.6rem;margin:.4rem 0}dt{font-size:.82rem;color:#c5d5c8}dd{margin:0;font-weight:650}article{border-top:1px solid #2f6a4a;padding:.75rem 0}article p{margin:.2rem 0}.unknown{color:#e6d3a1}.actions{display:flex;flex-wrap:wrap;gap:.8rem;margin-top:1rem}.actions a{display:inline-flex;min-height:2.75rem;align-items:center;border:1px solid #f4efe2;border-radius:.4rem;padding:.4rem .8rem;text-decoration:none}a:focus-visible{outline:2px solid #f4efe2;outline-offset:3px}footer{margin-top:1.5rem;color:#c5d5c8;font-size:.9rem}`;

/** Server HTML for one guest case. Every interpolated value is escaped. Numbers are data elements. */
export function renderCaseHtml(model, origin) {
  if (model?.id !== 'abr' && model?.id !== 'dolly') throw new Error('Unknown case.');
  const packet = model.packet;
  const page = `${origin}/case/${model.id}`;
  const image = `${origin}/case/${model.id}/card`;
  const description = model.description.map(part => part.value ?? part.text).join('');
  const rows = packet.figures.filter(figure => figure.status !== 'unknown').map(figure => `<article><h3>${escapeHtml(figure.label)}</h3><p><strong>${data(figure.value)}</strong> ${escapeHtml(figure.unit)}</p><p>${receiptLinks(figure.citations)}</p>${figure.reason ? `<p>${escapeHtml(figure.reason)}</p>` : ''}</article>`).join('');
  const unknown = packet.figures.filter(figure => figure.status === 'unknown').map(figure => `<li><strong>${escapeHtml(figure.label)}:</strong> unknown. ${escapeHtml(figure.reason)}</li>`).join('');
  const original = packet.original.status === 'recorded'
    ? `<p>Original report digest <code>${escapeHtml(packet.original.digest)}</code></p>`
    : '<p>Original report digest: unknown. This fixture has no earlier report file.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(model.title)}</title><meta name="description" content="${escapeHtml(description)}"><link rel="canonical" href="https://proofoftouch.com/case/${model.id}"><meta property="og:type" content="article"><meta property="og:title" content="${escapeHtml(model.title)}"><meta property="og:description" content="${escapeHtml(description)}"><meta property="og:url" content="${escapeHtml(page)}"><meta property="og:image" content="${escapeHtml(image)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${escapeHtml(model.imageAlt)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${escapeHtml(model.title)}"><meta name="twitter:description" content="${escapeHtml(description)}"><meta name="twitter:image" content="${escapeHtml(image)}"><meta name="twitter:image:alt" content="${escapeHtml(model.imageAlt)}"><style>${CSS}</style></head><body><main><p class="mark">Proof of Touch</p><p>Solana case · no account required</p><h1>${escapeHtml(model.heading)}</h1><p>Mint ${data(packet.subject.mint)}</p><p class="lede">${parts(model.headline)}</p><p class="limit">${escapeHtml(model.lede)}</p>${supplyHeadline(packet)}<section><h2>Receipt coverage</h2><dl><div><dt>Slot</dt><dd>${packet.coverage.slot == null ? 'unknown' : data(String(packet.coverage.slot))}</dd></div><div><dt>Slot range</dt><dd>${packet.coverage.slotStart == null ? 'unknown' : `${data(String(packet.coverage.slotStart))}–${data(String(packet.coverage.slotEnd))}`}</dd></div><div><dt>Receipt accounts examined</dt><dd>unknown</dd></div><div><dt>Receipt unresolved units</dt><dd>unknown</dd></div></dl></section><section><h2>Cited receipts</h2>${rows}</section><section><h2>Not shown</h2><ul class="unknown">${unknown}</ul></section><div class="actions"><a href="/case/${model.id}/packet">Download evidence packet</a><a href="/case/abr">ABR</a><a href="/case/dolly">DOLLY</a></div><footer>${original}<p>Packet version ${data(String(packet.packetVersion))}. Packet digest <code>${escapeHtml(packet.packetDigest)}</code></p><p>The digest covers this packet. The original digest covers the earlier file. Neither one means the chain data is complete.</p></footer></main></body></html>`;
}

export function guestMiss() {
  return missed();
}
