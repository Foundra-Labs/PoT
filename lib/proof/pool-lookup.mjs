import {overviewTarget} from './token-overview.mjs';
import {identityQuery} from './identity.mjs';
import {fetchPublicMarket} from './gecko-transport.mjs';

const issue = (message, status) => Object.assign(new Error(message), {status});
const conflict = () => issue('The pool data did not identify one base token. Paste the token mint to continue.', 503);

async function readPool(send, url) {
  try {
    const response = await send(url, {signal: AbortSignal.timeout(4500), headers: {accept: 'application/json'}});
    if (response.status === 404) return {missing: true};
    if (response.ok) return {body: await response.json()};
  } catch {}
  return {};
}

export async function resolveSolanaPool(pool, send = fetchPublicMarket) {
  if (identityQuery(pool)?.type !== 'address') throw issue('Enter a valid Solana pool address.', 400);

  const gecko = await readPool(send, 'https://api.geckoterminal.com/api/v2/networks/solana/pools/' + pool);
  const resource = gecko.body?.data;
  if (resource?.type === 'pool' && resource.id === 'solana_' + pool && resource.attributes?.address === pool) {
    const base = resource.relationships?.base_token?.data;
    const address = base?.type === 'token' && typeof base.id === 'string' && base.id.startsWith('solana_')
      ? base.id.slice('solana_'.length) : '';
    if (!overviewTarget('solana', address, pool) || address === pool) throw conflict();
    return {address, pool};
  }

  const dex = await readPool(send, 'https://api.dexscreener.com/latest/dex/pairs/solana/' + pool);
  const pairs = dex.body?.pairs;
  if (Array.isArray(pairs)) {
    const exact = pairs.filter(row => row?.chainId === 'solana' && row.pairAddress === pool);
    if (exact.length) {
      const mints = new Set(exact.map(row => row.baseToken?.address));
      const [address] = mints;
      if (mints.size !== 1 || !overviewTarget('solana', address, pool) || address === pool) throw conflict();
      return {address, pool};
    }
  }
  if ((dex.missing || pairs === null || Array.isArray(pairs)) && (gecko.missing || gecko.body?.data === null)) {
    throw issue('This Solana pool is not indexed. Paste the base token mint to continue.', 404);
  }
  throw issue('The pool providers could not confirm this pool. Retry or paste the token mint.', 503);
}
