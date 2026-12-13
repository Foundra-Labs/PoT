import { decode58 } from './core.mjs';
import { fetchPublicMarket, ProviderRateLimitError, retainMarketTask, retryAfterSeconds } from './gecko-transport.mjs';
import type { Bond, SetupNetwork } from './newly-bonded';
import { loadSetupRisk, type SetupRisk } from './setup-risk';
import { collectDexScannerSearch, collectScannerPools, isScannerNetwork, type ScannerToken } from './token-scanner';

export type TokenBriefTarget = { network: SetupNetwork; mint: string; pool: string };
export type TokenBriefCheck = {
  id: string; title: string; detail: string; level: 'concern' | 'watch' | 'unknown' | 'observed';
  source?: string; url?: string;
};
export type TokenBriefSource = {
  id: string; label: string; status: 'ok' | 'partial' | 'unavailable' | 'unsupported';
  url: string; checkedAt: number; detail: string;
  attempts?: { provider: 'GeckoTerminal' | 'DEX Screener'; status: 'ok' | 'partial' | 'unavailable';
    url: string; checkedAt: number; detail: string }[];
};
type PoolReading = {
  provider: 'GeckoTerminal' | 'DEX Screener'; checkedAt: number; priceUsd: number | null;
  liquidity: number | null;
  volume: ScannerToken['volume']; txns: ScannerToken['txns'];
};
function poolReading(provider: PoolReading['provider'], row: ScannerToken): PoolReading {
  return { provider, checkedAt: row.checkedAt, priceUsd: row.priceUsd, liquidity: row.liquidity,
    volume: row.volume, txns: row.txns };
}
export type TokenBrief = {
  poolReadings?: PoolReading[];
  version: 'token-brief-v1'; target: TokenBriefTarget; fetchedAt: number; cacheExpiresAt: number; cached: boolean;
  status: 'complete' | 'partial' | 'unavailable'; market: ScannerToken | null;
  checks: TokenBriefCheck[]; sources: TokenBriefSource[]; coverage: { available: number; total: number };
  limitations: string[]; billing: { mode: 'preview'; creditsCharged: 0 };
  execution: { durationMs: number; requestBudget: 3 | 4; marketRequestsAttempted: number;
    riskRequestsMaximum: number; riskRequestsMeasured: false };
};
type RecordValue = Record<string, unknown>;
type RiskInput = Bond & { createdAt?: number };
type SourceDefinition = { id: string; label: string; adapterSource: string; additionalSources?: string[]; url: string; unknownTitle: string };
const GECKO = 'https://api.geckoterminal.com/api/v2';
const DEX = 'https://api.dexscreener.com';
const CACHE_MS = 60_000;
const MAX_CACHE = 40;
const MAX_PENDING = 6;
const record = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export class TokenBriefError extends Error {
  readonly code: 'invalid_target' | 'identity_mismatch' | 'busy';
  constructor(code: TokenBriefError['code'], message: string) { super(message); this.name = 'TokenBriefError'; this.code = code; }
}

function normalizedAddress(network: SetupNetwork, value: unknown, pool = false): string | null {
  if (typeof value !== 'string') return null;
  if (network === 'solana') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return null;
    try { return decode58(value).length === 32 ? value : null; } catch { return null; }
  }
  return (pool ? /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i : /^0x[0-9a-f]{40}$/i).test(value) ? value.toLowerCase() : null;
}

export function tokenBriefTarget(network: unknown, mint: unknown, pool: unknown): TokenBriefTarget {
  if (!isScannerNetwork(network)) throw new TokenBriefError('invalid_target', 'Choose a supported token network.');
  const token = normalizedAddress(network, mint), selectedPool = normalizedAddress(network, pool, true);
  const native = (value: string) => network === 'solana'
    ? value === 'So11111111111111111111111111111111111111112' || /^1+$/.test(value)
    : /^0x(?:0+|e{40})$/i.test(value);
  if (!token || !selectedPool || token === selectedPool || native(token) || native(selectedPool)) {
    throw new TokenBriefError('invalid_target', 'Choose a valid token address and a distinct pool on that network.');
  }
  return { network, mint: token, pool: selectedPool };
}

