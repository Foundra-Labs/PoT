import { readFileSync } from 'node:fs';
import { directTokenTransfers } from './exit-trails.mjs';
import { reconcileSale } from './sale-attribution.mjs';
import { sealEvidencePacket, sha256Bytes, solanaBytes } from './evidence-packet.mjs';
import { supplyFromReads } from './supply-read.mjs';

function recordedSupply(name, mint) {
  const bytes = readBytes(new URL(`./fixtures/${name}`, import.meta.url));
  const text = new TextDecoder().decode(bytes);
  if (text.toLowerCase().includes(['api', 'key'].join('-'))) throw new Error('Supply fixture contains an endpoint.');
  const snapshot = JSON.parse(text);
  if (snapshot.mint !== mint) throw new Error('Supply fixture mint does not match.');
  return supplyFromReads(mint, snapshot);
}

export const ABR_MINT = 'hGenTvzmwK6VxwCsNXabhmrdiByCpENiyyxFyNYpump';
export const DOLLY_MINT = '84JHe1viQV8LXbrQBa328c7yacv8X7phWGaKFuxhpump';
const IDS = new Map([['abr', 'abr'], ['dolly', 'dolly'], [ABR_MINT, 'abr'], [DOLLY_MINT, 'dolly']]);

export function resolveGuestCaseId(id) {
  if (id === 'abr' || id === 'dolly') return id;
  if (typeof id !== 'string' || !solanaBytes(id, 32)) return null;
  return IDS.get(id) ?? null;
}

const unknown = (id, label, reason) => ({ id, label, status: 'unknown', value: null, unit: null, citations: [], reason });
const cite = (signature, slot) => [{ signature, slot }];

function decimalAdd(left, right) {
  const split = value => {
    if (!/^\d+(\.\d+)?$/.test(value)) throw new Error('Amount is not a decimal string.');
    const [whole, frac = ''] = value.split('.');
    return { whole, frac };
  };
  const a = split(left), b = split(right), scale = Math.max(a.frac.length, b.frac.length);
  const sum = BigInt(a.whole + a.frac.padEnd(scale, '0')) + BigInt(b.whole + b.frac.padEnd(scale, '0'));
  const digits = sum.toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const frac = scale ? digits.slice(-scale).replace(/0+$/, '') : '';
  return frac ? `${whole}.${frac}` : whole;
}

function uiFromRaw(raw, decimals) {
  const digits = raw.replace(/^0+/, '') || '0';
  const padded = digits.padStart(decimals + 1, '0');
  const whole = padded.slice(0, padded.length - decimals);
  const frac = decimals ? padded.slice(-decimals).replace(/0+$/, '') : '';
  return frac ? `${whole}.${frac}` : whole;
}

function readBytes(url) {
  return readFileSync(url);
}

