const GECKO_ORIGIN = 'https://api.geckoterminal.com';
const DEFAULT_COOLDOWN_SECONDS = 60;
let marketCredentials = () => undefined;
export function setMarketCredentials(resolve) { marketCredentials = resolve; }

/**
 * One in-flight budget for provider reads. The previous single pool of 24 is split so
 * share cards, receipts, scanners, and other routes cannot spend the core share.
 * Health probes keep a small slice of their own.
 */
export const UPSTREAM_POOLS = { health: 2, core: 10, nonCore: 12 };

const CORE_PATHS = new Set([
  '/public-alpha',
  '/wallet',
  '/api/mint-quick-check',
  '/api/mint-market-snapshot',
  '/api/token-info',
  '/api/holders',
  '/api/market-depth',
  '/api/launch-funding',
  '/api/live-launch-receipt',
  '/api/token-search',
  '/api/explain',
  '/api/mint-x-mentions',
  '/api/mint-investigation',
]);
const MINT_PATH = /^\/t\/[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MINT_QUERY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Drop a trailing slash so /wallet/ and /api/health/ classify like the canonical path. Root stays /. */
function canonicalPath(pathname) {
  if (typeof pathname !== 'string' || pathname === '' || pathname === '/') return pathname || '/';
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed || '/';
}

/** @param {string | URL} input */
export function upstreamLaneForUrl(input) {
  let url;
  try { url = input instanceof URL ? input : new URL(String(input)); }
  catch { return 'nonCore'; }
  const path = canonicalPath(url.pathname);
  if (path === '/api/health') return 'health';
  if (path === '/api/wallet-health') return url.searchParams.has('id') ? 'nonCore' : 'core';
  if (path === '/' && MINT_QUERY.test(url.searchParams.get('mint') || '')) return 'core';
  if (MINT_PATH.test(path) || CORE_PATHS.has(path)) return 'core';
  return 'nonCore';
}

/** @param {{ health?: number, core?: number, nonCore?: number }} [overrides] */
export function createUpstreamBudget(overrides = {}) {
  const caps = {
    health: overrides.health ?? UPSTREAM_POOLS.health,
    core: overrides.core ?? UPSTREAM_POOLS.core,
    nonCore: overrides.nonCore ?? UPSTREAM_POOLS.nonCore,
  };
  const used = { health: 0, core: 0, nonCore: 0 };
  const nameOf = lane => Object.hasOwn(caps, lane) ? lane : 'nonCore';
  return {
    caps,
    available(lane) {
      const name = nameOf(lane);
      return used[name] < caps[name];
    },
    inflight(lane) {
      return used[nameOf(lane)];
    },
    claim(lane) {
      const name = nameOf(lane);
      if (used[name] >= caps[name]) return null;
      used[name] += 1;
      let open = true;
      return () => { if (open) { open = false; used[name] -= 1; } };
    },
  };
}

export const sharedUpstreamBudget = createUpstreamBudget();

/** Installed by the request context. Absent outside a request, every read is non-core. */
let laneResolver = () => 'nonCore';
export function setUpstreamLaneResolver(resolve) { laneResolver = resolve; }

export function activeUpstreamLane() {
  const lane = laneResolver();
  return lane === 'health' || lane === 'core' || lane === 'nonCore' ? lane : 'nonCore';
}

/** A core read claims one core slot. Other lanes are not charged here. Null means the core pool is full. */
export function claimCoreRead(budget = sharedUpstreamBudget) {
  if (activeUpstreamLane() !== 'core') return () => {};
  return budget.claim('core');
}

/**
 * A health probe claims one health slot. Other lanes are not charged here.
 * A full health slice returns null; the probe still runs and does not take a core slot.
 */
export function claimHealthRead(budget = sharedUpstreamBudget) {
  if (activeUpstreamLane() !== 'health') return () => {};
  return budget.claim('health');
}

export function coreBudgetOpen(budget = sharedUpstreamBudget) {
  return activeUpstreamLane() !== 'core' || budget.available('core');
}

/** Marks a fetch whose caller already holds this lane's slot, so the transport does not claim a second one. */
const UPSTREAM_ADMITTED = Symbol('pot-upstream-admitted');

function withoutAdmission(init) {
  if (!init || init[UPSTREAM_ADMITTED] !== true) return init;
  const copy = { ...init };
  delete copy[UPSTREAM_ADMITTED];
  return copy;
}

/** Wrap a fetch so gecko reads made under an existing core claim do not take another slot. */
export function admitUpstreamFetch(get) {
  return (input, init) => get(input, init ? { ...init, [UPSTREAM_ADMITTED]: true } : { [UPSTREAM_ADMITTED]: true });
}

/** Pro wins when both keys are set. An empty value is not a key. Nothing here is logged. */
export function coinGeckoCredentials(env) {
  const pro = typeof env?.POT_COINGECKO_PRO_KEY === 'string' ? env.POT_COINGECKO_PRO_KEY : '';
  const demo = typeof env?.POT_COINGECKO_DEMO_KEY === 'string' ? env.POT_COINGECKO_DEMO_KEY : '';
  if (pro) return { pro };
  if (demo) return { demo };
  return undefined;
}

// Never forward provider credentials to a URL supplied by a caller or through a redirect.
const demoPaths = /^\/api\/v2\/(?:search\/pools|networks(?:\/(?:new_pools|trending_pools|[a-z0-9_-]+\/(?:trending_pools|new_pools|dexes|dexes\/[a-z0-9_-]+\/pools|tokens\/[a-zA-Z0-9,_-]+(?:\/(?:pools|info))?|pools(?:\/[a-zA-Z0-9,_/-]+)?)))?)$/;


/** @type {(task: Promise<unknown>) => void} */
let retainTask = () => {};

/** Install once from the server adapter; browsers need no request-lifetime retention.
 * @param {(task: Promise<unknown>) => void} retain
 */
export function setMarketTaskRetainer(retain) { retainTask = retain; }

/** Keep an already-started, bounded public-data job alive in its originating request.
 * @param {Promise<unknown>} task
 */
export function retainMarketTask(task) { retainTask(task); }

/** Respect both forms of Retry-After. A missing or malformed value gets a one-minute cooldown. */
export function retryAfterSeconds(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return DEFAULT_COOLDOWN_SECONDS;
  const raw = value.trim();
  const seconds = /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : (Date.parse(raw) - now) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 && Number.isSafeInteger(Math.ceil(seconds * 1000 + now))
    ? Math.max(1, Math.ceil(seconds)) : DEFAULT_COOLDOWN_SECONDS;
}

// A failed public page may be read once more. A 429 keeps its cooldown and is not retried.
export function shouldRetryGeckoFailure(error) {
  return !(error instanceof ProviderRateLimitError);
}

export class ProviderRateLimitError extends Error {
  constructor(seconds = DEFAULT_COOLDOWN_SECONDS) {
    super('Market data is cooling down after a provider rate limit. Try again in ' + seconds + ' seconds.');
    this.name = 'ProviderRateLimitError';
    this.retryAfterSeconds = seconds;
  }
}

function limited(seconds) {
  return Response.json({ error: 'The market data provider is temporarily rate limited.' }, {
    status: 429, headers: { 'Retry-After': String(seconds), 'Cache-Control': 'private, no-store' },
  });
}

function waitFor(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

/**
 * One anonymous public-data transport per runtime. Coalesce identical in-flight reads and
 * stop all new Gecko requests during a provider-directed cooldown. Callers own data caches
 * and observation timestamps; this transport never relabels cached observations as fresh.
 * @param {{ fetch?: typeof globalThis.fetch, clock?: () => number, credentials?: () => {demo?:string,pro?:string}|undefined, budget?: ReturnType<typeof createUpstreamBudget> }} options
 * @returns {typeof globalThis.fetch}
 */
export function createGeckoTransport(options = {}) {
  const get = options.fetch ?? ((input, init) => fetch(input, init));
  const clock = options.clock ?? Date.now;
  const budget = options.budget ?? createUpstreamBudget();
  /** @type {Map<string, Promise<{body: ArrayBuffer | null, status: number, statusText: string, headers: [string, string][]}>>} */
  const pending = new Map();
  let publicBlockedUntil = 0;
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), 'https://local.invalid');
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const admitted = init?.[UPSTREAM_ADMITTED] === true;
    const callerInit = withoutAdmission(init);
    const headers = new Headers(callerInit?.headers ?? request?.headers);
    // Other providers, credentials, and non-read requests are never shared or rewritten.
    if (url.origin !== GECKO_ORIGIN || method !== 'GET' || url.username || url.password ||
        headers.has('authorization') || headers.has('cookie') || headers.has('x-cg-pro-api-key') || headers.has('x-cg-demo-api-key') ||
        [...url.searchParams.keys()].some(key => /^x[_-]cg[_-]/i.test(key))) {
      return get(input, callerInit);
    }
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    const auth = (options.credentials ?? marketCredentials)();
    const keyed = Boolean((auth?.pro || auth?.demo) && demoPaths.test(url.pathname));
    const publicRemaining = () => Math.ceil((publicBlockedUntil - clock()) / 1000);
    // The cooldown belongs to public GeckoTerminal only. A keyed read still tries CoinGecko first.
    if (!keyed && publicRemaining() > 0) return limited(publicRemaining());
    url.searchParams.sort();
    const key = url.href;
    let task = pending.get(key);
    if (!task) {
      // A caller that already holds this lane's slot must not take a second one.
      const release = admitted ? () => {} : budget.claim(activeUpstreamLane());
      if (!release) return limited(5);
      task = (async () => {
        const target = keyed
          ? 'https://' + (auth.pro ? 'pro-api' : 'api') + '.coingecko.com/api/v3/onchain/' +
            url.pathname.slice('/api/v2/'.length) + url.search
          : url.href;
        const readHost = (href, accept, authHeaders) => get(href, { ...callerInit, method: 'GET', credentials: 'omit',
          referrerPolicy: 'no-referrer', redirect: 'manual',
          headers: { accept, ...authHeaders }, signal: AbortSignal.timeout(8000) });
        const authHeaders = keyed ? { [auth.pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: auth.pro || auth.demo } : {};
        let response = null;
        let fromPublic = !keyed;
        if (keyed) {
          try {
            response = await readHost(target, 'application/json', authHeaders);
          } catch {
            response = null;
          }
        } else {
          response = await readHost(target, 'application/json;version=20230203', {});
        }
        // Public GeckoTerminal is only the backup. A failed or dropped Pro read uses it
        // when that backup is not already cooling down.
        if (keyed && response?.ok !== true) {
          await response?.body?.cancel?.().catch(() => {});
          const cooling = publicRemaining();
          if (cooling > 0) {
            if (!response) return { body: null, status: 429, statusText: 'Too Many Requests', headers: [
              ['Retry-After', String(cooling)], ['Cache-Control', 'private, no-store'],
            ] };
          } else {
            try {
              response = await readHost(url.href, 'application/json;version=20230203', {});
              fromPublic = true;
            } catch (error) {
              throw error;
            }
          }
        }
        if (response.status === 429 && fromPublic) {
          const seconds = retryAfterSeconds(response.headers.get('Retry-After'), clock());
          publicBlockedUntil = Math.max(publicBlockedUntil, clock() + seconds * 1000);
          await response.body?.cancel().catch(() => {});
          return { body: null, status: 429, statusText: 'Too Many Requests', headers: [
            ['Retry-After', String(Math.ceil((publicBlockedUntil - clock()) / 1000))], ['Cache-Control', 'private, no-store'],
          ] };
        }
        if (response.status === 429) {
          await response.body?.cancel().catch(() => {});
          return { body: null, status: 429, statusText: 'Too Many Requests', headers: [
            ['Retry-After', String(retryAfterSeconds(response.headers.get('Retry-After'), clock()))],
            ['Cache-Control', 'private, no-store'],
          ] };
        }
        // Buffer once so coalesced consumers get independent bodies and no locked stream.
        const body = await response.arrayBuffer();
        // Only plain data may cross Workers request contexts. Response streams may not.
        return { body: body.byteLength ? body : null,
          status: response.status, statusText: response.statusText, headers: [...response.headers.entries()] };
      })().finally(() => { pending.delete(key); release(); });
      pending.set(key, task);
      retainMarketTask(task);
    }
    const result = await waitFor(task, signal);
    return new Response(result.body, { status: result.status, statusText: result.statusText, headers: result.headers });
  };
}

