import { inflateSync } from 'node:zlib';
import { renderShareCard } from './case-card.mjs';
import { FOUNDRA_MARK_PNG } from './foundra-mark.mjs';
import { lpIsChecked } from './lp-checked.mjs';
import { plainReading, readingFacts } from './scanner-summary.mjs';

export { lpIsChecked };

const CARD_FONT = /[^A-Z0-9 .:%-]/g;

export function decodePng(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.length < 8 || buf[0] !== 137) throw new Error('PNG bytes are required.');
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idats = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('Interlaced PNG is not used.');
    } else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (bitDepth !== 8 || colorType !== 2 || width < 1 || height < 1 || width > 256 || height > 256) {
    throw new Error('Share logo PNG must be small 8-bit RGB.');
  }
  const raw = inflateSync(Buffer.concat(idats));
  const stride = width * 3;
  const rgb = new Uint8Array(width * height * 3);
  let src = 0;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const row = Buffer.from(raw.subarray(src, src + stride));
    src += stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= 3 ? row[x - 3] : 0;
      const up = prev[x];
      const upLeft = x >= 3 ? prev[x - 3] : 0;
      let value = row[x];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 255;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const leftDistance = Math.abs(estimate - left);
        const upDistance = Math.abs(estimate - up);
        const upLeftDistance = Math.abs(estimate - upLeft);
        const nearest = leftDistance <= upDistance && leftDistance <= upLeftDistance ? left : upDistance <= upLeftDistance ? up : upLeft;
        value = (value + nearest) & 255;
      } else if (filter !== 0) throw new Error('PNG filter is not supported.');
      row[x] = value;
    }
    rgb.set(row, y * stride);
    prev = row;
  }
  return { width, height, rgb };
}

export function foundraMarkLogo() {
  return decodePng(Buffer.from(FOUNDRA_MARK_PNG, 'base64'));
}

function cardText(value, max) {
  return String(value || '').toUpperCase().replace(CARD_FONT, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function wrap(value, max) {
  const words = cardText(value, 180).split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const piece = word.slice(0, max);
    const next = line ? line + ' ' + piece : piece;
    if (next.length > max && line) {
      lines.push(line);
      line = piece;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.slice(0, 2);
}

/** Headline, up to two reason lines, and the receipt id when one was archived. */
export function shareCardLines({ headline, reasons, receiptId, unavailable }) {
  const lines = wrap(headline || 'Not enough evidence', 42);
  for (const reason of (reasons || []).slice(0, 2)) lines.push(...wrap(reason, 48).slice(0, 1));
  if (unavailable && lines.length < 7) lines.push('SOURCE UNAVAILABLE');
  if (typeof receiptId === 'string' && /^[0-9a-f]{64}$/.test(receiptId) && lines.length < 7) {
    const id = receiptId.toUpperCase();
    lines.push('RECEIPT ' + id.slice(0, 16));
    lines.push(id.slice(16));
  }
  if (lines.length < 2) lines.push('SOLANA LAUNCH CHECK');
  return lines.slice(0, 8);
}

export function shareCardCacheControl(degraded) {
  return degraded ? 'no-store' : 'public, max-age=300, s-maxage=300';
}

export const NO_POOL_MS = 60_000;

export function noPoolBlocked(saved, mint, now) {
  const until = saved.get(mint);
  if (!until || until <= now) {
    if (until) saved.delete(mint);
    return false;
  }
  saved.delete(mint);
  saved.set(mint, until);
  return true;
}

export function noteNoPool(saved, mint, now, ttl = NO_POOL_MS, max = 512) {
  if (saved.has(mint)) saved.delete(mint);
  saved.set(mint, now + ttl);
  while (saved.size > max) saved.delete(saved.keys().next().value);
}

/** Lines use the same plainReading inputs as the token page. An unchecked LP is a coverage line, not a concern. */
export function mintShareLines({ facts, lp, bundle, receipt, receiptId, unavailable } = {}) {
  const checked = lpIsChecked(lp);
  const inputs = readingFacts({ facts, lp: checked ? lp : null, bundle, receipt });
  const reading = plainReading(inputs);
  const headline = reading.headline !== 'No major flags found in checked evidence' ? reading.headline
    : checked ? 'Nothing concerning in what we checked'
    : 'Not enough evidence · LP not checked';
  const lines = shareCardLines({
    headline,
    reasons: reading.reasons.map(reason => reason.title),
    receiptId,
    unavailable: Boolean(unavailable) && inputs.length === 0,
  });
  if (checked || lines.some(line => line.includes('LP NOT CHECKED'))) return lines;
  const next = lines.filter(line => line !== 'SOLANA LAUNCH CHECK');
  next.splice(Math.min(1, next.length), 0, 'LP NOT CHECKED');
  return next.slice(0, 8);
}

export function renderMintShareCard(input) {
  return renderShareCard({ lines: mintShareLines(input), logo: foundraMarkLogo() });
}
