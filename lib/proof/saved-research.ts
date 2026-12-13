import { lookupHref } from './lookup-links.mjs';
import type { Report } from './types';

export const TERMINAL_CASES_KEY = 'pot-terminal-saved';
export const LAUNCH_REPORTS_KEY = 'pot-watchlist-v1';

type CaseSummary = {
  id: string; historical?: boolean; kind: 'token' | 'wallet'; address: string; title: string; generatedAt: string;
  metadata?: Record<string, { iconUrl?: string; symbol?: string }>;
};

function readStored(key: string): unknown[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

export const guestCasesKey = 'pot-terminal-guest:v1';
export function caseShelf(address:string,full:boolean){
  // Unscoped records predate wallet-specific saves and belong to the previous Pro shelf.
  const primary=address?'pot-terminal-wallet:v1:'+address:guestCasesKey;
  const keys=address?[primary,guestCasesKey]:[primary];
  if(full&&address)keys.push(TERMINAL_CASES_KEY);
  return {primary,keys};
}

export function readTerminalCases(key=TERMINAL_CASES_KEY): CaseSummary[] {
  const stored = readStored(key);
  // Retire the exact built-in reference receipt. A new user-run scan of the
  // same token or wallet has its own id and remains eligible to be saved.
  const withoutPresets = stored.filter(value => {
    const row = value as { id?: unknown; example?: unknown } | null;
    return !row || (row.id !== 'POT-474363439-20' && row.example !== true);
  });
  if (withoutPresets.length !== stored.length) {
    try { localStorage.setItem(key, JSON.stringify(withoutPresets)); } catch { /* Reads still exclude retired presets. */ }
  }
  return withoutPresets.filter((value): value is CaseSummary => {
    const row = value as CaseSummary & { example?: boolean; events?: unknown[]; positions?: unknown[] };
    return !!row && !row.example && typeof row.title === 'string' && typeof row.id === 'string' &&
      typeof row.generatedAt === 'string' && !!lookupHref(row) && Array.isArray(row.events) && Array.isArray(row.positions);
  });
}

export function readLaunchReports(): Report[] {
  return readStored(LAUNCH_REPORTS_KEY).filter((value): value is Report => {
    const row = value as Report;
    return !!row && row.version === '0.1' && row.mode === 'live' && typeof row.name === 'string' &&
      !!lookupHref({ kind: 'token', address: row.address }) && Array.isArray(row.receipts) &&
      Array.isArray(row.actors) && Array.isArray(row.holders) && Array.isArray(row.coverage) && Array.isArray(row.warnings);
  });
}

export function caseCollection(key:string){
  if(key===guestCasesKey)return 'guest';
  return key===TERMINAL_CASES_KEY?'legacy':'wallet';
}

export function reopenDeviceCase(shelf:ReturnType<typeof caseShelf>,target:{kind:string;address:string},id:string|null,collection:string|null){
  // Old exact local bookmarks existed before cases were scoped to wallets.
  const keys=!collection && id && !shelf.keys.includes(TERMINAL_CASES_KEY)?[...shelf.keys,TERMINAL_CASES_KEY]:shelf.keys;
  for(const key of keys){
    if(collection && caseCollection(key)!==collection)continue;
    const found=readTerminalCases(key).find(row=>row.kind===target.kind&&row.address===target.address&&(!id||row.id===id));
    if(found)return found;
  }
}
