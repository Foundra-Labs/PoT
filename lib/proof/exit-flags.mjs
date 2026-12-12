import { PUMP_PROGRAM } from './core.mjs';
import { resolvedAccountKeys } from './transaction-accounts.mjs';
import { PUMP_SWAP, readActivity } from './terminal.mjs';
import { directTokenTransfers, exitRoutesFor, recipientSales, EXIT_WINDOW } from './exit-trails.mjs';

const hour = 3600000;
const recent = (time, now) => Number.isFinite(time) && time > now - hour && time <= now;

// Work backwards from a decoded sale so quiet wallets never need to be polled.
export async function sampleExitFlags(rpc, clock = Date.now) {
  let missed = 0;
  const read = async (method, params) => {
    try {
      const data = await rpc(method, params);
      if (method === 'getSignaturesForAddress' ? !Array.isArray(data) : !data?.meta || !data?.transaction?.message)
        throw Error('Incomplete response');
      return data;
    } catch { missed++; return null; }
  };
  const page = (address, before) => read('getSignaturesForAddress', [address,
    { commitment: 'finalized', limit: before ? 8 : 12, ...(before ? { before } : {}) }]);
  const cache = new Map();
  const record = async signature => {
    if (!cache.has(signature)) cache.set(signature, read('getTransaction', [signature, {
      encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1,
    }]));
    const tx = await cache.get(signature);
    if (!tx || tx.meta.err || tx.transaction.signatures?.[0] !== signature) return null;
    return { signature, tx };
  };
  const pages = await Promise.all([page(PUMP_PROGRAM), page(PUMP_SWAP)]);
  const now = clock();
  const sigs = [...new Set(pages.flatMap(rows => (rows || []).filter(row =>
    row.err === null && recent(row.blockTime * 1000, now)).slice(0, 4).map(row => row.signature)))];
  const records = (await Promise.all(sigs.map(record))).filter(Boolean);
  const sales = readActivity(records).events.filter(event => event.side === 'sell' && event.status === 'observed'
    && recent(Date.parse(event.time), now) && [ 'Pump.fun', 'PumpSwap' ].includes(event.venue));
  const checked = [], flags = [];
  for (const sale of sales.slice(0, 3)) {
    const { tx } = records.find(row => row.signature === sale.signature);
    const balances = tx.meta.preTokenBalances || [];
    const account = balances.find(row => row.owner === sale.wallet && row.mint === sale.mint &&
      BigInt(row.uiTokenAmount.amount) > BigInt((tx.meta.postTokenBalances || [])
        .find(after => after.accountIndex === row.accountIndex)?.uiTokenAmount?.amount ?? '0'));
    const destination = resolvedAccountKeys(tx)?.[account?.accountIndex]?.pubkey;
    if (!destination) { missed++; continue; }
    const history = await page(destination, sale.signature);
    if (!history) continue;
    const end = Date.parse(sale.time) / 1000;
    const prior = history.filter(row => row.err === null && row.blockTime >= end - EXIT_WINDOW &&
      row.blockTime <= end && row.signature !== sale.signature).slice(0, 4);
    const before = (await Promise.all(prior.map(row => record(row.signature)))).filter(Boolean);
    if (prior.length && !before.length) continue;
    checked.push({ id: sale.id, time: sale.time });
    const sends = before.flatMap(row => row.tx.transaction.message.accountKeys.filter(key => key.signer)
      .flatMap(key => directTokenTransfers(key.pubkey, [row])))
      .filter(send => send.destination === destination && send.recipient === sale.wallet && send.mint === sale.mint);
    const transfers = exitRoutesFor(sends).flatMap(route => route.transfers);
    for (const transfer of transfers) {
      const [match] = recipientSales(transfer, [sale], end);
      if (match) flags.push({ transfer, sale: match });
    }
  }
  const available = pages.some(rows => rows?.some(row => recent(row.blockTime * 1000, now))) &&
    (records.length > 0 || sigs.length === 0);
  return { at: clock(), status: !available ? 'unavailable' : missed || pages.some(rows => !rows?.some(row => recent(row.blockTime * 1000, now))) ? 'partial' : 'sampled',
    receipts: records.map(row => ({ signature: row.signature, time: row.tx.blockTime * 1000 })), checked, flags };
}

export function exitFlagSummary(samples, now = Date.now()) {
  const receipts = new Set(), checked = new Set(), sales = new Set(), recipients = new Set(), pairs = new Map();
  const fast = new Set(), emptied = new Set();
  let latestDataAt = null;
  for (const sample of samples) {
    if (!recent(sample.at, now) || sample.status === 'unavailable') continue;
    latestDataAt = Math.max(latestDataAt ?? 0, sample.at);
    for (const row of sample.receipts) if (recent(row.time, now)) receipts.add(row.signature);
    for (const row of sample.checked) if (recent(Date.parse(row.time), now)) checked.add(row.id);
    for (const flag of sample.flags) {
      const { transfer, sale } = flag;
      if (!recent(Date.parse(sale.time), now)) continue;
      sales.add(sale.id); recipients.add(sale.wallet);
      if (sale.delay <= 60) fast.add(sale.id);
      if (sale.after === 0) emptied.add(sale.id);
      pairs.set(transfer.signature + ':' + sale.id, flag);
    }
  }
  const flags = [...pairs.values()].sort((a,b) => b.sale.slot - a.sale.slot || b.transfer.slot - a.transfer.slot);
  return { latestDataAt, receipts: receipts.size, checked: checked.size, sales: sales.size, recipients: recipients.size,
    fast: fast.size, emptied: emptied.size, pairs: pairs.size, flags: flags.slice(0, 12) };
}