/** The exact-pool endpoint must identify both the requested pool and its base token. */
export function exactBriefMarket(target: TokenBriefTarget, payload: unknown, checkedAt: number): ScannerToken | null {
  const body = record(payload), row = record(body.data), attributes = record(row.attributes);
  const relations = record(row.relationships);
  const baseId = record(record(relations.base_token).data).id;
  const expectedPool = target.network + '_' + target.pool, expectedMint = target.network + '_' + target.mint;
  const sameId = (value: unknown, expected: string) => typeof value === 'string' &&
    (target.network === 'solana' ? value : value.toLowerCase()) === expected;
  const mismatch = () => { throw new TokenBriefError('identity_mismatch', 'The source returned a different token or pool. No brief was accepted.'); };
  if ((typeof attributes.address === 'string' && normalizedAddress(target.network, attributes.address, true) !== target.pool) ||
      (typeof row.id === 'string' && !sameId(row.id, expectedPool)) ||
      (typeof baseId === 'string' && !sameId(baseId, expectedMint))) mismatch();
  for (const value of array(body.included)) {
    const included = record(value), metadata = record(included.attributes);
    if (included.type === 'token' && sameId(included.id, expectedMint) && metadata.address !== undefined &&
        normalizedAddress(target.network, metadata.address) !== target.mint) mismatch();
  }
  if (row.type !== 'pool' || !sameId(row.id, expectedPool) || !sameId(baseId, expectedMint) ||
      normalizedAddress(target.network, attributes.address, true) !== target.pool) return null;
  const feed = collectScannerPools(target.network, [{ id: 'exact-pool', label: 'Exact pool',
    data: { ...body, data: [row] } }], checkedAt);
  return feed.tokens.find(token => token.mint === target.mint && token.pool === target.pool) ?? null;
}

/** The documented exact-pair endpoint is scoped to one pool; never accept another base token or pool. */
export function exactDexBriefMarket(target: TokenBriefTarget, payload: unknown, checkedAt: number): ScannerToken | null {
  if (target.network !== 'solana' && target.network !== 'bsc') return null;
  const pairs = record(payload).pairs;
  if (!Array.isArray(pairs)) return null;
  for (const value of pairs) {
    const pair = record(value), base = record(pair.baseToken);
    if ((pair.chainId !== undefined && pair.chainId !== target.network) ||
        (typeof pair.pairAddress === 'string' && normalizedAddress(target.network, pair.pairAddress, true) !== target.pool) ||
        (typeof base.address === 'string' && normalizedAddress(target.network, base.address) !== target.mint)) {
      throw new TokenBriefError('identity_mismatch', 'The recovery source returned a different token or pool. No brief was accepted.');
    }
  }
  // Filter before the shared parser selects a pool per mint. A high-liquidity
  // alternative pool must never replace the pool the user asked to inspect.
  const exactPairs = pairs.filter(value => {
    const pair = record(value);
    return pair.chainId === target.network && normalizedAddress(target.network, pair.pairAddress, true) === target.pool &&
      normalizedAddress(target.network, record(pair.baseToken).address) === target.mint;
  });
  const feed = collectDexScannerSearch(target.network, exactPairs, checkedAt, target.mint);
  const market = feed?.tokens.find(token => token.mint === target.mint && token.pool === target.pool);
  return market ? { ...market, sources: ['DEX Screener'] } : null;
}

function riskSources(target: TokenBriefTarget): SourceDefinition[] {
  if (target.network === 'solana') return [
    { id: 'security', label: 'Token controls and pool liquidity', adapterSource: 'RugCheck',
      url: 'https://rugcheck.xyz/tokens/' + target.mint, unknownTitle: 'Token controls, holders and liquidity lock' },
    { id: 'launch', label: 'Launch-window evidence', adapterSource: 'PumpData',
      url: 'https://pumpdata.fun/check/' + target.mint, unknownTitle: 'Launch-window evidence' },
  ];
  return [
    { id: 'security', label: 'Contract and pool screening', adapterSource: 'GoPlus report',
      url: 'https://api.gopluslabs.io/api/v1/token_security/' + (target.network === 'bsc' ? 56 : 4663) + '?contract_addresses=' + target.mint,
      unknownTitle: 'Contract, holders and liquidity lock' },
    { id: 'opening', label: 'Opening-trade sample', adapterSource: 'GeckoTerminal', additionalSources: ['Sample transaction'],
      url: 'https://www.geckoterminal.com/' + target.network + '/pools/' + target.pool, unknownTitle: 'Opening-buy sample' },
  ];
}

function waiting<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    task.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

