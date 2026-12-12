import { cachedTransaction, exploreWallet, markets, readMarket, rpc } from './wallet-live';
import { readTokenAccounts } from './token-account-read.mjs';
import { tokenIconUrl } from './token-metadata';
import { directory } from './identity-live';
import { getStore } from './runtime';
import { rpcRequest } from './live';
import { normalizeTransferHistory } from './wallet-history.mjs';
import { cohortsFor, findingsFor, positionsFor, readActivity, sharedFunding, walletCaseSignatures } from './terminal.mjs';
import { directTokenTransfers, exitRoutesFor, recipientSales, exitSignatureCandidates, withTransferCheck, normalizedExitRoute, EXIT_LOOKBACK, EXIT_WINDOW, EXIT_ROUTE_LIMIT, EXIT_PAGE_SIZE } from './exit-trails.mjs';

import { closedRelayTransfers } from './relay-transfers.mjs';
import { classifySourceEvidence, indexedSourceRecords, sourceHistoryCandidates, traceAccounts, TRACE_ACCOUNT_LIMIT, TRACE_INDEX_LIMIT, TRACE_WINDOW_SECONDS, TRACE_FOLLOW_SECONDS } from './launch-account-trace.mjs';
import { reportOpening, reportMarket } from './report-fingerprint';
import { fetchPoolChart } from './market-chart-live';
import { loadTokenSparkline } from './sparkline.mjs';
import { launchBuyers } from './launch-buyers.mjs';
import { reconcileSale } from './sale-attribution.mjs';

export const TERMINAL_VERSION = '0.8.10';
const JITO = 'https://mainnet.block-engine.jito.wtf/api/v1/';
const NativeSOL = 'So11111111111111111111111111111111111111111';
const fulfilled = (result: PromiseSettledResult<any>) => result.status === 'fulfilled' ? result.value : null;

async function tipAccounts() {
  const store = getStore();
  const saved = await store.getState('terminal:tip-accounts');
  if (saved && Date.now() - saved.at < 86400000) return saved.addresses;
  try {
    const addresses = await rpcRequest('getTipAccounts', [], JITO + 'getTipAccounts');
    if (Array.isArray(addresses) && addresses.length) {
      await store.putState('terminal:tip-accounts', { addresses, at: Date.now() });
      return addresses;
    }
  } catch { /* Older published records still label tip destinations. */ }
  return saved?.addresses || [];
}

async function decodeSignatures(signatures: string[], limit: number) {
  const wanted = [...new Set(signatures)].slice(0, limit);
  const records: any[] = [];
  const deadline = Date.now() + 26000;
  for (let i = 0; i < wanted.length && Date.now() < deadline; i += 2) {
    const batch = await Promise.allSettled(wanted.slice(i, i + 2).map(async signature => ({ signature, tx: await cachedTransaction(signature), window: 'recent' })));
    for (const result of batch) if (result.status === 'fulfilled' && result.value.tx) records.push(result.value);
  }
  return { records, requested: wanted.length };
}

const PAGE_SIZE = 40;
async function addressPage(address: string, order: 'asc' | 'desc', {
  limit = PAGE_SIZE, from, to, outgoing = false, tokenAccounts = false, paginationToken,
}: { limit?: number; from?: number; to?: number; outgoing?: boolean; tokenAccounts?: boolean; paginationToken?: string } = {}) {
  const filters = {
    status: 'succeeded',
    ...(from == null ? {} : { blockTime: { gte: from, ...(to == null ? {} : { lte: to }) } }),
    ...(outgoing || tokenAccounts ? { tokenAccounts: 'balanceChanged' } : {}),
    ...(outgoing ? { tokenTransfer: { direction: 'out' } } : {}),
  };
  const result = await rpc('getTransactionsForAddress', [address, {
    transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1,
    sortOrder: order, limit, commitment: 'finalized', filters, ...(paginationToken?{paginationToken}:{}),
  }]);
  if (!Array.isArray(result?.data)) throw Error('Indexed transaction history unavailable.');
  const records = result.data.slice(0, limit).filter((tx: any) => tx?.transaction?.signatures?.[0] && tx.transaction.message && tx.meta && !tx.meta.err)
    .map((tx: any) => ({ signature: tx.transaction.signatures[0], tx, window: order === 'asc' ? 'early' : 'recent' }));
  return { records, returned: Math.min(result.data.length, limit), capped: result.data.length >= limit || Boolean(result.paginationToken),
    cursor: typeof result.paginationToken==='string' && result.paginationToken ? result.paginationToken : undefined };
}

