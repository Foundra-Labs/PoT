export type EvidenceStatus = 'observed' | 'inferred' | 'unknown';
export type Receipt = {
  id: string; title: string; status: EvidenceStatus; summary: string;
  detail: string; addresses: string[]; signature?: string; time?: string;
  source: string; sourceUrl?: string; limitation: string;
};
export type Actor = { id: string; label: string; address: string; role: string; status: EvidenceStatus; amount?: string; identity: string; receiptIds: string[] };
export type Report = {
  version: '0.1'; mode: 'demo' | 'live'; id: string; address: string;
  name: string; symbol: string; iconUrl?: string; generatedAt: string; launchFound: boolean;
  actors: Actor[]; receipts: Receipt[]; coverage: { label: string; available: boolean; note: string }[];
  market?: { price: number | null; liquidity: number | null; volume24h: number | null; url: string; dex: string; pairCreatedAt?: number };
  holders: { address: string; owner?: string; percentage: number | null }[];
  warnings: string[]; scannedSignatures: number;
  history?: {mint:string;name:string;symbol:string;signature:string;role:string;wallet:string;launched_at?:string}[];
  persisted?: boolean;
};
