import { proofMarkDataUrl } from './brand-image.mjs';
import { assessClaim, renderClaimText } from './cited-claim.mjs';

type Transfer = { slot?: number; signature: string; source: string; amount: number; time: string; priorDestinationBalance?: number | null };
type Sale = {
  slot?: number; signature: string; amount: number; time: string; venue: string; status: string;
  quote: { amount: number; asset: string } | null;
};
type Check = { status: string; decoded: number; returned?: number; capped: boolean; open: boolean; from?: number; through?: number; at?: number; sampledThrough?: number | null;
  coverageNote?: string; historyScope?: string; historySignatures?: number | null };
export type ReceiptRoute = { mint: string; recipient: string; transfers: Transfer[]; sales: Sale[]; hidden: number; check: Check | null };
type Input = {
  caseId: string; generatedAt: string; token: string; route: ReceiptRoute; signature: string; analystNote?: string;
};

const escape = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
const quantity = (value: number) => Number.isFinite(value) ? String(value) : 'Unknown';
function stamp(value: string | number | undefined) {
  const date = new Date(value ?? NaN);
  return Number.isFinite(date.getTime()) ? date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC') : '';
}
function explorer(type: 'tx' | 'address', value: string) {
  return '<a href="https://explorer.solana.com/' + type + '/' + encodeURIComponent(value) + '" rel="noreferrer"><code>' + escape(value) + '</code></a>';
}
function field(label: string, html: string) {
  return '<div><dt>' + label + '</dt><dd>' + html + '</dd></div>';
}
// Embed the Proof of Touch mark so downloaded receipts also work offline.
const fingerprint = `<img width="28" height="28" alt="" src="${proofMarkDataUrl}">`;
const css = `
*{box-sizing:border-box}html{color-scheme:light}body{margin:0;padding:24px;background:#f1f4ee;color:#17281d;font:16px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}
main{max-width:780px;margin:auto;background:white;border:1px solid #c7d1c3;border-radius:16px;padding:clamp(18px,5vw,48px);overflow-wrap:anywhere}
header{border-bottom:3px solid #34593e;padding-bottom:18px}h1{font-size:clamp(1.6rem,6vw,2.5rem);line-height:1.12;margin:.25em 0;color:#142d1b}
h2{font-size:1.18rem;margin:1.6em 0 .4em}h3{font-size:1rem;margin:.4em 0}p{margin:.4em 0}.mark,dt,footer{color:#46594a}.mark{display:flex;align-items:center;gap:8px;letter-spacing:.07em;text-transform:uppercase;font-size:.78rem;font-weight:700}
.finding{font-size:1.15rem;font-weight:650}dl,ol{margin:.5em 0;padding:0}dl>div{margin:.5em 0}dt{font-size:.84rem;font-weight:650}dd{margin:0}li{list-style:none;border-left:2px solid #acc6aa;padding:.1em 0 .6em 1em;margin-top:1em}
code{font: .86em/1.45 ui-monospace,SFMono-Regular,Consolas,monospace}a{color:#145831;text-decoration:underline;text-underline-offset:2px}.note{white-space:pre-wrap}footer{border-top:1px solid #c7d1c3;margin-top:1.7em;padding-top:1em;font-size:.85rem}
@media(max-width:500px){body{padding:0}main{border:0;border-radius:0}}@media print{body{background:white;padding:0}main{max-width:none;padding:0;border:0}li,dl>div{break-inside:avoid}}
`;