async function outgoingSample(address: string, alreadyDecoded: Set<string>) {
  const from = Math.floor(Date.now() / 1000) - 90 * 86400;
  const signed = (row: any) => {
    const keys = row.tx.transaction?.message?.accountKeys;
    return Array.isArray(keys) && keys.some(account => account?.signer === true && account.pubkey === address);
  };
  const indexed = (await addressPage(address, 'desc', { limit: 24, from, outgoing: true }).catch(() => null))?.records ?? null;
  let records: any[] = (indexed || []).filter((row: any) => !alreadyDecoded.has(row.signature) && signed(row));
  let matched = indexed?.length || 0;
  let source = 'outgoing-index';
  if (!records.length) {
    try {
      // The transfer index also covers native SOL, including quote payments.
      const page = await rpc('getTransfersByAddress', [address, {
        limit: 50, direction: 'out', sortOrder: 'desc', solMode: 'merged',
        commitment: 'finalized', filters: { blockTime: { gte: from } },
      }]);
      if (!Array.isArray(page?.data)) throw Error('Outgoing transfers unavailable.');
      const transfers: { source: string; signature: string }[] = normalizeTransferHistory(address, page.data);
      const signatures = [...new Set(transfers.filter(row => row.source === address).map(row => row.signature))];
      matched = signatures.length;
      source = 'outgoing-receipts';
      records = (await decodeSignatures(signatures.filter(signature => !alreadyDecoded.has(signature)), 12)).records.filter(signed);
    } catch {
      if (!indexed) return { status: 'unavailable' as const, from, source, matched: 0, decoded: 0, records: [] };
    }
  }
  const times = records.map(row => row.tx.blockTime).filter((time: any) => Number.isFinite(time));
  return {
    status: 'available' as const, from, source, matched, decoded: records.length,
    through: times.length ? Math.min(...times) : null, records,
  };
}

async function currentHoldings(positions: any[]) {
  const result: Record<string, { amount: number; at: string }> = {};
  const deadline = Date.now() + 20000;
  for (let i = 0; i < positions.length && Date.now() < deadline; i += 3) {
    await Promise.allSettled(positions.slice(i, i + 3).map(async row => {
      const accounts = await readTokenAccounts(rpc, 'getTokenAccountsByOwner', [row.wallet, { mint: row.mint }, { encoding: 'jsonParsed', commitment: 'finalized' }]);
      if (!Array.isArray(accounts?.value)) return;
      const amounts = accounts.value.map((a: any) => {
        const token = a.account?.data?.parsed?.info?.tokenAmount;
        return Number(token?.amount) / 10 ** token?.decimals;
      });
      if (amounts.some((amount: number) => !Number.isFinite(amount))) return;
      result[row.id] = { amount: amounts.reduce((sum: number, amount: number) => sum + amount, 0), at: new Date().toISOString() };
    }));
  }
  return result;
}

