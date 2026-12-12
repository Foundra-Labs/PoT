// Record ABR and DOLLY supply reads for offline fixtures.
//
// From proof-of-touch/:
//   POT_RPC_URL='https://mainnet.helius-rpc.com/?api-key=YOUR_KEY' node scripts/snapshot-supply.mjs
//
// Writes:
//   lib/proof/fixtures/supply-abr.json
//   lib/proof/fixtures/supply-dolly.json
//
// Those files contain RPC results only. They do not contain the endpoint or the key.
// This script is the only supply reader that may run without POT_RPC_URL. In that case
// it uses Solana public mainnet. The library itself requires the caller to pass one https URL
// and does not fail over to another provider.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ABR_MINT, DOLLY_MINT } from '../lib/proof/guest-cases.mjs';
import { fetchSupplySnapshot } from '../lib/proof/supply-read.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const publicMainnet = 'https://api.mainnet-beta.solana.com';
const rpcUrl = process.env.POT_RPC_URL || publicMainnet;
const source = process.env.POT_RPC_URL ? 'configured-rpc' : 'public-mainnet-snapshot-fallback';
const targets = [['supply-abr.json', ABR_MINT], ['supply-dolly.json', DOLLY_MINT]];

for (const [name, mint] of targets) {
  const snapshot = await fetchSupplySnapshot(mint, { rpcUrl, onPage: (page, len) => console.log(JSON.stringify({ name, page, len })) });
  const path = resolve(root, '../lib/proof/fixtures', name);
  await mkdir(dirname(path), { recursive: true });
  const body = JSON.stringify(snapshot);
  if (body.includes(rpcUrl) || body.includes('api-key')) throw new Error('Refusing to write a snapshot that contains the endpoint.');
  await writeFile(path, body);
  console.log(JSON.stringify({
    name, source, path: 'lib/proof/fixtures/' + name, bytes: Buffer.byteLength(body),
    earliest: snapshot.earliest?.method || null, complete: snapshot.earliest?.complete === true,
    supply: Boolean(snapshot.mintAccount?.value), holders: snapshot.largest?.value?.length ?? 0,
  }));
}
