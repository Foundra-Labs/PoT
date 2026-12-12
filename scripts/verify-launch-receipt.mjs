import { readFile, stat } from 'node:fs/promises';
import { archiveByteLimit, verifyLaunchArchive } from '../lib/proof/launch-receipt-archive.mjs';

async function main() {
  const path = process.argv[2];
  if (process.argv.length !== 3 || !path) throw new Error('Usage: node scripts/verify-launch-receipt.mjs receipt.json');
  const file = await stat(path);
  if (!file.isFile() || file.size > archiveByteLimit * 2) throw new Error('Not a supported receipt file.');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  if (!await verifyLaunchArchive(saved?.id, saved?.payload)) throw new Error('Receipt does not match its digest or format.');
  console.log('Verified SHA-256: ' + saved.id);
  console.log('Mint: ' + saved.payload.receipt.mint);
  console.log('Captured: ' + saved.payload.receipt.checkedAt);
  console.log('Verify underlying claims with the linked Solana transactions.');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
