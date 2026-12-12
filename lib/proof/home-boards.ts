import type { buyerSpend } from './buyer-evidence.mjs';
import type { uniqueBuyerCoverage } from './buyer-coverage.mjs';
import type { TokenPostSummary } from './x-search';
export type BoardId = 'buying' | 'movers' | 'kols' | 'launches';
export type HomeRow = {
  social?: TokenPostSummary; spend?: ReturnType<typeof buyerSpend>;
  address: string; name?: string; mint?: string; symbol?: string; icon?: string; href: string;
  observedAt?: number; priceUsd?: number; fdv?: number; ageSeconds?: number; turnover?: number; change5m?: number; change1h?: number; buyShare?: number; sellers?: number;
  volume?:number; delay?:number; marketCap?:number; change24h?:number; share?:number; sourceUrl?:string; signature?:string; buys?: number; sells?: number; buyers?: number; change?: number; liquidity?: number; event?: string; time?: number;
};
export type HomeBoard = {rows: HomeRow[]; asOf: number; source: string; partial?: boolean; buyerCoverage?: ReturnType<typeof uniqueBuyerCoverage>; xSearchConfigured?: boolean; sampleSlots?: number[]; samplePlan?: {tip:number;stride:number;window:number;slots:number[]}; sampleId?: number; requestedBlocks?: number};