export async function buildTerminal(kind: 'wallet' | 'token', address: string) {
  const store = getStore();
  let records: any[] = [], flow: any = null, metadata: Record<string, any> = {};
  let tokenMarket: (NonNullable<ReturnType<typeof reportMarket>> & { status: 'ready' }) | { status: 'missing' | 'unavailable' } | null = null, opening:Awaited<ReturnType<typeof reportOpening>>=null;
  const warnings: string[] = [];
  const coverage: any = { commitment: 'finalized', complete: false };
  const [registry, identities] = await Promise.all([tipAccounts(), directory()]);
  if (kind === 'wallet') {
    const cached = await store.getState('wallet-report:' + address);
    // A token-account transfer page can be dominated by unsolicited receipts.
    // A separate read of successful wallet-address transactions samples the
    // transactions where the wallet could have signed, including swaps.
    const [walletResult, indexedResult] = await Promise.allSettled([
      cached && Date.now() - Date.parse(cached.generatedAt) < 60000 ? cached : exploreWallet(address),
      addressPage(address, 'desc'),
    ]);
    const snapshot = fulfilled(walletResult), indexed = fulfilled(indexedResult)?.records || [];
    if (snapshot) {
      flow = { address, transfers: snapshot.transfers, flows: snapshot.flows, associations: snapshot.associations, coverage: snapshot.coverage };
    } else {
      warnings.push('The wallet transfer history was unavailable.');
    }
    if (indexed.length) {
      records = indexed;
      Object.assign(coverage, { requested: PAGE_SIZE, window: 'Up to 100 transfer records and 40 recent successful wallet-address transactions' });
    } else if (snapshot) {
      const result = await decodeSignatures(walletCaseSignatures(snapshot), 20);
      records = result.records;
      Object.assign(coverage, { requested: result.requested, window: 'Up to 100 transfer records and 20 supporting transactions' });
      warnings.push('The direct wallet history returned no usable records. Trade analysis used the transactions supporting the transfer sample.');
    } else {
      coverage.window = 'Targeted swap history';
    }
    if (!indexed.length && !records.length) {
      // The enhanced history methods can be unavailable on a standard Solana endpoint.
      const signatures = await rpc('getSignaturesForAddress', [address, { limit: 40, commitment: 'finalized' }]).catch(() => null);
      if (Array.isArray(signatures)) {
        const candidates = signatures.filter(row => row && !row.err && typeof row.signature === 'string').map(row => row.signature);
        const result = await decodeSignatures(candidates, 12);
        records = result.records;
        Object.assign(coverage, { requested: result.requested, window: 'Latest 40 wallet-address signatures, up to 12 successful transactions decoded' });
        warnings.push('Enhanced address history was unavailable. The sample covers this wallet address and may omit token-account activity.');
      }
    }
    coverage.transferRecords = flow?.transfers.length || 0;
  } else {
    const [accountResult, earlyResult, recentResult, marketResult, openingResult] = await Promise.allSettled([
      rpc('getAccountInfo', [address, { encoding: 'jsonParsed', commitment: 'finalized' }]),
      addressPage(address, 'asc'), addressPage(address, 'desc'), readMarket(address), reportOpening(address),
    ]);
    if (accountResult.status === 'rejected') {
      throw Object.assign(Error('Solana account data is unavailable. Try this token again shortly.'), { status: 503 });
    }
    const mint = accountResult.value?.value?.data?.parsed;
    if (!accountResult.value?.value) throw Object.assign(Error('Solana returned no finalized account for this address.'), { status: 404 });
    if (mint?.type !== 'mint') throw Error('This address is not a token mint. Choose Wallet to investigate a wallet address.');
    let earlyPage=fulfilled(earlyResult);
    const early:any[]=[...(earlyPage?.records||[])], recent=fulfilled(recentResult)?.records||[];
    const launchAnchor=readActivity(early,{mint:address}).launches.find(l=>l.mint===address);
    let launchPages=earlyPage?1:0;
    const visited=new Set<string>();
    // Spend the extra pages only on a witnessed launch whose sample has not
    // yet advanced outside its first 25 slots. Keep recent trades separate.
    while(launchAnchor&&launchPages<3&&earlyPage?.cursor&&!visited.has(earlyPage.cursor)&&
      !early.some(row=>row.tx.slot>=launchAnchor.slot+25)){
      const cursor=earlyPage.cursor;visited.add(cursor);
      const next=await addressPage(address,'asc',{paginationToken:cursor}).catch(()=>null);
      if(!next||!next.records.length)break;
      launchPages++;
      const known=new Set(early.map(row=>row.signature));
      early.push(...next.records.filter((row:any)=>!known.has(row.signature)));
      earlyPage=next;
    }
    coverage.launchPages=launchPages;
    const marketRead = marketResult.status === 'fulfilled' ? marketResult.value : { status: 'unavailable' };
    const pair = marketRead.status === 'ready' ? marketRead.pair : null;
    opening=fulfilled(openingResult);
    const priced = reportMarket(pair, address);
    const sparkline = priced?.pool ? await loadTokenSparkline((range: '24H' | '1H') => fetchPoolChart({ network: 'solana', pool: priced.pool, mint: address, name: pair?.baseToken?.symbol || address }, range)) : null;
    tokenMarket = priced ? { status: 'ready', ...priced, ...(sparkline ? { sparkline } : {}) } : { status: marketRead.status === 'missing' ? 'missing' : 'unavailable' };
    records = [...new Map([...early, ...recent].map(row => [row.signature, row])).values()];
    let standardHistory=false;
    if (!records.length && (earlyResult.status==='rejected'||recentResult.status==='rejected')) {
      const page=await rpc('getSignaturesForAddress',[address,{limit:24,commitment:'finalized'}]).catch(()=>null);
      if (Array.isArray(page)) {
        const signatures=page.filter(row=>row?.err===null&&typeof row.signature==='string').map(row=>row.signature);
        records=(await decodeSignatures(signatures,8)).records;
        standardHistory=records.length>0;
      }
    }
    if (!records.length && !opening && tokenMarket?.status !== 'ready') throw Object.assign(Error('Token history is unavailable for this mint. Try again shortly.'),{status:503});
    if (!records.length)warnings.push('No usable transaction sample was returned. Market and launch-index observations have independent sources.');
    metadata[address] = { name: pair?.baseToken?.name || 'Solana token', symbol: pair?.baseToken?.symbol || null, iconUrl: tokenIconUrl(pair?.info?.imageUrl) };
    Object.assign(coverage, { early: early.length, recent: standardHistory?records.length:recent.length, requested: records.length,
      window:standardHistory?'Up to eight recent finalized mint-address transactions via standard RPC':'Up to 120 early and 40 recent successful mint-address transactions' });
    if (earlyResult.status === 'rejected') warnings.push('The early transaction window was unavailable.');
    if (recentResult.status === 'rejected') warnings.push('The recent transaction window was unavailable.');
    warnings.push('Mint-address history can miss transactions involving only token accounts.');
  }
  const options = { wallet: kind === 'wallet' ? address : undefined, mint: kind === 'token' ? address : undefined, tips: registry };
  let activity = readActivity(records, options);
  if (kind === 'wallet') {
    if (activity.events.filter(row => row.side === 'buy' || row.side === 'sell').length < 4) {
      const { records: matches, ...scope } = await outgoingSample(address, new Set(records.map(row => row.signature)));
      coverage.tradeSearch = scope;
      if (matches.length) {
        records = [...new Map([...records, ...matches].map(row => [row.signature, row])).values()];
        activity = readActivity(records, options);
      }
      if (scope.status === 'unavailable') warnings.push('Outgoing transaction history was unavailable. Trade analysis used the decoded address sample.');
    }
    if (!records.length && !flow && coverage.tradeSearch?.status !== 'available') throw Object.assign(Error('Live Solana history is temporarily unavailable. Try this wallet again or open the historical case.'), { status: 503 });
    coverage.signedByWallet = activity.signedByWallet;
  }
  const launch = activity.launches[0];
  if (launch && kind === 'token') metadata[address] = { ...metadata[address], name: launch.name || metadata[address]?.name, symbol: launch.symbol || metadata[address]?.symbol };
  const cohorts = cohortsFor(activity.events, activity.tipReceipts);
  const draftPositions = positionsFor(activity.events, {}, launch);
  const priority = [...draftPositions].sort((a, b) => Number(b.wallet === launch?.creator) - Number(a.wallet === launch?.creator) || Number(cohorts[0]?.wallets.includes(b.wallet)) - Number(cohorts[0]?.wallets.includes(a.wallet)));
  const selected = priority.slice(0, 12);
  const holdings = await currentHoldings(selected);
  const positions = positionsFor(activity.events, holdings, launch);
  if (kind === 'wallet') {
    const assets = [...new Set([...positions.map(row => row.mint), ...(flow?.flows || []).map((row: any) => row.asset)])]
      .filter(mint => mint && mint !== 'SOL' && mint !== NativeSOL).slice(0, 8);
    await Promise.allSettled(assets.map(async mint => {
      const pair = await markets(mint);
      if (pair) metadata[mint] = { name: pair.baseToken?.name, symbol: pair.baseToken?.symbol, iconUrl: tokenIconUrl(pair.info?.imageUrl) };
    }));
  }
  const exitTransfers = kind === 'wallet' ? directTokenTransfers(address, records) : [];
  const tokenTransfers = kind === 'token' ? [...directTokenTransfers(null, records, address), ...closedRelayTransfers(records, address)] : undefined;
  const addresses = new Set([address, ...(tokenTransfers || []).flatMap(row => [row.source, row.recipient]), ...positions.map(row => row.wallet), ...activity.launches.flatMap(row => [row.creator, row.payer]), ...(flow?.flows || []).map((row: any) => row.wallet), ...exitTransfers.map(row => row.recipient)]);
  const names = Object.fromEntries(identities.records.filter((row: any) => addresses.has(row.address)).map((row: any) => [row.address, row]));
  if (flow) flow.identities = names;
  const report: any = {
    version: TERMINAL_VERSION, id: crypto.randomUUID(), kind, address, generatedAt: new Date().toISOString(),
    title: kind === 'wallet' ? names[address]?.name || 'Wallet case' : metadata[address]?.name || 'Token case',
    identities: names, metadata, ...(kind==='token'?{tokenMarket,opening}:{}), flow, events: activity.events, positions, cohorts, tips: activity.tipReceipts, exitTransfers, tokenTransfers,
    launches: activity.launches, signatures: records.map(row => row.signature),
    coverage: { ...coverage, decoded: records.length, withoutPositionChange: activity.irrelevant, balancesRead: Object.keys(holdings).length, balancesRequested: selected.length, tipRegistry: Boolean(registry.length) },
    warnings: [...warnings, 'Quote movements come from settlement transfers or wallet balance changes. SOL balance changes can include rent and tips.', 'Same-slot cohorts and shared funding are investigative leads. Finalized bundle receipts establish transaction membership.'],
  };
  report.findings = findingsFor(report);
  await store.putState('terminal-case:' + report.id, report);
  await store.putState('terminal-latest:' + kind + ':' + address, { id: report.id, at: Date.now() });
  await store.append('terminal-snapshot', address, { caseId: report.id, kind, coverage: report.coverage, findings: report.findings, signatures: report.signatures });
  return report;
}

