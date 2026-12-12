import { accountAddress, resolvedAccountKeys } from './transaction-accounts.mjs';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function decode58(value) {
  if (typeof value !== 'string' || value.length > 1000 || !value.length) throw new Error('Invalid base58 value.');
  let n = 0n;
  for (const c of value) { const v = ALPHABET.indexOf(c); if (v < 0) throw new Error('Invalid base58 value.'); n = n * 58n + BigInt(v); }
  const bytes = []; while (n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  let zeroes = 0; while (value[zeroes] === '1') zeroes++;
  return new Uint8Array([...Array(zeroes).fill(0), ...bytes]);
}
export function encode58(bytes) {
  let n = 0n; for (const b of bytes) n = (n << 8n) + BigInt(b);
  let text = ''; while (n) { text = ALPHABET[Number(n % 58n)] + text; n /= 58n; }
  let zeroes = 0; while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return '1'.repeat(zeroes) + text;
}
export function parseInput(input) {
  let value = String(input ?? '').trim();
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value); const hosts = ['pump.fun','www.pump.fun','solscan.io','explorer.solana.com'];
    if (!hosts.includes(url.hostname)) throw new Error('Paste a Solana mint, launch signature, or a Pump.fun / Solscan URL.');
    value = url.pathname.split('/').filter(Boolean).at(-1) || '';
  }
  const bytes = decode58(value);
  if (bytes.length === 32) return { type: 'mint', value };
  if (bytes.length === 64) return { type: 'transaction', value };
  throw new Error('Enter a 32-byte Solana mint or a 64-byte transaction signature.');
}
export function calculateFunding({ tokenVolume, creatorBps, routedVolume = 0, routerBps = 0, monthlyCost }) {
  for (const n of [tokenVolume, creatorBps, routedVolume, routerBps, monthlyCost]) if (!Number.isFinite(n) || n < 0) throw new Error('Funding inputs must be finite and nonnegative.');
  if (creatorBps > 10000 || routerBps > 10000) throw new Error('Fee cannot exceed 100%.');
  const creatorRevenue = tokenVolume * creatorBps / 10000;
  const routerRevenue = routedVolume * routerBps / 10000;
  const total = creatorRevenue + routerRevenue;
  return { creatorRevenue, routerRevenue, total, afterCosts: total - monthlyCost, breakEvenVolume: creatorBps ? Math.max(0, monthlyCost - routerRevenue) * 10000 / creatorBps : null };
}
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const CREATE = [24,30,200,40,5,28,7,119];
const CREATE_V2 = [214,144,76,236,95,139,49,180];
// Pump SDK 4.3.1 IDL. Direction, discriminator, mint, user, and optional quote mint index.
const PUMP_TRADES = [
  ['buy', [102, 6, 61, 18, 1, 218, 235, 234], 2, 6, null],
  ['buy', [56, 252, 116, 8, 158, 223, 205, 95], 2, 6, null],
  ['buy', [194, 171, 28, 70, 104, 77, 91, 47], 1, 13, 2],
  ['buy', [225, 247, 80, 30, 213, 179, 132, 136], 1, 8, 2],
  ['buy', [184, 23, 238, 97, 103, 197, 211, 61], 1, 13, 2],
  ['buy', [7, 5, 29, 196, 245, 23, 101, 80], 1, 8, 2],
  ['sell', [51, 230, 133, 164, 1, 127, 131, 173], 2, 6, null],
  ['sell', [93, 246, 130, 60, 231, 233, 64, 178], 1, 13, 2],
  ['sell', [28, 146, 222, 119, 38, 196, 105, 213], 1, 8, 2],
];
export function decodeCreateData(value) {
  const bytes = decode58(value);
  const same = d => d.every((b,i) => bytes[i] === b);
  if (!same(CREATE) && !same(CREATE_V2)) return null;
  let offset = 8; const strings = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i=0;i<3;i++) {
    if (offset+4 > bytes.length) throw new Error('Truncated launch data.');
    const size = view.getUint32(offset,true); offset += 4;
    if (size > 4096 || offset+size > bytes.length) throw new Error('Invalid launch data.');
    strings.push(new TextDecoder('utf-8',{fatal:true}).decode(bytes.slice(offset,offset+size))); offset += size;
  }
  if (offset+32 > bytes.length) throw new Error('Creator address missing.');
  return { name: strings[0], symbol: strings[1], metadataUri: strings[2], creator: encode58(bytes.slice(offset,offset+32)) };
}
export function inspectTransaction(tx, signature, expectedMint) {
  if (!tx?.transaction?.message || tx.meta?.err) return null;
  const message = tx.transaction.message;
  const keys = resolvedAccountKeys(tx);
  if (!keys) return null;
  const signers = keys.filter(k=>k.signer).map(k=>k.pubkey);
  const account = value => accountAddress(keys, value);
  const instructions = [...(message.instructions || []), ...(tx.meta?.innerInstructions || []).flatMap(x=>x.instructions || [])];
  let launch = null; const trades=[];
  for (const ix of instructions) {
    if (ix.programId !== PUMP_PROGRAM || !ix.data) continue;
    try {
      const bytes = decode58(ix.data);
      const spec = PUMP_TRADES.find(([, prefix]) => prefix.every((byte, index) => bytes[index] === byte));
      if (spec) {
        const [direction, , mintIndex, walletIndex, quoteIndex] = spec;
        const mint = account(ix.accounts?.[mintIndex]), wallet = account(ix.accounts?.[walletIndex]);
        const quoteMint = quoteIndex === null ? 'SOL' : account(ix.accounts?.[quoteIndex]);
        if (mint && wallet && quoteMint && (!expectedMint || mint === expectedMint)) {
          trades.push({ mint, wallet, direction, quoteMint, signature, time: tx.blockTime || null });
        }
      }
      const decoded = decodeCreateData(ix.data), mint = account(ix.accounts?.[0]);
      if (decoded && mint && (!expectedMint || mint === expectedMint)) launch = {...decoded,mint};
    } catch { /* A malformed or different instruction must never establish a launch. */ }
  }
  const transfers = instructions.filter(ix=>ix.program==='system' && ix.parsed?.type==='transfer')
    .map(ix=>ix.parsed.info).filter(x=>typeof x.source==='string' && typeof x.destination==='string' && Number.isFinite(x.lamports));
  return { signature, signers, payer: keys[0]?.pubkey, launch, transfers, trades, time: tx.blockTime ? new Date(tx.blockTime*1000).toISOString() : undefined };
}