async function buildAbr() {
  const bytes = readBytes(new URL('./fixtures/abr-buyer-sample.json', import.meta.url));
  const text = new TextDecoder().decode(bytes);
  const report = JSON.parse(text);
  if (report.mint !== ABR_MINT || report.symbol !== 'ABR' || !Array.isArray(report.trades) || !report.trades.length) {
    throw new Error('ABR fixture does not match the guest case.');
  }
  const figures = [];
  const citations = [];
  let quoted = '0';
  report.trades.forEach((trade, index) => {
    if (!solanaBytes(trade.signature, 64) || !solanaBytes(trade.wallet, 32) || !Number.isSafeInteger(trade.slot)) {
      throw new Error('ABR trade is missing a signature, wallet, or slot.');
    }
    const at = text.indexOf(trade.signature);
    if (at < 0 || text.indexOf(trade.signature, at + trade.signature.length) !== -1) throw new Error('ABR signature is not unique in the file.');
    const slice = text.slice(at, at + 500);
    if (!slice.includes(`"slot": ${trade.slot}`)) throw new Error('ABR slot is not next to its signature.');
    const quote = slice.match(/"asset": "([A-Z]{2,6})",\s*"amount": ([0-9]+(?:\.[0-9]+)?),\s*"direction": "spent"/);
    if (!quote) throw new Error('ABR quote amount is not in the saved receipt.');
    citations.push({ signature: trade.signature, slot: trade.slot });
    quoted = decimalAdd(quoted, quote[2]);
    figures.push({
      id: `buy:${index}`, label: 'Quote spent', status: 'cited', value: quote[2], unit: quote[1].toLowerCase(),
      citations: cite(trade.signature, trade.slot), reason: 'Quote amount recorded on this buy receipt.',
    });
    figures.push({
      id: `buyer:${index}`, label: 'Buying account', status: 'cited', value: trade.wallet, unit: 'account',
      citations: cite(trade.signature, trade.slot), reason: 'Account on this buy receipt. An account is not a name.',
    });
  });
  const listed = new Set(Array.isArray(report.slots) ? report.slots : []);
  const citedSlots = new Set(citations.map(row => row.slot));
  figures.push(
    { id: 'cited-buys', label: 'Cited buy receipts', status: 'derived', value: String(citations.length), unit: 'receipts', citations, reason: 'Count of cited buy receipts in this packet.' },
    { id: 'quote-sum', label: 'Quoted spend in the cited receipts', status: 'derived', value: quoted, unit: 'sol', citations, reason: 'Sum of the cited quote amounts.' },
    unknown('sells', 'Sells', 'The saved sample has no sell signature.'),
    unknown('accounts-examined', 'Accounts examined', 'The saved sample does not record how many accounts were read.'),
    unknown('unresolved-units', 'Unresolved units', 'The saved sample does not record an unresolved token quantity.'),
    unknown('chain-time', 'Chain time', 'The trade list has no block time.'),
  );
  if ([...listed].some(slot => !citedSlots.has(slot))) {
    figures.push(unknown('uncited-slots', 'Sample slots without a receipt', 'The saved sample names returned slots. Slots without a trade receipt are not shown.'));
  }
  const packet = await sealEvidencePacket({
    packetVersion: 3,
    supply: recordedSupply('supply-abr.json', ABR_MINT),
    original: { status: 'recorded', digest: await sha256Bytes(bytes), byteLength: bytes.byteLength, source: 'abr-buyer-sample.json' },
    subject: { chain: 'solana', mint: ABR_MINT, symbol: 'ABR', name: null, pool: null },
    coverage: {},
    figures,
  });
  const start = String(packet.coverage.slotStart), end = String(packet.coverage.slotEnd), count = packet.figures.find(row => row.id === 'cited-buys').value;
  const headline = [
    { value: count }, { text: ' cited buy receipts in slots ' }, { value: start }, { text: '–' }, { value: end }, { text: '.' },
  ];
  return {
    id: 'abr', heading: 'ABR buyer sample', title: 'ABR case · Proof of Touch',
    imageAlt: 'Proof of Touch ABR case card',
    description: headline, headline,
    lede: 'Each quote is the amount on that receipt. This sample is not every buyer of the mint. A wallet address is an account, not a person or a social account.',
    cardLines: [report.symbol, `${count} CITED BUY RECEIPTS`, `SLOTS ${start}-${end}`, 'ACCOUNTS EXAMINED: UNKNOWN', 'UNRESOLVED UNITS: UNKNOWN'],
    packet,
  };
}