export async function checkExitRoute(transfer: ReturnType<typeof directTokenTransfers>[number], now = Math.floor(Date.now() / 1000)) {
  const start = Date.parse(transfer.time) / 1000;
  const end = Math.min(start + EXIT_WINDOW, now);
  let historyScope = 'wallet-index', historySignatures: number | null = null;
  let page = start <= end ? await addressPage(transfer.recipient, 'asc', {
    limit: EXIT_PAGE_SIZE, from: start, to: end, tokenAccounts: true,
  }).catch(() => null) : null;
  if (!page && start <= end) {
    historyScope = transfer.destination ? 'destination-account' : 'recipient-address';
    const signatures = await rpc('getSignaturesForAddress', [transfer.destination || transfer.recipient, {
      limit: EXIT_PAGE_SIZE, commitment: 'finalized', ...(transfer.destination ? { until: transfer.signature } : {}),
    }]).catch(() => null);
    if (Array.isArray(signatures)) {
      historySignatures = signatures.length;
      const candidates = exitSignatureCandidates(signatures, transfer, end);
      const { records } = await decodeSignatures(candidates, 5);
      page = { records, returned: candidates.length, capped: signatures.length >= EXIT_PAGE_SIZE, cursor: undefined };
    }
  }
  const events = page ? readActivity(page.records, { wallet: transfer.recipient, mint: transfer.mint }).events : [];
  return {
    status: page ? 'checked' : 'unavailable', from: start, through: end, open: end < start + EXIT_WINDOW, at: Date.now(),
    historyScope, historySignatures, decoded: page?.records.length ?? 0, returned: page?.returned ?? 0,
    sampledThrough: page?.records.reduce((latest: number | null, row: any) =>
      Number.isFinite(row.tx.blockTime) ? Math.max(latest ?? 0, row.tx.blockTime) : latest, null) ?? null,
    capped: page?.capped ?? false, sales: recipientSales(transfer, events, end),
  };
}

