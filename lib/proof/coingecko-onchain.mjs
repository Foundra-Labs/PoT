/** CoinGecko on-chain paths, checked against docs.coingecko.com (Dec 2026).
 * Megafilter, top_holders, and token trades are Analyst-plan endpoints.
 * new_pools, trending_pools, and token info also exist on the Demo API and GeckoTerminal.
 */
export const COINGECKO_ATTRIBUTION = 'Data by CoinGecko API';

export const ONCHAIN = {
  megafilter: '/onchain/pools/megafilter',
  newPools: '/onchain/networks/solana/new_pools',
  trendingPools: '/onchain/networks/solana/trending_pools',
  tokenInfo: mint => '/onchain/networks/solana/tokens/' + mint + '/info',
  topHolders: mint => '/onchain/networks/solana/tokens/' + mint + '/top_holders',
  trades: mint => '/onchain/networks/solana/tokens/' + mint + '/trades',
  /** Analyst Token Balances by Wallet. Solana is one call; do not mix it with an EVM network. */
  walletBalances: address => '/onchain/wallets/' + encodeURIComponent(address) + '/balances',
};

const PRO_ORIGIN = 'https://pro-api.coingecko.com/api/v3';
const DEMO_ORIGIN = 'https://api.coingecko.com/api/v3';
const TERMINAL_ORIGIN = 'https://api.geckoterminal.com/api/v2';

export function coinGeckoPlan(credentials) {
  const pro = typeof credentials?.pro === 'string' ? credentials.pro : '';
  const demo = typeof credentials?.demo === 'string' ? credentials.demo : '';
  if (pro) return { tier: 'pro', origin: PRO_ORIGIN, header: 'x-cg-pro-api-key', key: pro };
  if (demo) return { tier: 'demo', origin: DEMO_ORIGIN, header: 'x-cg-demo-api-key', key: demo };
  return { tier: 'geckoterminal', origin: TERMINAL_ORIGIN, header: null, key: '' };
}

function poolQuery(extra = {}) {
  return { include: 'base_token', page: '1', ...extra };
}

/** Ordered fallbacks. A later plan is used only when the earlier plan returns no pool. */
export function discoveryPlans(credentials) {
  const plans = [];
  if (credentials?.pro) {
    plans.push({
      tier: 'pro',
      requests: [
        { id: 'megafilter', path: ONCHAIN.megafilter, query: { networks: 'solana', pool_created_hour_max: '48', reserve_in_usd_min: '5000', h24_volume_usd_min: '500', include: 'base_token', sort: 'pool_created_at_desc', page: '1' } },
        { id: 'new_pools', path: ONCHAIN.newPools, query: poolQuery() },
        { id: 'trending_pools', path: ONCHAIN.trendingPools, query: poolQuery({ duration: '1h' }) },
      ],
    });
  }
  if (credentials?.demo) {
    plans.push({
      tier: 'demo',
      requests: [
        { id: 'new_pools', path: ONCHAIN.newPools, query: poolQuery() },
        { id: 'trending_pools', path: ONCHAIN.trendingPools, query: poolQuery({ duration: '1h' }) },
      ],
    });
  }
  plans.push({
    tier: 'geckoterminal',
    requests: [
      { id: 'new_pools', path: '/networks/solana/new_pools', query: poolQuery() },
      { id: 'trending_pools', path: '/networks/solana/trending_pools', query: poolQuery({ duration: '1h' }) },
    ],
  });
  return plans;
}

export function panelRequests(mint, tier) {
  if (tier === 'pro') return [
    { id: 'info', path: ONCHAIN.tokenInfo(mint) },
    { id: 'top_holders', path: ONCHAIN.topHolders(mint), query: { holders: '10' } },
    { id: 'trades', path: ONCHAIN.trades(mint), query: { trading_period: '1d', per_page: '20' } },
  ];
  if (tier === 'demo') return [{ id: 'info', path: ONCHAIN.tokenInfo(mint) }];
  return [{ id: 'info', path: '/networks/solana/tokens/' + mint + '/info' }];
}

