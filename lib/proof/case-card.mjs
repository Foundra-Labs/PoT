import { deflateSync } from 'node:zlib';

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const CARD_INK = Object.freeze({ x: 64, y: 56 });
const DARK = [16, 38, 28];
const CREAM = [244, 239, 226];

const FONT = {
  ' ': [0,0,0,0,0,0,0],
  '-': [0,0,0,0b11111,0,0,0],
  ':': [0,0b00100,0,0,0b00100,0,0],
  '.': [0,0,0,0,0,0b00110,0b00110],
  A: [0b01110,0b10001,0b10001,0b11111,0b10001,0b10001,0b10001],
  B: [0b11110,0b10001,0b10001,0b11110,0b10001,0b10001,0b11110],
  C: [0b01110,0b10001,0b10000,0b10000,0b10000,0b10001,0b01110],
  D: [0b11110,0b10001,0b10001,0b10001,0b10001,0b10001,0b11110],
  E: [0b11111,0b10000,0b10000,0b11110,0b10000,0b10000,0b11111],
  F: [0b11111,0b10000,0b10000,0b11110,0b10000,0b10000,0b10000],
  G: [0b01110,0b10001,0b10000,0b10111,0b10001,0b10001,0b01110],
  H: [0b10001,0b10001,0b10001,0b11111,0b10001,0b10001,0b10001],
  I: [0b01110,0b00100,0b00100,0b00100,0b00100,0b00100,0b01110],
  J: [0b00111,0b00010,0b00010,0b00010,0b00010,0b10010,0b01100],
  K: [0b10001,0b10010,0b10100,0b11000,0b10100,0b10010,0b10001],
  L: [0b10000,0b10000,0b10000,0b10000,0b10000,0b10000,0b11111],
  M: [0b10001,0b11011,0b10101,0b10101,0b10001,0b10001,0b10001],
  N: [0b10001,0b11001,0b10101,0b10011,0b10001,0b10001,0b10001],
  O: [0b01110,0b10001,0b10001,0b10001,0b10001,0b10001,0b01110],
  P: [0b11110,0b10001,0b10001,0b11110,0b10000,0b10000,0b10000],
  Q: [0b01110,0b10001,0b10001,0b10001,0b10101,0b10010,0b01101],
  R: [0b11110,0b10001,0b10001,0b11110,0b10100,0b10010,0b10001],
  S: [0b01111,0b10000,0b10000,0b01110,0b00001,0b00001,0b11110],
  T: [0b11111,0b00100,0b00100,0b00100,0b00100,0b00100,0b00100],
  U: [0b10001,0b10001,0b10001,0b10001,0b10001,0b10001,0b01110],
  V: [0b10001,0b10001,0b10001,0b10001,0b10001,0b01010,0b00100],
  W: [0b10001,0b10001,0b10001,0b10101,0b10101,0b10101,0b01010],
  X: [0b10001,0b10001,0b01010,0b00100,0b01010,0b10001,0b10001],
  Y: [0b10001,0b10001,0b01010,0b00100,0b00100,0b00100,0b00100],
  Z: [0b11111,0b00001,0b00010,0b00100,0b01000,0b10000,0b11111],
  0: [0b01110,0b10001,0b10011,0b10101,0b11001,0b10001,0b01110],
  1: [0b00100,0b01100,0b00100,0b00100,0b00100,0b00100,0b01110],
  2: [0b01110,0b10001,0b00001,0b00010,0b00100,0b01000,0b11111],
  3: [0b11110,0b00001,0b00001,0b01110,0b00001,0b00001,0b11110],
  4: [0b00010,0b00110,0b01010,0b10010,0b11111,0b00010,0b00010],
  5: [0b11111,0b10000,0b10000,0b11110,0b00001,0b00001,0b11110],
  6: [0b01110,0b10000,0b10000,0b11110,0b10001,0b10001,0b01110],
  7: [0b11111,0b00001,0b00010,0b00100,0b01000,0b01000,0b01000],
  8: [0b01110,0b10001,0b10001,0b01110,0b10001,0b10001,0b01110],
  9: [0b01110,0b10001,0b10001,0b01111,0b00001,0b00001,0b01110],
  '%': [0b11001,0b11010,0b00100,0b01000,0b10110,0b10011,0b10011],
};

function setPixel(rgb, width, x, y, color) {
  if (x < 0 || y < 0 || x >= width || y >= CARD_HEIGHT) return;
  const index = (y * width + x) * 3;
  rgb[index] = color[0]; rgb[index + 1] = color[1]; rgb[index + 2] = color[2];
}

function drawText(rgb, width, text, x, y, scale, color) {
  let cursor = x;
  for (const character of text) {
    const glyph = FONT[character];
    if (!glyph) throw new Error(`Card font has no glyph for ${character}`);
    for (let row = 0; row < glyph.length; row++) {
      for (let col = 0; col < 5; col++) {
        if ((glyph[row] & (1 << (4 - col))) === 0) continue;
        for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) setPixel(rgb, width, cursor + col * scale + dx, y + row * scale + dy, color);
      }
    }
    cursor += 7 * scale;
  }
}

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * (width * 3 + 1);
    raw[start] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, start + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function fillCard() {
  const rgb = new Uint8Array(CARD_WIDTH * CARD_HEIGHT * 3);
  for (let index = 0; index < rgb.length; index += 3) {
    rgb[index] = DARK[0]; rgb[index + 1] = DARK[1]; rgb[index + 2] = DARK[2];
  }
  return rgb;
}

function blitLogo(rgb, logo, dx, dy, step) {
  if (!logo?.rgb || !Number.isSafeInteger(logo.width) || !Number.isSafeInteger(logo.height)) return;
  for (let y = 0; y < logo.height; y += step) {
    for (let x = 0; x < logo.width; x += step) {
      const index = (y * logo.width + x) * 3;
      setPixel(rgb, CARD_WIDTH, dx + (x / step), dy + (y / step), [logo.rgb[index], logo.rgb[index + 1], logo.rgb[index + 2]]);
    }
  }
}

/** 1200×630 dark-green card with a cream wordmark. Lines must already be figure text. */
export function renderCaseCard(lines) {
  if (!Array.isArray(lines) || lines.length < 2 || lines.length > 8) throw new Error('Card lines are required.');
  const rgb = fillCard();
  drawText(rgb, CARD_WIDTH, 'PROOF OF TOUCH', CARD_INK.x, CARD_INK.y, 6, CREAM);
  for (let x = 64; x < 420; x++) for (let y = 118; y < 124; y++) setPixel(rgb, CARD_WIDTH, x, y, CREAM);
  lines.forEach((line, index) => drawText(rgb, CARD_WIDTH, line, 64, 156 + index * 58, 4, CREAM));
  return png(CARD_WIDTH, CARD_HEIGHT, rgb);
}

/** Share card. `logo` is decoded RGB from a real asset. Lines use the existing card font. */
export function renderShareCard({ lines, logo }) {
  if (!Array.isArray(lines) || lines.length < 2 || lines.length > 8) throw new Error('Card lines are required.');
  const rgb = fillCard();
  blitLogo(rgb, logo, 64, 36, 2);
  drawText(rgb, CARD_WIDTH, 'PROOF OF TOUCH', 160, 48, 5, CREAM);
  lines.forEach((line, index) => drawText(rgb, CARD_WIDTH, line, 64, 140 + index * 52, 3, CREAM));
  return png(CARD_WIDTH, CARD_HEIGHT, rgb);
}