export async function traceTokenSources(report: any) {
  const at=Date.now(), mint=report.address;
  const account=await rpc('getAccountInfo',[mint,{encoding:'jsonParsed',commitment:'finalized'}]).catch(()=>null);
  const anchors=traceAccounts(mint,account?.value?.owner,report.launches,report.events);
  const known=new Set<string>(report.signatures||[]);
  const candidates=new Set<string>();
  const indexedRecords=new Map<string,any>();
  let read=0,capped=0,indexed=0,fallback=0,continuations=0;
  const standardPages=new Map<string,any[]>();
  for(let i=0;i<anchors.length&&Date.now()-at<16000;i+=3){
    await Promise.all(anchors.slice(i,i+3).map(async (a:any)=>{
      const start=Date.parse(a.time)/1000;
      const history=await addressPage(a.account,'asc',{from:start-2,to:start+TRACE_WINDOW_SECONDS,limit:TRACE_INDEX_LIMIT}).catch(()=>null);
      if(history){
        read++;indexed++;
        for(const row of indexedSourceRecords(a,history.records,known))indexedRecords.set(row.signature,row);
        let limited=history.capped;
        if(limited&&continuations<3&&Date.now()-at<12000){
          continuations++;
          const bounds={from:start-2,to:start+TRACE_WINDOW_SECONDS,limit:TRACE_INDEX_LIMIT};
          // Keep the same anchor and prefer the next older-to-newer page; when no
          // cursor is supplied, sample the opposite end without calling it complete.
          const next=await addressPage(a.account,history.cursor?'asc':'desc',{...bounds,paginationToken:history.cursor}).catch(()=>null);
          if(next){
            for(const row of indexedSourceRecords(a,next.records,known))indexedRecords.set(row.signature,row);
            if(history.cursor && !next.capped)limited=false;
          }
        }
        if(limited)capped++;
        return;
      }
      if(Date.now()-at>=16000)return;
      const rows=await rpc('getSignaturesForAddress',[a.account,{commitment:'finalized',limit:TRACE_ACCOUNT_LIMIT}]).catch(()=>null);
      if(!Array.isArray(rows))return;
      read++;fallback++;standardPages.set(a.account,rows);if(rows.length>=TRACE_ACCOUNT_LIMIT)capped++;
      for(const sig of sourceHistoryCandidates(a,rows,known))candidates.add(sig);
    }));
  }
  // A busy mint's recent page often advances past these buyers' exits. Search a
  // separate post-launch interval on a small, fixed number of source accounts.
  const follow=anchors.slice(0,6);
  let followRead=0,followCapped=0,followRecent=0;
  for(let i=0;i<follow.length&&Date.now()-at<14000;i+=3){
    await Promise.all(follow.slice(i,i+3).map(async(a:any)=>{
      const start=Date.parse(a.time)/1000;
      const page=await addressPage(a.account,'asc',{from:start+TRACE_WINDOW_SECONDS+1,to:start+TRACE_FOLLOW_SECONDS,limit:16}).catch(()=>null);
      if(!page)return;
      followRead++;if(page.capped)followCapped++;
      for(const row of indexedSourceRecords(a,page.records,known,TRACE_WINDOW_SECONDS+1,TRACE_FOLLOW_SECONDS))indexedRecords.set(row.signature,row);
    }));
  }
  const followCandidates=new Set<string>();
  for(const a of follow){
    const page=standardPages.get(a.account);
    if(!page)continue;
    const recent=sourceHistoryCandidates(a,page,known,Infinity,TRACE_WINDOW_SECONDS+1,TRACE_FOLLOW_SECONDS);
    if(recent.length){followRecent++;for(const sig of recent)followCandidates.add(sig);}
  }
  const missing=[...new Set([...followCandidates,...candidates])].filter(sig=>!indexedRecords.has(sig));
  const {records}=await decodeSignatures(missing,27);
  const evidence=classifySourceEvidence(mint,[...indexedRecords.values(),...records],anchors);
  return {at,accounts:anchors.length,read,capped,indexed,fallback,followAccounts:follow.length,followRead,followCapped,followRecent,candidates:indexedRecords.size+missing.length,decoded:indexedRecords.size+records.length,...evidence};
}