export async function makeTrailReceipt({ caseId, generatedAt, token, route, signature, analystNote }: Input) {
  const transfer = route.transfers.find(row => row.signature === signature);
  if (!transfer) throw new Error('This transfer is no longer visible.');
  const { check } = route;
  const sales = [...new Map(route.sales.map(row => [row.signature, row])).values()]
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  let finding = 'Recipient history has not been checked for this transfer.';
  const observedSale = sales.find(row => row.status === 'observed');
  if (observedSale) finding = renderClaimText(assessClaim({
    kind: 'trading', subject: 'trade', text: 'The recipient subsequently sold the same token.',
    requestedStatus: 'observed', citations: [{ signature: observedSale.signature, at: observedSale.time }],
  }));
  else if (sales.length) finding = renderClaimText(assessClaim({
    kind: 'trading', subject: 'trade', text: 'A subsequent recipient swap is inferred from the transaction evidence.',
    requestedStatus: 'inferred', citations: [{ signature: sales[0].signature, at: sales[0].time }],
  }));
  else if (route.hidden) finding = 'Filters hide the matching recipient activity in this receipt.';
  else if (check?.status === 'unavailable') finding = 'Recipient history was unavailable when checked.';
  else if (check?.status === 'checked') finding = 'No matching sale appeared in the sampled transactions.';
  const bounds = [];
  if (check && Number.isFinite(check.from) && Number.isFinite(check.through))
    bounds.push('Requested window from ' + stamp(check.from! * 1000) + ' through ' + stamp(check.through! * 1000) + '.');
  if (check?.status === 'checked') {
    bounds.push(check.decoded + ' recipient transactions decoded' + (typeof check.returned === 'number' ? ' from ' + check.returned + ' results' : '') + '.');
    if (typeof check.sampledThrough === 'number' && Number.isFinite(check.sampledThrough))
      bounds.push('Latest decoded transaction in the sample: ' + stamp(check.sampledThrough * 1000) + '.');
  }
  if (check?.historyScope === 'destination-account' || check?.historyScope === 'recipient-address') {
    const scope = check.historyScope === 'destination-account' ? 'destination token account' : 'recipient address';
    const count = Number.isFinite(check.historySignatures) ? quantity(check.historySignatures!) + ' ' : '';
    bounds.push('Limited to the latest ' + count + 'signatures returned for the ' + scope + ', with up to five matching receipts read. Other account activity may be missing.');
  }
  if (check?.coverageNote) bounds.push(check.coverageNote);
  if (check?.status === 'unavailable') bounds.push('The recipient history request returned no usable page.');
  if (check?.capped) bounds.push('The provider page limit was reached. Additional transactions may be missing.');
  if (check?.open) bounds.push('The 24-hour follow-up window was still open at check time.');
  if (route.hidden) bounds.push(route.hidden + ' matching sale ' + (route.hidden === 1 ? 'receipt was' : 'receipts were') + ' excluded by the active filters.');
  if (!check) bounds.push('A recipient history sample is required to assess a later sale.');
  const prior = transfer.priorDestinationBalance;
  const funds = typeof prior === 'number' && Number.isFinite(prior)
    ? 'The destination token account held ' + quantity(prior) + ' units before the transfer transaction.'
    : 'The destination token account’s prior balance is unresolved.';
  const headline = escape(token || route.mint);
  const body = `<header><p class="mark">${fingerprint}<span>Proof of Touch</span></p><h1>Transfer investigation</h1><p>Did the recipient sell ${headline} within 24 hours of this transfer?</p></header>
<section><h2>Finding</h2><p class="finding">${escape(finding)}</p><p>${funds} The sequence alone cannot establish common wallet control, intent, or which units were sold.</p></section>
<section><h2>Transfer</h2><dl>${field('Token', headline + '<br>' + explorer('address', route.mint))}${field('Amount sent', quantity(transfer.amount) + ' tokens')}${field('Time', stamp(transfer.time))}${Number.isSafeInteger(transfer.slot) ? field('Slot', String(transfer.slot)) : ''}${field('Sender', explorer('address', transfer.source))}${field('Recipient', explorer('address', route.recipient))}${field('Source transaction', explorer('tx', signature))}</dl></section>
${sales.length ? '<section><h2>Matching recipient activity</h2><ol>' + sales.map(row =>
    '<li><h3>' + (row.status === 'observed' ? 'Observed sale' : 'Inferred swap') + '</h3><p>' + stamp(row.time) + '</p><dl>' +
    (Number.isSafeInteger(row.slot) ? field('Slot', String(row.slot)) : '') +
    field('Amount sold', quantity(row.amount) + ' tokens') +
    (row.venue ? field('Venue', escape(row.venue)) : '') +
    (row.quote ? field('Quote received', quantity(row.quote.amount) + ' ' + escape(row.quote.asset)) : '') +
    field('Source transaction', explorer('tx', row.signature)) + '</dl></li>').join('') + '</ol></section>' : ''}
<section><h2>Coverage</h2>${bounds.map(line => '<p>' + escape(line) + '</p>').join('')}${check?.at ? '<p>Checked ' + stamp(check.at) + '.</p>' : ''}</section>
${analystNote?.trim() ? '<section><h2>Analyst note</h2><p class="note">' + escape(analystNote) + '</p></section>' : ''}
<footer><p>Prepared by Proof of Touch on Solana mainnet. Follow the source transactions to review the evidence independently.</p><p>Case <code>${escape(caseId)}</code> · Snapshot ${stamp(generatedAt)}</p>`;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  const revision = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Proof of Touch · ${headline} transfer receipt</title><style>${css}</style></head><body><main>${body}<p>Receipt revision <code>${revision.slice(0, 16)}</code> · Format 1</p></footer></main></body></html>`;
  return { html, filename: 'Proof-of-Touch-' + signature.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) + '-' + revision.slice(0, 8) + '.html' };
}
