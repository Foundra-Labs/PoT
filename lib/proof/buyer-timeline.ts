import type { ActivitySample } from './active-wallet-feed';

type Trade = Pick<ActivitySample['trades'][number], 'mint'|'wallet'|'side'|'signature'|'slot'|'index'>;
type Sample = { checkedAt: number; blocks: ActivitySample['blocks']; trades: Trade[] };
type TimelineEvent = { signature: string; side: 'buy'|'sell'; slot: number; index: number|null; utc: string; sample: number };
const lookbackMs = 10 * 60_000;
const priorLimit = 7;
const receiptLimit = 20;
const byPosition = (a: TimelineEvent, b: TimelineEvent) =>
  a.slot - b.slot || (a.index ?? Infinity) - (b.index ?? Infinity) || a.signature.localeCompare(b.signature) || a.side.localeCompare(b.side);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

export function walletTimelines(mint: string, wallets: string[], anchor: Sample, prior: Sample[], archiveAvailable = true) {
  const ledger = new Map([...new Set(wallets)].map(wallet => [wallet, {
    events: new Map<string, TimelineEvent>(), firstBuy: null as TimelineEvent|null,
    firstWindowLastSlot: null as number|null, repeatBuy: null as TimelineEvent|null,
  }]));
  const latestTime = Math.max(...anchor.blocks.map(block => block.time));
  const latestSlot = Math.max(...anchor.blocks.map(block => block.slot));
  const covered = new Map<number,number>();
  const sampleStamps = new Set<number>();
  let samples = 0;
  let distinctWindows = 0;
  const recent = prior.filter(s => s.checkedAt < anchor.checkedAt && s.checkedAt >= anchor.checkedAt - lookbackMs)
    .sort((a,b) => b.checkedAt - a.checkedAt).slice(0, priorLimit).reverse();
  for (const sample of [...recent, anchor]) {
    if (sampleStamps.has(sample.checkedAt)) continue;
    sampleStamps.add(sample.checkedAt);
    const blocks = new Map(sample.blocks.filter(b => Number.isSafeInteger(b.slot) && b.slot <= latestSlot &&
      Number.isFinite(b.time) && b.time >= latestTime - lookbackMs / 1000 && b.time <= latestTime).map(b => [b.slot,b.time]));
    if (!blocks.size) continue;
    samples++;
    if ([...blocks.keys()].some(slot => !covered.has(slot))) distinctWindows++;
    for (const [slot,time] of blocks) covered.set(slot,time);
    const newBuys = new Map<string,TimelineEvent[]>();
    for (const trade of sample.trades) {
      const wallet = ledger.get(trade.wallet), time = blocks.get(trade.slot);
      if (!wallet || trade.mint !== mint || time == null || !trade.signature || (trade.side !== 'buy' && trade.side !== 'sell')) continue;
      const key = trade.side + ':' + trade.signature;
      if (wallet.events.has(key)) continue;
      const event: TimelineEvent = {signature:trade.signature, side:trade.side, slot:trade.slot, index:trade.index, utc:iso(time), sample:sample.checkedAt};
      wallet.events.set(key,event);
      if (event.side === 'buy') {
        const buys = newBuys.get(trade.wallet) ?? [];
        buys.push(event);
        newBuys.set(trade.wallet,buys);
      }
    }
    for (const [address,buys] of newBuys) {
      const wallet = ledger.get(address)!;
      buys.sort(byPosition);
      if (wallet.firstWindowLastSlot === null) {
        wallet.firstBuy = buys[0];
        wallet.firstWindowLastSlot = Math.max(...blocks.keys());
      } else if (!wallet.repeatBuy) {
        const lastSlot = wallet.firstWindowLastSlot;
        wallet.repeatBuy = buys.find(buy => buy.slot > lastSlot) ?? null;
      }
    }
  }
  const rows = Array.from(ledger, ([wallet, data]) => {
    const events = [...data.events.values()].sort(byPosition);
    const buys = events.filter(e => e.side === 'buy').length;
    const witnesses = data.repeatBuy && data.firstBuy ? [data.firstBuy,data.repeatBuy] : [];
    const retained = [...new Set([...witnesses,...events.slice().reverse()])].slice(0,receiptLimit);
    return {wallet, buys, sells:events.length-buys, repeat:!!data.repeatBuy,
      from:events[0]?.utc ?? null, to:events.at(-1)?.utc ?? null,
      witnesses:witnesses.map(e=>e.signature), events:retained.sort(byPosition)};
  });
  const times = [...covered.values()];
  return {mint, samples, distinctSlots:covered.size, from:times.length ? iso(Math.min(...times)) : null,
    to:times.length ? iso(Math.max(...times)) : null, archiveAvailable, comparable:distinctWindows > 1, rows};
}

export type WalletTimelines = ReturnType<typeof walletTimelines>;

type ArchiveStore = { all: (sql: string, ...args: any[]) => Promise<any[]> };

// Read the existing bounded sample ring. Transfer only the report's mint and receipt wallets out of D1.
export async function readWalletTimelines(store: ArchiveStore, mint: string, wallets: string[], anchor: Sample) {
  if (!wallets.length) return walletTimelines(mint, wallets, anchor, []);
  let prior: Sample[];
  try {
    const rows = await store.all(`WITH recent AS MATERIALIZED (
      SELECT value_json, json_extract(value_json,'$.checkedAt') AS stamp FROM system_state
      WHERE key GLOB 'buyer-sample:v1:*' AND json_extract(value_json,'$.checkedAt') >= ?
        AND json_extract(value_json,'$.checkedAt') < ? ORDER BY stamp DESC LIMIT ?
    ) SELECT stamp, json_extract(value_json,'$.blocks') AS blocks, (
      SELECT json_group_array(json_object('wallet',t.value->>'wallet','mint',t.value->>'mint',
        'side',t.value->>'side','signature',t.value->>'signature','slot',t.value->>'slot','index',t.value->>'index'))
      FROM json_each(recent.value_json,'$.trades') t WHERE t.value->>'mint' = ?
        AND t.value->>'wallet' IN (SELECT value FROM json_each(?))
    ) AS trades FROM recent`, anchor.checkedAt-lookbackMs,anchor.checkedAt,priorLimit,mint,JSON.stringify(wallets));
    prior = rows.map(row => ({
      checkedAt: Number(row.stamp),
      blocks: JSON.parse(row.blocks).map((block: { slot: number; time: number }) => ({ slot: Number(block.slot), time: Number(block.time) })),
      // SQLite ->> yields text. Repeat detection compares slots numerically.
      trades: JSON.parse(row.trades || '[]').map((trade: { mint: string; wallet: string; side: string; signature: string; slot: number | string; index?: number | string | null }) => ({
        mint: trade.mint, wallet: trade.wallet, side: trade.side, signature: trade.signature,
        slot: Number(trade.slot),
        index: trade.index == null || trade.index === '' ? null : Number(trade.index),
      })),
    }));
  } catch {
    return walletTimelines(mint,wallets,anchor,[],false);
  }
  return walletTimelines(mint,wallets,anchor,prior);
}