export async function verifyTokenSaleAmount(transfer:any, signature:string) {
  const unavailable=(reason:string)=>({status:'unknown',reason});
  if(!transfer.destination)return unavailable('The destination token account was not recorded.');
  const [credit,sale,page]=await Promise.all([
    cachedTransaction(transfer.signature).catch(()=>null),cachedTransaction(signature).catch(()=>null),
    rpc('getSignaturesForAddress',[transfer.destination,{before:signature,limit:30,commitment:'finalized'}]).catch(()=>null),
  ]);
  if(!credit||!sale||!Array.isArray(page))return unavailable('Finalized token-account history is unavailable.');
  const observed=readActivity([{signature,tx:sale}],{wallet:transfer.recipient,mint:transfer.mint}).events
    .some((e:any)=>e.side==='sell'&&e.status==='observed'&&e.wallet===transfer.recipient&&e.mint===transfer.mint);
  if(!observed)return unavailable('The raw receipt did not establish an observed sale.');
  const until=page.findIndex((r:any)=>r.signature===transfer.signature);
  if(until<0)return unavailable('The history sample did not reach the transfer.');
  const interval=page.slice(0,until);
  if(interval.some((r:any)=>!Number.isSafeInteger(r.slot)||r.slot<credit.slot||r.slot>sale.slot||r.err===undefined))
    return unavailable('The receipt window did not reconcile.');
  const history=interval.filter((r:any)=>r.err===null).reverse().map((r:any)=>r.signature);
  if(history.length>6)return unavailable('More intervening receipts than this check can verify.');
  const {records}=await decodeSignatures(history,6);
  return reconcileSale(transfer,credit,sale,history,records.map((r:any)=>r.tx));
}

