import { rankBoughtTokens, rankWallets } from './active-wallets.mjs';
import type { ActivitySample } from './active-wallet-feed';
import { buyerEvidenceByMint, buyerMethodology, buyerSpend } from './buyer-evidence.mjs';
import { buyerOverlap, type BuyerOverlap } from './buyer-overlap';
import { readWalletTimelines, type WalletTimelines } from './buyer-timeline';
import { blockSampleCoverage } from './buyer-coverage.mjs';
import { analyzeEvidence, investigatePosts } from './mint-investigation';
import { getStore } from './runtime';
import { sha256 } from './store.mjs';
import { summarizeXEvidence } from './x-evidence-live';

export const mintPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function sampleEvidence(mint: string, sample: ActivitySample | null, rankedOnly = true) {
  if (!sample?.blocks.length) return null;
  const sampleTrades = rankedOnly ? sample.trades : sample.trades.filter(trade=>trade.mint===mint);
  const ranked = rankBoughtTokens(sampleTrades);
  const row = (rankedOnly ? ranked.slice(0,20) : ranked).find(row=>row.mint===mint);
  if (!row && rankedOnly) return null;
  const buys = buyerEvidenceByMint(sampleTrades, [mint]).get(mint) ?? [];
  const buyers = row?.buyers ?? 0;
  return {
    methodology: buyerMethodology, mint, symbol:sample.symbols[mint], name:sample.names?.[mint],
    observedAt: new Date(sample.blocks.at(-1)!.time * 1000).toISOString(),
    slots: sample.blocks.map(block => block.slot), requested: sample.requested,
    buyers, buys: row?.buys ?? 0,
    sells: row?.sells ?? rankWallets(sampleTrades.filter(trade=>trade.side==='sell')).reduce((sum,wallet)=>sum+wallet.sells,0), spend: buyerSpend(buys),
    overlap: buyerOverlap(mint, sample.trades, sample.symbols, sample.names ?? {}),
    trades: buys.slice(0, 8).map(({signature, wallet, slot, quote}) => ({signature, wallet, slot, quote})),
    buyerCoverage: blockSampleCoverage(sample, {
      observedBuyers: buyers,
      comparisonNote: 'This is one token from a shared block sample.',
      limitNote: buys.length > 8 ? `The receipt list shows 8 of ${buys.length} observed buys. The unique-buyer count uses every buy in the sample.` : undefined,
    }),
  };
}

type SampleEvidence = NonNullable<ReturnType<typeof sampleEvidence>>;
// Saved reports from before cross-mint overlap and timelines omit those fields.
export type ReportChain = Omit<SampleEvidence, 'overlap'> & { overlap?: BuyerOverlap; timelines?: WalletTimelines };

export async function mintSampleWithHistory(mint: string, sample: ActivitySample | null, rankedOnly = true) {
  const chain = sampleEvidence(mint, sample, rankedOnly);
  if (!chain || !sample) return null;
  const wallets = [...new Set(chain.trades.map(trade => trade.wallet))];
  const timelines = await readWalletTimelines(getStore(), mint, wallets, sample);
  return { ...chain, timelines };
}

export async function saveMintReport(chain: ReportChain, action: 'save'|'investigate'|'ticker') {
  const store = getStore();
  const observed = chain.trades.map(trade => ({ signature: trade.signature, wallet: trade.wallet, side: 'buy' as const, mint: chain.mint, status: 'observed' as const }));
  const social = action === 'save' ? null : await investigatePosts(chain.mint, chain.symbol, true, observed);
  const [grok, xSummary] = await Promise.all([
    social && social.summary.exactCoverage !== 'unavailable'
      ? analyzeEvidence(chain.mint, {buyers:chain.buyers, buys:chain.buys, slots:chain.slots, spend:chain.spend}, social).catch(() => ({status:'unavailable' as const})) : null,
    social ? summarizeXEvidence(social.evidence).catch(() => ({status:'unavailable' as const, error:'Grok summary unavailable.'})) : null,
  ]);
  const report = {chain, social, grok, xSummary};
  const id = await sha256(report);
  const savedAt = new Date().toISOString(), key = 'mint-investigation:' + id;
  const saved = await store.run('INSERT OR IGNORE INTO system_state(key,value_json,updated_at) VALUES(?,?,?)',
    key, JSON.stringify({...report, savedAt}), savedAt);
  return {id, report:saved.meta.changes === 1 ? {...report, savedAt} : await store.getState(key)};
}