function balance(tx, area, account, mint) {
  const keys = tx.transaction?.message?.accountKeys || [];
  const row = (tx.meta?.[area] || []).find(item => {
    const key = keys[item.accountIndex];
    return (typeof key === 'string' ? key : key?.pubkey) === account && item.mint === mint;
  });
  const amount = row?.uiTokenAmount?.amount;
  const decimals = row?.uiTokenAmount?.decimals;
  const ui = row?.uiTokenAmount?.uiAmountString;
  if (typeof amount !== 'string' || !/^\d{1,20}$/.test(amount) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  return { amount, decimals, ui: typeof ui === 'string' && ui === uiFromRaw(amount, decimals) ? ui : null };
}

function receipt(tx, signature) {
  const recorded = tx?.transaction?.signatures?.[0];
  if (recorded !== signature || !solanaBytes(signature, 64) || !Number.isSafeInteger(tx.slot) || tx.slot < 0) return null;
  if (!Number.isSafeInteger(tx.blockTime) || tx.blockTime <= 0) return null;
  return { signature, slot: tx.slot, blockTime: tx.blockTime };
}

async function buildDolly() {
  const bytes = readBytes(new URL('../../tests/fixtures/historical-reference/receipts.json', import.meta.url));
  const archive = JSON.parse(new TextDecoder().decode(bytes));
  const transferTx = archive.transfer?.tx, saleTx = archive.sale?.tx, laterTx = archive.laterSale?.tx;
  const transferReceipt = receipt(transferTx, archive.transfer?.signature);
  const saleReceipt = receipt(saleTx, archive.sale?.signature);
  const laterReceipt = receipt(laterTx, archive.laterSale?.signature);
  if (!transferReceipt || !saleReceipt || !laterReceipt) throw new Error('DOLLY archive is missing a signature or slot.');
  const senderKey = transferTx.transaction.message.accountKeys.find(key => key?.signer)?.pubkey;
  const [transfer] = directTokenTransfers(senderKey, [archive.transfer]);
  if (!transfer || transfer.mint !== DOLLY_MINT || transfer.signature !== transferReceipt.signature || transfer.slot !== transferReceipt.slot) {
    throw new Error('DOLLY transfer did not decode.');
  }
  const mint = transfer.mint, account = transfer.destination;
  const before = balance(transferTx, 'preTokenBalances', account, mint);
  const after = balance(transferTx, 'postTokenBalances', account, mint);
  if (!before || !after || before.decimals !== after.decimals) throw new Error('DOLLY transfer balances are incomplete.');
  const received = (BigInt(after.amount) - BigInt(before.amount)).toString();
  if (received.startsWith('-') || received === '0') throw new Error('DOLLY transfer amount is not a credit.');
  const figures = [
    { id: 'prior-raw', label: 'Balance before the transfer', status: 'cited', value: before.amount, unit: 'raw-units', citations: cite(transferReceipt.signature, transferReceipt.slot), reason: 'Token balance on the destination account before this transfer.' },
    { id: 'received-raw', label: 'Units credited by the transfer', status: 'derived', value: received, unit: 'raw-units', citations: cite(transferReceipt.signature, transferReceipt.slot), reason: 'Destination balance after this transfer minus the balance before it.' },
    { id: 'transfer-time', label: 'Transfer block time', status: 'cited', value: String(transferReceipt.blockTime), unit: 'unix-seconds', citations: cite(transferReceipt.signature, transferReceipt.slot), reason: 'Block time recorded on the transfer.' },
    { id: 'source-account', label: 'Transfer source account', status: 'cited', value: transfer.source, unit: 'account', citations: cite(transferReceipt.signature, transferReceipt.slot), reason: 'Account that signed the transfer. An account is not a name.' },
    { id: 'destination-account', label: 'Destination token account', status: 'cited', value: account, unit: 'account', citations: cite(transferReceipt.signature, transferReceipt.slot), reason: 'Token account credited by the transfer.' },
  ];
  if (before.ui) figures.push({ id: 'prior-ui', label: 'Balance before the transfer, decimal', status: 'cited', value: before.ui, unit: 'tokens', citations: cite(transferReceipt.signature, transferReceipt.slot), reason: 'Decimal balance recorded on the transfer. It matches the raw balance.' });
  const sales = [
    ['first-sale', saleReceipt, saleTx, []],
    ['later-sale', laterReceipt, laterTx, [saleReceipt.signature]],
  ];
  for (const [name, row, tx, between] of sales) {
    const pre = balance(tx, 'preTokenBalances', account, mint);
    const post = balance(tx, 'postTokenBalances', account, mint);
    if (!pre || !post || pre.decimals !== before.decimals) throw new Error('DOLLY sale balances are incomplete.');
    const dropped = (BigInt(pre.amount) - BigInt(post.amount)).toString();
    const records = between.length ? [saleTx] : [];
    const reconciled = reconcileSale(transfer, transferTx, tx, between, records);
    const citations = [transferReceipt, row, ...between.map(signature => saleReceipt)].filter((item, index, list) => list.findIndex(other => other.signature === item.signature) === index)
      .map(item => ({ signature: item.signature, slot: item.slot }));
    figures.push(
      { id: `${name}-before`, label: 'Balance before the later transaction', status: 'cited', value: pre.amount, unit: 'raw-units', citations: cite(row.signature, row.slot), reason: 'Token balance on the same account before this transaction.' },
      { id: `${name}-after`, label: 'Balance after the later transaction', status: 'cited', value: post.amount, unit: 'raw-units', citations: cite(row.signature, row.slot), reason: 'Token balance on the same account after this transaction.' },
      { id: `${name}-drop`, label: 'Balance drop', status: 'derived', value: dropped, unit: 'raw-units', citations: cite(row.signature, row.slot), reason: 'Balance before this transaction minus the balance after it.' },
      { id: `${name}-time`, label: 'Later transaction block time', status: 'cited', value: String(row.blockTime), unit: 'unix-seconds', citations: cite(row.signature, row.slot), reason: 'Block time recorded on this transaction.' },
    );
    if (reconciled.status === 'verified' && reconciled.saleRaw === dropped && reconciled.account === account) {
      figures.push(
        { id: `${name}-min`, label: 'Lower bound from the transfer inside this drop', status: 'derived', value: reconciled.minRaw, unit: 'raw-units', citations, reason: 'Lowest units from the cited transfer that the balance drop can contain. A prior balance keeps this from being the whole drop.' },
        { id: `${name}-max`, label: 'Upper bound from the transfer inside this drop', status: 'derived', value: reconciled.maxRaw, unit: 'raw-units', citations, reason: 'Highest units from the cited transfer that the balance drop can contain.' },
      );
    } else {
      figures.push(unknown(`${name}-range`, 'Units from the transfer inside this drop', 'The receipts do not support a range for this balance drop.'));
    }
  }
  figures.push(
    unknown('accounts-examined', 'Accounts examined', 'This replay does not record a holder-account census.'),
    unknown('unresolved-units', 'Unresolved units', 'No single unresolved-unit total is recorded. A range is not one quantity.'),
    unknown('token-symbol', 'Token symbol', 'The archived transactions do not include a token symbol.'),
    unknown('quote-proceeds', 'Quote proceeds', 'This packet does not cite a quote-proceeds amount.'),
  );
  const packet = await sealEvidencePacket({
    packetVersion: 3,
    supply: recordedSupply('supply-dolly.json', DOLLY_MINT),
    original: { status: 'recorded', digest: await sha256Bytes(bytes), byteLength: bytes.byteLength, source: 'historical-receipts.json' },
    subject: { chain: 'solana', mint: DOLLY_MINT, symbol: null, name: null, pool: null },
    coverage: {},
    figures,
  });
  const slot = String(transferReceipt.slot);
  const lower = packet.figures.find(row => row.id === 'first-sale-min')?.value ?? null;
  const headline = [
    { text: 'The destination account already held this mint before the transfer at slot ' },
    { value: slot },
    { text: '. Later balance drops do not show which units were spent.' },
  ];
  const cardLines = ['DOLLY', 'PRIOR BALANCE ON CITED TRANSFER', 'SOLD UNITS ARE A RANGE', `SLOTS ${packet.coverage.slotStart}-${packet.coverage.slotEnd}`, 'ACCOUNTS EXAMINED: UNKNOWN', 'UNRESOLVED UNITS: UNKNOWN'];
  if (lower != null) cardLines.splice(3, 0, `LOWER BOUND ${lower}`);
  return {
    id: 'dolly', heading: 'DOLLY prior-balance fixture', title: 'DOLLY case · Proof of Touch',
    imageAlt: 'Proof of Touch DOLLY case card',
    description: headline, headline,
    lede: 'The account already held this mint, so a later balance drop does not establish that the transferred units were the units spent. Wallet addresses are accounts, not names or social accounts.',
    cardLines, packet,
  };
}

let pending;
export function loadGuestCases() {
  if (!pending) pending = Promise.all([buildAbr(), buildDolly()]).then(([abr, dolly]) => ({ abr, dolly }));
  return pending;
}

export async function guestCase(id) {
  const cases = await loadGuestCases();
  return cases[id] ?? null;
}