export async function traceExits(report: any) {
  const now = Math.floor(Date.now() / 1000), from = now - EXIT_LOOKBACK;
  const source = await addressPage(report.address, 'desc', {
    limit: EXIT_PAGE_SIZE, from, to: now, outgoing: true,
  }).catch(() => null);
  const extra = source ? directTokenTransfers(report.address, source.records) : [];
  const routes = exitRoutesFor([...(report.exitTransfers || []), ...extra]);
  const previous = new Map<string, any>((report.exitTrail?.routes || []).map((raw: any) => [raw.id, normalizedExitRoute(raw)]));
  // Retain checked receipts when a fresh outgoing page has advanced past their sends.
  for (const saved of previous.values()) {
    const kept = saved.transfers.filter((tx: any) => saved.checks?.[tx.signature]);
    if (!kept.length) continue;
    const current = routes.find(route => route.id === saved.id);
    if (current) {
      const known = new Set(current.transfers.map((tx: any) => tx.signature));
      current.transfers.push(...kept.filter((tx: any) => !known.has(tx.signature)));
      current.transfers.sort((a: any, b: any) => b.slot - a.slot || (b.index ?? -1) - (a.index ?? -1));
    } else routes.push({ ...saved, transfers: kept });
  }
  const targets = routes.filter(route => {
    const sentAt = Date.parse(route.transfers[0].time) / 1000;
    return sentAt >= from && sentAt <= now;
  }).slice(0, EXIT_ROUTE_LIMIT);
  const checked = await Promise.all(targets.map(async route => [route.id, await checkExitRoute(route.transfers[0], now)] as const));
  const checks = new Map(checked);
  const directoryRows = (await directory()).records;
  const recipients = new Set(routes.map(row => row.recipient));
  const identities = Object.fromEntries(directoryRows.filter((row: any) => recipients.has(row.address)).map((row: any) => [row.address, row]));
  return {
    at: new Date().toISOString(), from, identities, manualChecks: report.exitTrail?.manualChecks || 0,
    source: { available: Boolean(source), decoded: source?.records.length ?? 0, capped: source?.capped ?? false },
    routes: routes.map(route => {
      const saved = previous.get(route.id);
      const merged = { ...route, checks: saved?.checks || {}, saleReceipts: saved?.saleReceipts || {} };
      const result = checks.get(route.id);
      return result ? withTransferCheck(merged, route.transfers[0], result) : merged;
    }),
  };
}

