import { pathToFileURL } from 'node:url';
import { verifyLaunchArchive } from '../lib/proof/launch-receipt-archive.mjs';

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const digest = /^[0-9a-f]{64}$/;
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
// A production archive known to be replayable. This is a storage regression
// check, never a substitute for fresh data or a featured homepage example.
const stored = '94323c19beb5ebc26bfb5f8ddb6924dc2478f6fc4800ef0cfa5c1520142358df';

export async function checkPublicEvidence({ get = fetch, now = Date.now, verify = verifyLaunchArchive } = {}) {
  async function read(path, type = 'json') {
    const response = await get('https://proofoftouch.com' + path, { signal:AbortSignal.timeout(12000) });
    if (!response.ok) throw Error(path.split('?')[0] + ' returned HTTP ' + response.status);
    return type === 'html' ? await response.text() : await response.json();
  }

  const trend = await read('/api/trending-example');
  const pick = trend?.picks?.[0];
  if (trend?.kind !== 'featured' || !(trend.expiresAt > now()) || !address.test(pick?.mint ?? '')) {
    throw Error('No usable current discovery candidate.');
  }
  const mint = pick.mint;
  const check = await read('/api/mint-quick-check?mint=' + mint);
  if (check?.kind !== 'checked' || !check.facts?.some(row => row.source === 'Solana mint account' &&
      Number.isSafeInteger(row.slot) && row.slot > 0 && row.href === 'https://solscan.io/account/' + mint)) {
    throw Error('No finalized mint evidence for the current discovery candidate.');
  }

  const opening = await read('/api/live-launch-receipt?mint=' + mint);
  let live = null;
  if (opening?.kind === 'receipt') {
    if (opening.mint !== mint || !signature.test(opening.launch?.signature ?? '') ||
        !Number.isSafeInteger(opening.openingBuys) || opening.openingBuys < 0 || !digest.test(opening.id ?? '')) {
      throw Error('Launch evidence was returned but is inconsistent or was not archived.');
    }
    live = opening;
  } else if (opening?.kind !== 'no-anchor' || !Number.isSafeInteger(opening.transactionsRead) ||
      !Number.isSafeInteger(opening.exactMintTouches) || !Array.isArray(opening.references)) {
    throw Error('Launch evidence produced neither a receipt nor an explicit indexed sample.');
  }

  const id = live?.id ?? stored;
  const archived = await read('/api/launch-receipt?report=' + id);
  if (archived?.id !== id || !await verify(archived.id, archived.payload)) throw Error('Archive digest verification failed.');
  if (live && (archived.payload.receipt.mint !== mint || archived.payload.receipt.checkedAt !== live.checkedAt ||
      archived.payload.receipt.launch.signature !== live.launch.signature ||
      archived.payload.receipt.openingBuys !== live.openingBuys)) throw Error('Saved receipt changed or reopened another observation.');
  const page = await read('/launch-receipt?report=' + id, 'html');
  if (!page.includes('Launch evidence receipt')) throw Error('Saved receipt did not render.');

  if (live?.openingBuys > 0) {
    const buyer = live.buyers?.[0];
    if (!address.test(buyer?.wallet ?? '') || !signature.test(buyer.buy?.signature ?? '')) throw Error('Opening buy lacks a source transaction.');
    const funding = await read('/api/launch-funding?mint=' + mint + '&buyer=' + buyer.wallet);
    if (funding?.kind !== 'funding' || funding.mint !== mint || funding.wallet !== buyer.wallet ||
        funding.buy?.signature !== buyer.buy.signature || !Number.isSafeInteger(funding.transactionsRead) ||
        funding.transactionsRead < 0 || !Object.hasOwn(funding, 'payment')) throw Error('The opening buyer returned no matching funding sample.');
  }

  return { mint, archivedCurrent: Boolean(live), openingBuys:live?.openingBuys ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkPublicEvidence().then(({ archivedCurrent, openingBuys }) => {
    console.log('Current discovery, finalized mint facts and receipt replay checks passed.');
    if (openingBuys === null) console.log('::notice::Current mint has no launch anchor in the indexed sample; replay verified a separate saved receipt.');
    else if (openingBuys === 0) console.log('::notice::Current mint has a cited creation receipt; no opening buys were decoded from this sample.');
    else console.log('Current opening buys and first buyer funding checked: ' + openingBuys + '.');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