export const fetchPublicMarket = createGeckoTransport({ budget: sharedUpstreamBudget });

/** One follow-up wait. Retry-After is honoured and never longer than a second. */
export function marketRetryDelay(retryAfter, now = Date.now()) {
  if (typeof retryAfter === 'string' && retryAfter.trim()) {
    return Math.min(1000, retryAfterSeconds(retryAfter, now) * 1000);
  }
  return 50;
}

export function temporaryMarketStatus(status) {
  return status === 408 || status === 425 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * One more try after a rate limit, a temporary status, or a dropped connection.
 * A normal response, including an empty one, is returned as it arrived.
 * @param {typeof fetch} get
 * @param {string} url
 * @param {RequestInit | (() => RequestInit)} init
 * @param {{ now?: () => number, sleep?: (ms: number) => Promise<void> }} [options]
 */
export async function readMarketOnceMore(get, url, init, options = {}) {
  const now = options.now || Date.now;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const build = () => typeof init === 'function' ? init() : init;
  const call = async () => {
    try { return await get(url, build()); }
    catch { return null; }
  };
  let response = await call();
  if (!response || temporaryMarketStatus(response.status)) {
    const header = typeof response?.headers?.get === 'function' ? response.headers.get('retry-after') : '';
    const wait = marketRetryDelay(header || '', now());
    if (wait > 0) await sleep(wait);
    response = await call();
  }
  return response;
}