export async function traceFunding(report: any) {
  const bought = report.positions.filter((row: any) => row.firstBuy);
  const firstGroup=report.kind==='token'?launchBuyers(report.address,report.launches.find((r:any)=>r.mint===report.address),report.events):null;
  const signatures=new Set(firstGroup?.signatures||[]);
  const launchWallets=report.kind==='token'?report.events.filter((r:any)=>r.mint===report.address&&r.status==='observed'&&r.side==='buy'&&signatures.has(r.signature)).sort((a:any,b:any)=>b.amount-a.amount).map((r:any)=>r.wallet):[];
  const wallets = [...new Set([...launchWallets, ...(report.cohorts[0]?.wallets || []), ...bought.map((row: any) => row.wallet)])].slice(0, 6) as string[];
  const rows: any[] = [], unavailable: string[] = [];
  for (let i = 0; i < wallets.length; i += 2) {
    await Promise.allSettled(wallets.slice(i, i + 2).map(async wallet => {
      const entry = report.events.filter((row:any)=>row.wallet===wallet&&row.side==='buy'&&(report.kind!=='token'||row.mint===report.address&&row.status==='observed')).sort((a:any,b:any)=>a.slot-b.slot)[0];
      if (!entry?.time) { unavailable.push(wallet); return; }
      const end = Math.floor(Date.parse(entry.time) / 1000);
      try {
        const result = await rpc('getTransfersByAddress', [wallet, { mint: NativeSOL, direction: 'in', limit: 40, commitment: 'finalized', filters: { blockTime: { gte: end - 86400, lte: end } } }]);
        if (!Array.isArray(result?.data)) throw Error('Transfer history unavailable.');
        rows.push({ wallet, entry, transfers: normalizeTransferHistory(wallet, result.data) });
      } catch { unavailable.push(wallet); }
    }));
  }
  const groups = sharedFunding(rows);
  return { groups, wallets, unavailable, at: new Date().toISOString() };
}
