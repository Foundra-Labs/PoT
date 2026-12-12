import { tokenImageAddress, type TokenNetwork } from './token-metadata';

export type TradePlatform = 'gmgn' | 'jupiter';
export type TradeSide = 'buy' | 'sell';
export type ReferralSettings = { gmgnCode: string; savedAt: string | null; partnerEnabled?: boolean };
export const referralStateKey = 'settings:trading-referrals:v1';
export const gmgnReferralHelp = 'https://docs.gmgn.ai/index/referral-link';
export const gmgnReferralDashboard = 'https://gmgn.ai/referral?chain=sol';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const codePattern = /^[A-Za-z0-9]{2,64}$/;
const invalidCode = 'Enter your GMGN referral code or a referral link from GMGN or its official bot.';

export function parseReferralCode(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512) throw new Error(invalidCode);
  const input = value.trim();
  if (!input) return '';
  if (codePattern.test(input)) return input;
  let url: URL;
  try { url = new URL(input); } catch { throw new Error(invalidCode); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) throw new Error(invalidCode);
  let code: string | undefined;
  if (url.hostname === 'gmgn.ai') {
    if (url.searchParams.getAll('ref').length > 1) throw new Error(invalidCode);
    code = url.searchParams.get('ref') ?? undefined;
    if (!code) code = /^\/r\/([A-Za-z0-9]+)\/?$/.exec(url.pathname)?.[1];
    if (!code) code = /^\/(?:sol|bsc|eth|base|tron|blast)\/(?:token|address)\/([A-Za-z0-9]+)_/.exec(url.pathname)?.[1];
  } else if (url.hostname === 't.me' && /^\/(?:gmgnaibot|GMGN_sol_bot|GMGN_bsc_bot)$/.test(url.pathname)) {
    if (url.searchParams.getAll('start').length !== 1) throw new Error(invalidCode);
    code = /^i_([A-Za-z0-9]+)(?:_(?:sol|bsc|c)_[A-Za-z0-9]+)?$/.exec(url.searchParams.get('start') ?? '')?.[1];
  }
  if (!code || !codePattern.test(code)) throw new Error(invalidCode);
  return code;
}

export function readReferralSettings(value: unknown, configuredCode = ''): ReferralSettings {
  if (value == null) return { gmgnCode: parseReferralCode(configuredCode), savedAt: null };
  const row = value as Partial<ReferralSettings>;
  if (typeof row.gmgnCode !== 'string' || (row.gmgnCode && !codePattern.test(row.gmgnCode))) throw new Error('Referral settings are unavailable.');
  return { gmgnCode: row.gmgnCode, savedAt: typeof row.savedAt === 'string' ? row.savedAt : null, ...(typeof row.partnerEnabled==='boolean'?{partnerEnabled:row.partnerEnabled}:{}) };
}

export function tradeTarget(network: unknown, mint: unknown, platform: unknown, side: unknown = 'buy') {
  if ((network !== 'solana' && network !== 'bsc') || (platform !== 'gmgn' && platform !== 'jupiter') ||
      (side !== 'buy' && side !== 'sell') || (platform === 'jupiter' && network !== 'solana')) return null;
  const address = tokenImageAddress(network, mint);
  return address ? { network, mint: address, platform, side } as const : null;
}

export function tradeHref(network: TokenNetwork, mint: string, platform: TradePlatform, side: TradeSide = 'buy') {
  const target = tradeTarget(network, mint, platform, side);
  if (!target) return undefined;
  return '/api/trade?' + new URLSearchParams(target);
}

export function tradeDestination(target: NonNullable<ReturnType<typeof tradeTarget>>, gmgnCode = '') {
  if (!tradeTarget(target.network, target.mint, target.platform, target.side)) throw new Error('Invalid trade target.');
  if (gmgnCode && !codePattern.test(gmgnCode)) throw new Error('Referral settings are unavailable.');
  if (target.platform === 'gmgn') {
    const chain = target.network === 'solana' ? 'sol' : 'bsc';
    return 'https://gmgn.ai/' + chain + '/token/' + (gmgnCode ? gmgnCode + '_' : '') + target.mint;
  }
  const quote = target.mint === SOL ? USDC : SOL;
  const [input, output] = target.side === 'buy' ? [quote, target.mint] : [target.mint, quote];
  return 'https://jup.ag/swap?' + new URLSearchParams({ buy: output, sell: input });
}
