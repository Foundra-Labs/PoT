import { decode58 } from './core.mjs';
import { transactionReadParams } from './rpc-transport.mjs';
import { walletAddress, extractWalletActivity } from './wallet.mjs';
import { cohortsFor, findingsFor, positionsFor, readActivity } from './terminal.mjs';
import {
  directTokenTransfers, exitRoutesFor, exitSignatureCandidates, normalizedExitRoute, recipientSales, withTransferCheck,
  EXIT_CACHE_MS, EXIT_MANUAL_LIMIT, EXIT_PAGE_SIZE, EXIT_WINDOW,
} from './exit-trails.mjs';

const endpoint = 'https://solana-rpc.publicnode.com';
const receiptLimit = 5;
type Method = 'getSignaturesForAddress' | 'getTransaction';
type SignatureRow = { signature: string; slot: number; err: unknown; blockTime: number | null };
type RecordRow = { signature: string; tx: any; window: string };

async function rpc(method: Method, params: unknown[]) {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: method, method, params: transactionReadParams(method, params) }),
    });
  } catch {
    throw Error('The browser could not reach PublicNode’s Solana endpoint. Its availability or browser access may be limited.');
  }
  if (!response.ok) throw Error(response.status === 429 ? 'PublicNode’s Solana endpoint rate-limited this read. Try again later.' :
    'PublicNode’s Solana endpoint rejected this read (HTTP ' + response.status + ').');
  const body = await response.json().catch(() => null) as { error?: { code?: number }; result?: any } | null;
  if (body?.error) throw Error('PublicNode’s Solana endpoint returned an error for ' + method + ' (RPC ' + (Number.isSafeInteger(body.error.code) ? body.error.code : 'error') + ').');
  if (!body || !Object.hasOwn(body, 'result')) throw Error('PublicNode’s Solana endpoint returned an unreadable response.');
  return body.result;
}

async function signaturePage(address: string, until?: string): Promise<SignatureRow[]> {
  walletAddress(address);
  if (until != null && (until.length > 88 || decode58(until).length !== 64)) throw Error('The source receipt signature is invalid.');
  const page = await rpc('getSignaturesForAddress', [address, {
    limit: EXIT_PAGE_SIZE, commitment: 'finalized', ...(until ? { until } : {}),
  }]);
  if (!Array.isArray(page)) throw Error('PublicNode’s Solana endpoint did not return a transaction history page.');
  const rows = page.slice(0, EXIT_PAGE_SIZE);
  if (rows.some(row => !row || !Number.isSafeInteger(row.slot) || typeof row.signature !== 'string' ||
    row.signature.length > 88 || decode58(row.signature).length !== 64 || !Object.hasOwn(row, 'err'))) {
    throw Error('PublicNode’s Solana endpoint returned an incomplete signature record.');
  }
  return rows;
}

async function readReceipts(candidates: string[]) {
  const requested = [...new Set(candidates)].slice(0, receiptLimit);
  const records: RecordRow[] = [];
  let failure = '';
  for (const signature of requested) {
    try {
      const tx = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
      if (!tx?.meta || tx.meta.err !== null || tx.transaction?.signatures?.[0] !== signature || !tx.transaction.message ||
          !Number.isSafeInteger(tx.slot)) throw Error('A finalized receipt was unavailable or incomplete.');
      records.push({ signature, tx, window: 'recent' });
    } catch (err) {
      failure = err instanceof Error ? err.message : 'The PublicNode receipt read was unavailable.';
      // Avoid sending another burst to a rate-limited or unreachable endpoint.
      if (failure.includes('rate-limited') || failure.includes('could not reach')) break;
    }
  }
  if (requested.length && !records.length) throw Error(failure || 'PublicNode’s Solana endpoint did not return any requested receipts.');
  return { requested: requested.length, records };
}