export function requestUrl(plan, spec) {
  const url = new URL(plan.origin + spec.path);
  for (const [key, value] of Object.entries(spec.query || {})) url.searchParams.set(key, String(value));
  return url;
}

export function poolsFromOnchain(body, nowSeconds) {
  const included = new Map((Array.isArray(body?.included) ? body.included : []).map(row => [row?.id, row]));
  const pools = [];
  for (const row of Array.isArray(body?.data) ? body.data : []) {
    const attrs = row?.attributes || {};
    const created = Date.parse(attrs.pool_created_at || '');
    if (!Number.isFinite(created)) continue;
    const ageSeconds = nowSeconds - created / 1000;
    if (!Number.isFinite(ageSeconds) || ageSeconds < 0) continue;
    const base = included.get(row?.relationships?.base_token?.data?.id);
    const mint = base?.attributes?.address;
    const pool = attrs.address;
    if (typeof mint !== 'string' || typeof pool !== 'string') continue;
    const liquidity = Number(attrs.reserve_in_usd);
    const price = Number(attrs.base_token_price_usd);
    const changeH1 = Number(attrs.price_change_percentage?.h1);
    const volumeH1 = Number(attrs.volume_usd?.h1);
    const volumeH24 = Number(attrs.volume_usd?.h24);
    const buyersH1 = Number(attrs.transactions?.h1?.buyers);
    pools.push({
      mint,
      pool,
      symbol: base.attributes.symbol || '',
      name: base.attributes.name || attrs.name || '',
      ageSeconds,
      liquidity: Number.isFinite(liquidity) ? liquidity : null,
      price: Number.isFinite(price) ? price : null,
      changeH1: Number.isFinite(changeH1) ? changeH1 : null,
      volumeH1: Number.isFinite(volumeH1) ? volumeH1 : null,
      volume24hUsd: Number.isFinite(volumeH24) ? volumeH24 : null,
      buyersH1: Number.isFinite(buyersH1) ? buyersH1 : null,
    });
  }
  return pools;
}

export async function discoverEarlyPools(credentials, fetchImpl, nowSeconds) {
  const attempts = [];
  for (const spec of discoveryPlans(credentials)) {
    const plan = coinGeckoPlan(spec.tier === 'pro' ? { pro: credentials.pro } : spec.tier === 'demo' ? { demo: credentials.demo } : {});
    const pools = [];
    for (const request of spec.requests) {
      try {
        const url = requestUrl(plan, request);
        const headers = { accept: 'application/json' };
        if (plan.header && plan.key) headers[plan.header] = plan.key;
        const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual' });
        if (!response?.ok) throw Object.assign(new Error(request.id), { status: response?.status || 0 });
        const body = await response.json();
        pools.push(...poolsFromOnchain(body, nowSeconds));
        attempts.push({ id: request.id, tier: plan.tier, ok: true });
      } catch (error) {
        attempts.push({ id: request.id, tier: plan.tier, ok: false, status: Number(error?.status) || 0 });
      }
    }
    if (pools.length) {
      return {
        pools,
        tier: plan.tier,
        attribution: plan.tier === 'geckoterminal' ? null : COINGECKO_ATTRIBUTION,
        attempts,
      };
    }
  }
  return { pools: [], tier: 'geckoterminal', attribution: null, attempts };
}

function holderLine(body) {
  const holders = body?.data?.attributes?.holders;
  if (!Array.isArray(holders) || !holders.length) return null;
  return holders.slice(0, 3).map(row => 'Rank ' + row.rank + ' holds ' + row.percentage + '%').join('. ') + '.';
}

function tradeLine(body) {
  const rows = Array.isArray(body?.data) ? body.data : [];
  if (!rows.length) return null;
  return rows.length + ' recent trades were returned.';
}