function marketChecks(market: ScannerToken | null, url: string, provider: 'GeckoTerminal' | 'DEX Screener'): TokenBriefCheck[] {
  const source = { source: provider, url };
  if (!market) return [{ ...source, id: 'market-unavailable', title: 'Exact pool metrics', level: 'unknown',
    detail: 'Exact-pool market data could not be retrieved and validated for this brief.' }];
  const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const checks: TokenBriefCheck[] = [
    { ...source, id: 'market-liquidity', title: 'Pool liquidity',
      level: market.liquidity === null ? 'unknown' : market.liquidity < 10_000 ? 'watch' : 'observed',
      detail: market.liquidity === null ? 'Liquidity was not supplied for this pool.' : currency.format(market.liquidity) + ' reported in this exact pool.' },
    { ...source, id: 'market-cap', title: 'Reported market cap', level: market.marketCap === null ? 'unknown' : 'observed',
      detail: market.marketCap === null ? 'Market cap was not supplied. FDV is kept separate and is not used as a replacement.'
        : currency.format(market.marketCap) + ' reported by the market source; this is not an independent supply audit.' },
  ];
  const { buys, sells } = market.txns.m5;
  checks.push({ ...source, id: 'market-trades', title: 'Recent trading activity',
    level: buys === null || sells === null || market.volume.m5 === null ? 'unknown' : buys >= 10 && sells === 0 ? 'watch' : 'observed',
    detail: buys === null || sells === null || market.volume.m5 === null ? 'A complete five-minute volume and trade-count sample was not supplied.'
      : `${buys} buys, ${sells} sells and ${currency.format(market.volume.m5)} volume reported over five minutes.` });
  return checks;
}

function completeMarket(market: ScannerToken | null): boolean {
  return market !== null && [market.createdAt, market.priceUsd, market.marketCap, market.liquidity,
    market.volume.m5, market.volume.h1, market.txns.m5.buys, market.txns.m5.sells].every(value => value !== null);
}

function originalRiskTime(findings: SetupRisk, definition: SourceDefinition, now: number): number | null {
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now;
  const providerTimes = (findings.sources ?? []).filter(source => source.name === definition.adapterSource ||
    definition.additionalSources?.includes(source.name)).map(source => source.checkedAt).filter(valid);
  // More than one source can support a group. The oldest receipt is conservative;
  // a new brief must never renew the retrieval time of cached provider evidence.
  return providerTimes.length ? Math.min(...providerTimes) : valid(findings.checkedAt) ? findings.checkedAt : null;
}

type LoaderOptions = { fetch?: typeof fetch; loadRisk?: typeof loadSetupRisk; clock?: () => number; timeoutMs?: number };