export async function readBrowserWallet(address: string) {
  const rows = await signaturePage(address);
  const candidates = rows.filter(row => row.err === null).map(row => row.signature);
  const { requested, records } = await readReceipts(candidates);
  const generatedAt = new Date().toISOString();
  const activity = readActivity(records, { wallet: address });
  const exitTransfers = directTokenTransfers(address, records);
  const coverage = {
    commitment: 'finalized', complete: false, signatures: rows.length, sampled: requested, requested,
    decoded: records.length, failedSkipped: rows.length - candidates.length,
    withoutPositionChange: activity.irrelevant, signedByWallet: activity.signedByWallet,
    balancesRead: 0, balancesRequested: 0, tipRegistry: false,
    window: 'Solana mainnet via PublicNode. Read ' + rows.length + ' recent wallet-address signatures and decoded ' +
      records.length + ' of ' + requested + ' selected successful receipts. Other token-account activity can be missing',
  };
  const movement = extractWalletActivity(address, records);
  const report = {
    id: crypto.randomUUID(), kind: 'wallet', title: 'Wallet case', address, generatedAt, browserWallet: true,
    identities: {}, metadata: {}, flow: { ...movement, address, identities: {}, coverage },
    events: activity.events, positions: positionsFor(activity.events, {}, activity.launches[0]),
    cohorts: cohortsFor(activity.events, activity.tipReceipts), tips: activity.tipReceipts, launches: activity.launches,
    signatures: records.map(row => row.signature), exitTransfers, coverage,
    warnings: [coverage.window + '.', 'Current holdings, market metadata and wallet identity were outside this read.'],
    exitTrail: {
      at: generatedAt, from: 0, manualChecks: 0, routes: exitRoutesFor(exitTransfers),
      source: { available: true, decoded: records.length, capped: rows.length >= EXIT_PAGE_SIZE || candidates.length > requested,
        description: coverage.window + '.' },
    },
  };
  return { ...report, findings: findingsFor(report) };
}

export async function checkBrowserTransfer(report: any, routeId: string, signature: string) {
  if (report?.browserWallet !== true || report.kind !== 'wallet') throw Error('Open a direct public wallet case to check a transfer.');
  const scan = report.exitTrail;
  const index = scan?.routes?.findIndex((row: any) => row.id === routeId) ?? -1;
  if (index < 0) throw Error('Choose a recipient from this wallet case.');
  const route = normalizedExitRoute(scan.routes[index]);
  const transfer = route.transfers.find((row: any) => row.signature === signature && row.source === report.address);
  if (!transfer) throw Error('Choose a transfer from this recipient trail.');
  const existing = route.checks?.[signature];
  if (existing?.status === 'checked' && (!existing.open || Date.now() - existing.at < EXIT_CACHE_MS)) return report;
  if ((scan.manualChecks || 0) >= EXIT_MANUAL_LIMIT) throw Error('This case reached its individual check limit.');
  const from = Date.parse(transfer.time) / 1000;
  const through = Math.min(from + EXIT_WINDOW, Math.floor(Date.now() / 1000));
  if (!Number.isFinite(from) || through < from) throw Error('The source receipt has no usable transfer window.');
  const rows = await signaturePage(transfer.destination || transfer.recipient, transfer.destination ? transfer.signature : undefined);
  const candidates = exitSignatureCandidates(rows, transfer, through);
  const { records } = await readReceipts(candidates);
  const activity = readActivity(records, { wallet: transfer.recipient, mint: transfer.mint });
  const sales = recipientSales(transfer, activity.events, through);
  const check = {
    coverageNote: 'Read directly from PublicNode’s Solana mainnet RPC using finalized commitment.',
    status: 'checked', from, through, open: through < from + EXIT_WINDOW, at: Date.now(),
    returned: candidates.length, decoded: records.length, capped: rows.length >= EXIT_PAGE_SIZE,
    historyScope: transfer.destination ? 'destination-account' : 'recipient-address', historySignatures: rows.length,
    sampledThrough: records.reduce<number | null>((latest, { tx }) => Number.isFinite(tx.blockTime) ?
      Math.max(tx.blockTime, latest ?? 0) : latest, null),
    sales,
  };
  const routes = scan.routes.slice();
  routes[index] = withTransferCheck(route, transfer, check);
  return { ...report, exitTrail: { ...scan, routes, manualChecks: (scan.manualChecks || 0) + 1 } };
}
