import { getStore } from '@/lib/proof/runtime';
import { configuredRpc } from '@/lib/proof/rpc-config';
import { readRpc } from '@/lib/proof/rpc-transport.mjs';
import { markets } from '@/lib/proof/wallet-live';
import { sampleExitFlags, exitFlagSummary } from '@/lib/proof/exit-flags.mjs';
import { tokenIconUrl } from '@/lib/proof/token-metadata';

const prefix = 'exit-flag-sample:';
const minute = 60000;

export async function readExitFeed() {
    const store = getStore(), now = Date.now();
    const key = prefix + Math.floor(now / minute);
    const owner = crypto.randomUUID();
    if (!await store.getState(key) && await store.acquire('live-exit-sample', owner, 60)) {
      try {
        if (!await store.getState(key)) {
          const primary = await configuredRpc();
          const endpoints = [...new Set([primary, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'].filter(Boolean))] as string[];
          const deadline = AbortSignal.timeout(38000);
          const fetcher: typeof fetch = (url, init) => fetch(url, { ...init,
            signal: AbortSignal.any([deadline, AbortSignal.timeout(4000)]) });
          const sample = await sampleExitFlags((method: string, params: unknown[]) =>
            readRpc(method, params, { endpoints, fetcher, maxAttempts: 1 }));
          const mints = [...new Set(sample.flags.map(flag => flag.transfer.mint))] as string[];
          const metadata = new Map(await Promise.all(mints.map(async mint => {
            const pair = await markets(mint);
            return [mint, { name: pair?.baseToken?.name, symbol: pair?.baseToken?.symbol, icon: tokenIconUrl(pair?.info?.imageUrl) }] as const;
          })));
          const flags = sample.flags.map(flag => ({ ...flag, token: metadata.get(flag.transfer.mint) }));
          await store.putState(key, { ...sample, flags });
          await store.run('DELETE FROM system_state WHERE key >= ? AND key < ?', prefix, prefix + (Math.floor(now / minute) - 61));
        }
      } finally { await store.release('live-exit-sample', owner); }
    }
    const end = Date.now();
    const rows = await store.all('SELECT value_json FROM system_state WHERE key >= ? AND key <= ? ORDER BY key DESC',
      prefix + Math.floor((end - 3600000) / minute), prefix + Math.floor(end / minute));
    const samples = rows.map((row: {value_json: string}) => JSON.parse(row.value_json));
    const latest = samples[0];
    return { ...exitFlagSummary(samples, end), latestAttempt: latest?.at ?? null,
      status: latest?.status ?? 'starting', refreshing: !latest || end - latest.at >= minute };
}