/** Preview only. At most two exact market calls and the risk helper's at-most-two calls; no paid or browser fallback. */
export function createTokenBriefLoader(options: LoaderOptions = {}) {
  // Resolve the default transport inside a request context for the Workers runtime.
  const get = options.fetch ?? fetchPublicMarket;
  const risk = options.loadRisk ?? loadSetupRisk, clock = options.clock ?? Date.now;
  const timeoutMs = Math.max(1, Math.min(options.timeoutMs ?? 12_000, 12_000));
  const cache = new Map<string, TokenBrief>();
  const pending = new Map<string, Promise<TokenBrief>>();
  return async (input: TokenBriefTarget, callerSignal?: AbortSignal, comparePool = false): Promise<TokenBrief> => {
    const target = tokenBriefTarget(input.network, input.mint, input.pool);
    callerSignal?.throwIfAborted();
    const compare = comparePool && target.network === 'solana';
    const key = target.network + ':' + target.mint + ':' + target.pool + (compare ? ':compare' : '');
    const saved = cache.get(key);
    if (saved && saved.cacheExpiresAt * 1000 > clock()) return { ...saved, cached: true };
    let task = pending.get(key);
    if (!task) {
      if (pending.size >= MAX_PENDING) throw new TokenBriefError('busy', 'Token briefs are busy. Please retry shortly. No credits were charged.');
      task = (async () => {
        const started = clock(), controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new DOMException('Brief deadline exceeded', 'TimeoutError')), timeoutMs);
        const geckoUrl = 'https://www.geckoterminal.com/' + target.network + '/pools/' + target.pool;
        let sourceUrl = geckoUrl;
        let provider: 'GeckoTerminal' | 'DEX Screener' = 'GeckoTerminal';
        let market: ScannerToken | null = null, marketAt = Math.floor(started / 1000), marketRequestsAttempted = 0;
        let marketDetail = 'The source did not supply the token and pool identity required for this brief.';
        const attempts: NonNullable<TokenBriefSource['attempts']> = [];
        const readings: PoolReading[] = [];
        const readMarket = async (url: string, accept: string, deadlineMs = 5000) => {
          marketRequestsAttempted++;
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(timeoutMs, deadlineMs))]);
          return waiting((async () => {
            const response = await get(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer',
              redirect: 'manual', headers: { accept } });
            // Workers support manual redirects. Never follow a provider redirect to another origin.
            if (response.status === 429) throw new ProviderRateLimitError(retryAfterSeconds(response.headers.get('Retry-After'), clock()));
            if (response.status >= 300 || !response.ok) throw new Error('Market source unavailable.');
            return response.json() as Promise<unknown>;
          })(), signal);
        };
        const failureDetail = (error: unknown) => error instanceof ProviderRateLimitError ? error.message :
          error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)
            ? 'The market source did not finish within this brief’s time limit.'
            : 'The market response could not be fetched. No live pool metrics were accepted.';
        const resultDetail = (result: ScannerToken | null) => result === null ? marketDetail : completeMarket(result)
          ? 'The requested pool and base token matched; core market fields were supplied.'
          : 'The requested pool and base token matched; some market fields remain unknown.';
        // Both comparisons describe the same requested market. Start their clocks together.
        const readDex = async (deadline: number) => {
          try {
            const payload = await readMarket(DEX + '/latest/dex/pairs/' + target.network + '/' + target.pool, 'application/json', deadline);
            const checkedAt = Math.floor(clock() / 1000);
            return { market: exactDexBriefMarket(target, payload, checkedAt), checkedAt };
          } catch (error) {
            return { market: null, checkedAt: Math.floor(clock() / 1000), error };
          }
        };
        try {
          const geckoRequest = readMarket(GECKO + '/networks/' + target.network + '/pools/' + target.pool + '?include=base_token,dex',
            'application/json;version=20230203', compare ? 7500 : 5000);
          const dexComparison = compare ? readDex(7500) : undefined;
          try {
            const payload = await geckoRequest;
            marketAt = Math.floor(clock() / 1000);
            market = exactBriefMarket(target, payload, marketAt);
          } catch (error) {
            if (error instanceof TokenBriefError) throw error;
            marketAt = Math.floor(clock() / 1000);
            marketDetail = failureDetail(error);
          }
          attempts.push({ provider: 'GeckoTerminal', url: geckoUrl, checkedAt: marketAt,
            status: market === null ? 'unavailable' : completeMarket(market) ? 'ok' : 'partial', detail: resultDetail(market) });
          if (compare && market) readings.push(poolReading('GeckoTerminal', market));
          if (dexComparison || (!market && !controller.signal.aborted && (target.network === 'solana' || target.network === 'bsc'))) {
            const dexUrl = 'https://dexscreener.com/' + target.network + '/' + target.pool;
            const result = await (dexComparison ?? readDex(5000));
            const dexMarket = result.market, dexAt = result.checkedAt;
            let dexDetail = 'DEX Screener did not supply the requested pool and base-token identity.';
            if (result.error instanceof TokenBriefError && !market) throw result.error;
            if (result.error) {
              dexDetail = result.error instanceof TokenBriefError ? 'The response identified a different pool or token.' : failureDetail(result.error);
            } else if (dexMarket) {
              dexDetail = resultDetail(dexMarket);
              if (compare) readings.push(poolReading('DEX Screener', dexMarket));
            }
            attempts.push({ provider: 'DEX Screener', url: dexUrl, checkedAt: dexAt,
              status: !dexMarket ? 'unavailable' : completeMarket(dexMarket) ? 'ok' : 'partial', detail: dexDetail });
            if (market) {
              marketDetail = dexMarket ? 'Both providers identified the selected pool. Their readings are reported separately.'
                : 'Only GeckoTerminal returned a usable reading for the selected pool.';
            } else {
              marketAt = dexAt;
              market = dexMarket;
              if (market) { provider = 'DEX Screener'; sourceUrl = dexUrl; }
              marketDetail = market ? 'DEX Screener supplied the exact pool after GeckoTerminal was unavailable. ' + dexDetail
                : marketDetail + ' DEX Screener recovery: ' + dexDetail;
            }
          }
          const checks = marketChecks(market, sourceUrl, provider);
          const sources: TokenBriefSource[] = [{ id: 'market', label: 'Exact pool market data' + (provider === 'DEX Screener' ? ' · DEX Screener' : ''),
            url: sourceUrl, checkedAt: Math.max(marketAt, ...attempts.map(a => a.checkedAt)), status: market === null ? 'unavailable'
              : completeMarket(market) && (!compare || readings.length === 2) ? 'ok' : 'partial',
            detail: attempts.length > 1 ? marketDetail : resultDetail(market), attempts }];
          const riskInput: RiskInput = { mint: target.mint, pool: target.pool,
            ...(market?.createdAt != null ? { createdAt: market.createdAt } : {}) };
          // Contract screening does not depend on the pool creation time. Only the opening-trade request does.
          const riskRequestsMaximum = controller.signal.aborted ? 0 : target.network !== 'solana' && riskInput.createdAt === undefined ? 1 : 2;
          let findings: SetupRisk = { checkedAt: 0, checks: [] };
          if (riskRequestsMaximum) {
            try { findings = await waiting(risk(target.network, riskInput, controller.signal), controller.signal); } catch {}
          }
          const riskAt = Math.floor(clock() / 1000);
          for (const definition of riskSources(target)) {
            const matching = findings.checks.filter(check => check.source === definition.adapterSource ||
              (check.source !== undefined && definition.additionalSources?.includes(check.source)));
            const originalCheckedAt = originalRiskTime(findings, definition, riskAt);
            const missingTime = originalCheckedAt === null && matching.some(check => check.level !== 'unknown');
            const useful = !missingTime && matching.some(check => check.level !== 'unknown');
            sources.push({ id: definition.id, label: definition.label, url: definition.url, checkedAt: originalCheckedAt ?? riskAt,
              status: !useful ? 'unavailable' : matching.some(check => check.level === 'unknown') ? 'partial' : 'ok',
              detail: missingTime ? 'The source retrieval time could not be verified. These findings were not accepted as current evidence.'
                : !useful ? 'No usable answer was available for this source group. Coverage may be missing or the source unavailable.'
                : matching.some(check => check.level === 'unknown') ? 'Some checks returned evidence; the remaining checks are unknown.'
                  : 'Evidence returned for the checks below. This is not a safety clearance.' });
            const group = matching.length ? matching : [{ title: definition.unknownTitle, detail: definition.id === 'opening' && riskInput.createdAt === undefined
              ? 'A valid pool creation time was unavailable, so opening-trade timing could not be checked.'
              : 'This source did not provide usable evidence within the bounded request.', level: 'unknown' as const,
              source: definition.adapterSource, url: definition.url }];
            group.forEach((check, index) => checks.push({ ...check, id: definition.id + '-' + index,
              ...(missingTime ? { detail: 'Source retrieval time unavailable. Unverified provider finding: ' + check.detail } : {}),
              level: missingTime ? 'unknown' : check.level === 'avoid' ? 'concern' : check.level }));
          }
          const fetchedAt = Math.floor(clock() / 1000);
          const available = sources.filter(source => source.status === 'ok' || source.status === 'partial').length;
          const brief: TokenBrief = { version: 'token-brief-v1', target, fetchedAt, cacheExpiresAt: fetchedAt + CACHE_MS / 1000, cached: false,
            status: available === 0 ? 'unavailable' : sources.every(source => source.status === 'ok') ? 'complete' : 'partial',
            market, ...(compare ? { poolReadings: readings } : {}), checks, sources, coverage: { available, total: sources.length },
            limitations: [
              'Retrieval times show when this app fetched responses, not when providers last observed the underlying activity. Sources may be cached.',
              'This bounded snapshot covers one exact pool and available source samples. Other pools, holders, activity and risks may be absent.',
              'Unknown checks remain unknown. Returned evidence is not a safety clearance or a prediction of returns.',
              'Market cap and FDV are separate reported figures. Pool liquidity is not a guaranteed executable exit value.',
              ...(target.network === 'solana' ? ['Launch-window evidence may be unavailable for tokens outside the launch source’s coverage.'] :
                ['An opening-trade sample may not include the pool’s first minute. Contract-screening coverage varies by network.']),
            ], billing: { mode: 'preview', creditsCharged: 0 },
            execution: { durationMs: Math.max(0, clock() - started), requestBudget: marketRequestsAttempted > 1 ? 4 : 3, marketRequestsAttempted,
              riskRequestsMaximum, riskRequestsMeasured: false } };
          cache.delete(key); cache.set(key, brief);
          if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
          return brief;
        } finally { clearTimeout(timer); }
      })().finally(() => pending.delete(key));
      pending.set(key, task);
      retainMarketTask(task);
    }
    // A disconnected caller must not cancel another caller's shared job.
    return waiting(task, callerSignal);
  };
}

export const loadTokenBrief = createTokenBriefLoader();