function infoLine(body) {
  const attrs = body?.data?.attributes || {};
  const name = attrs.name || attrs.symbol;
  if (!name) return null;
  return (attrs.name || 'Token') + (attrs.symbol ? ' (' + attrs.symbol + ')' : '') + '.';
}

export async function readCoinGeckoPanel(mint, credentials, fetchImpl = fetch) {
  const plan = coinGeckoPlan(credentials);
  const results = {};
  await Promise.all(panelRequests(mint, plan.tier).map(async spec => {
    const key = spec.id === 'top_holders' ? 'holders' : spec.id === 'info' ? 'info' : 'trades';
    try {
      const url = requestUrl(plan, spec);
      const headers = { accept: 'application/json' };
      if (plan.header && plan.key) headers[plan.header] = plan.key;
      const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual' });
      if (!response?.ok) throw Object.assign(new Error(spec.id), { status: response?.status || 0 });
      results[key] = { ok: true, body: await response.json() };
    } catch (error) {
      results[key] = { ok: false, read: spec.id + (error?.status ? ' ' + error.status : '') };
    }
  }));
  return {
    panel: coinGeckoPanel({ tier: plan.tier, ...panelPieces(results) }),
    hints: plan.tier === 'pro' ? coinGeckoBuyerHints(results.holders?.ok ? results.holders.body : null, results.trades?.ok ? results.trades.body : null) : null,
  };
}

/** Trade signatures and holder addresses an Analyst response can point at. Amounts stay on-chain.
 * @returns {{ tradeSignatures: string[], holderAddresses: string[], holderPercents: Record<string, string> }}
 */
export function coinGeckoBuyerHints(holdersBody, tradesBody) {
  const tradeSignatures = [];
  for (const row of Array.isArray(tradesBody?.data) ? tradesBody.data : []) {
    const attrs = row?.attributes || {};
    const signature = attrs.tx_hash || attrs.txHash;
    if (String(attrs.kind || '').toLowerCase() === 'buy' && typeof signature === 'string' && signature) tradeSignatures.push(signature);
  }
  const holderAddresses = [];
  /** @type {Record<string, string>} */
  const holderPercents = {};
  const holders = holdersBody?.data?.attributes?.holders;
  if (Array.isArray(holders)) {
    for (const row of holders) {
      const address = row?.address || row?.owner;
      if (typeof address !== 'string' || !address) continue;
      holderAddresses.push(address);
      if (row.percentage != null) holderPercents[address] = String(row.percentage);
    }
  }
  return { tradeSignatures, holderAddresses, holderPercents };
}

export function coinGeckoPanel({ tier, info, holders, trades }) {
  const lines = [
    info?.ok && info.text ? { label: 'Token info', text: info.text } : null,
    holders?.ok && holders.text ? { label: 'Top holders', text: holders.text } : null,
    trades?.ok && trades.text ? { label: 'Trades', text: trades.text } : null,
  ].filter(Boolean);
  if (!lines.length) return null;
  return {
    title: tier === 'geckoterminal' ? 'GeckoTerminal' : 'CoinGecko',
    note: '',
    attribution: tier === 'geckoterminal' ? null : COINGECKO_ATTRIBUTION,
    lines,
  };
}

export function panelPieces(results) {
  return {
    info: results.info?.ok ? { ok: true, text: infoLine(results.info.body) || 'Token info returned no name.' } : { ok: false, read: results.info?.read || 'token info' },
    holders: results.holders?.ok ? { ok: true, text: holderLine(results.holders.body) || 'Top holders returned no rows.' } : { ok: false, read: results.holders?.read || 'top_holders' },
    trades: results.trades?.ok ? { ok: true, text: tradeLine(results.trades.body) || 'Trades returned no rows.' } : { ok: false, read: results.trades?.read || 'trades' },
  };
}
