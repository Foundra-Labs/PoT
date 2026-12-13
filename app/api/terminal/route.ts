import { enforceRequestRate, readJsonBody } from '@/lib/proof/request-security.mjs';
import { buildTerminal, checkExitRoute, TERMINAL_VERSION, traceExits, traceFunding, traceTokenSources, verifyTokenSaleAmount } from '@/lib/proof/terminal-live';
import { EXIT_CACHE_MS, EXIT_MANUAL_LIMIT, EXIT_LOOKBACK, exitRoutesFor, normalizedExitRoute, withTransferCheck, recipientSales } from '@/lib/proof/exit-trails.mjs';
import { getStore } from '@/lib/proof/runtime';
import { researchIdentity, withPublicResearch } from '@/lib/proof/research';
import { publishedDepth,runLaunchResearch } from '@/lib/proof/deep-launch-live';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { sameOrigin } from '@/lib/proof/access';
import { walletAddress, assessBundleReceipt } from '@/lib/proof/wallet.mjs';
import { loadXPost, scanPostWindow } from '@/lib/proof/social-live';
import { env } from 'cloudflare:workers';
import { publishInvestigationReport } from '@/lib/proof/investigation-report-live';
import { grokEvidenceConfigured, loadTokenXEvidence, summarizeXEvidence } from '@/lib/proof/x-evidence-live';
import { observedMintEvents, xEvidenceReceipt } from '@/lib/proof/x-evidence';
import { parsePostLink, POST_WINDOWS } from '@/lib/proof/case-signals.mjs';
import { relatedLookup } from '@/lib/proof/lookup-links.mjs';
import { rpcRequest } from '@/lib/proof/live';
import { publicError } from '@/lib/proof/public-error.mjs';
import { cachedReportOnCooldown } from '@/lib/proof/lookup-cooldown.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const input = await readJsonBody(request);
    const store = getStore(), identity = await researchIdentity(request);
    if (input.action === 'scan') {
      if (input.kind !== 'wallet' && input.kind !== 'token') throw Error('Choose wallet or token mode.');
      walletAddress(input.address);
      const latest = await store.getState('terminal-latest:' + input.kind + ':' + input.address);
      const savedCase = async () => {
        if (!latest?.id || Date.now() - latest.at >= 10 * 60 * 1000) return null;
        const saved = await store.getState('terminal-case:' + latest.id);
        return saved?.version === TERMINAL_VERSION ? saved : null;
      };
      let report = latest && Date.now() - latest.at < 60000 ? await savedCase() : null;
      if (report?.version !== TERMINAL_VERSION) {
        try {
          report = await withPublicResearch(request, () => buildTerminal(input.kind, input.address));
        } catch (error) {
          const cached = cachedReportOnCooldown(error, await savedCase());
          if (!cached) throw error;
          report = cached;
        }
      }
      const ticket = crypto.randomUUID();
      await store.putState('terminal-session:' + ticket, { owner: identity.owner, id: report.id, root: report.id, expires: Date.now() + 600000 });
      return Response.json({ ...report, depth: report.kind==='token'?await publishedDepth(report.address):null, ticket }, { headers });
    }
    if (!['launch-depth','launch-path','funding', 'bundle', 'drill', 'x-post', 'x-search', 'x-evidence-summary', 'x-scan', 'exit-trails', 'token-recipient', 'token-source-trace', 'token-sale-amount', 'investigation-report'].includes(input.action)) throw Error('Unknown case action.');
    const session = await store.getState('terminal-session:' + input.ticket);
    if (!session || session.owner !== identity.owner || session.expires < Date.now()) throw Object.assign(Error('The case session expired. Open a fresh case.'), { status: 410 });
    const lock = 'terminal-operation:' + session.id, owner = crypto.randomUUID();
    if (!await store.acquire(lock, owner, 100)) throw Object.assign(Error('Another case operation is running.'), { status: 429 });
    try {
      const report = await store.getState('terminal-case:' + session.id);
      if (!report) throw Error('Case unavailable. Start a fresh investigation.');
      if (input.action === 'investigation-report') {
        if (report.kind !== 'token') throw Error('Open a token case to prepare an investigation report.');
        await enforceRequestRate(store, request, 'terminal-investigation-report', 8, env);
        const access = await workspaceEntitlement(request);
        const commit = typeof env.POT_SOURCE_COMMIT === 'string' ? env.POT_SOURCE_COMMIT : '';
        return Response.json(await publishInvestigationReport(report, {
          includeNarrative: input.includeNarrative === true, allowNarrative: access.tools, commit,
          generatedAt: new Date().toISOString(),
        }), { headers });
      }
      if(input.action==='launch-depth'||input.action==='launch-path')return Response.json({depth:await runLaunchResearch(request,report,input)},{headers});
      if (input.action === 'token-source-trace') {
        if (report.kind !== 'token') throw Error('Open an exact token case first.');
        let trace=report.tokenSourceTrace;
        if (!trace) {
          await enforceRequestRate(store, request, 'terminal-token-source-trace', 2, env);
          trace=await traceTokenSources(report);
          report.tokenSourceTrace=trace;
          const byId=new Map((report.tokenTransfers||[]).map((r:any)=>[r.id,r]));
          for(const transfer of trace.transfers)if(!byId.has(transfer.id))byId.set(transfer.id,transfer);
          report.tokenTransfers=[...byId.values()];
          await store.putState('terminal-case:' + session.id, report);
        }
        return Response.json({trace}, {headers});
      }
      if (input.action === 'token-sale-amount') {
        if (report.kind !== 'token' || typeof input.saleSignature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(input.saleSignature))
          throw Error('Select an observed sale from this token case.');
        const transfer=report.tokenTransfers?.find((row:any)=>row.id===input.transferId && row.mint===report.address);
        if (!transfer) throw Object.assign(Error('Choose a transfer from this token case.'),{status:404});
        const checked=await store.getState('terminal-token-recipient:v1:' + transfer.id + ':' + transfer.mint);
        const sales=recipientSales(transfer,[...(report.events || []),...(checked?.sales || [])].filter((r:any)=>r.status==='observed'&&r.signature===input.saleSignature),Infinity);
        if(!sales.length)throw Object.assign(Error('Select a later observed sale from this case.'),{status:404});
        const key='terminal-token-sale-amount:v1:' + transfer.id + ':' + input.saleSignature;
        const saved=await store.getState(key);
        if(saved && (saved.proof.status==='verified' || Date.now()-saved.at<120000))return Response.json({proof:saved.proof},{headers});
        const usageKey='terminal-token-amount-limit:'+input.ticket;
        const used=Number(await store.getState(usageKey))||0;
        if(used>=3)throw Object.assign(Error('This session has used its three amount checks.'),{status:429});
        await enforceRequestRate(store,request,'terminal-token-sale-amount',4,env);
        await store.putState(usageKey,used+1);
        const proof=await verifyTokenSaleAmount(transfer,input.saleSignature);
        await store.putState(key,{at:Date.now(),proof});
        return Response.json({proof},{headers});
      }
      if (input.action === 'token-recipient') {
        if (report.kind !== 'token') throw Error('Open an exact token case first.');
        const transfer = report.tokenTransfers?.find((row: any) => row.id === input.transferId && row.mint === report.address);
        if (!transfer) throw Object.assign(Error('Choose a transfer from this token case.'), { status: 404 });
        const key = 'terminal-token-recipient:v1:' + transfer.id + ':' + transfer.mint;
        let check = await store.getState(key);
        if (!check || Date.now() - check.at >= (check.status !== 'checked' || check.open ? EXIT_CACHE_MS : 3600000)) {
          const usageKey = 'terminal-token-recipient-limit:' + input.ticket;
          const count = Number(await store.getState(usageKey)) || 0;
          if (count >= 3) throw Object.assign(Error('This session has used its three recipient checks.'), { status: 429 });
          await enforceRequestRate(store, request, 'terminal-token-recipient', 6, env);
          await store.putState(usageKey, count + 1);
          const result = await checkExitRoute(transfer);
          check = { ...result, sales: result.sales.filter(row => row.status === 'observed') };
          await store.putState(key, check);
        }
        return Response.json({ check }, { headers });
      }
      if (input.action === 'x-search' || input.action === 'x-evidence-summary') {
        if (report.kind !== 'token') throw Error('Open a token case to find contract address and cashtag posts.');
        const access = await workspaceEntitlement(request);
        if (!access.tools) throw Object.assign(Error('Live X research requires an active Pro pass or admin access.'), {status:access.signedIn ? 402 : 401});
        const symbol = report.metadata?.[report.address]?.symbol;
        const [{ search, table }, grokConfigured] = await Promise.all([
          loadTokenXEvidence(report.address, symbol, observedMintEvents(report)),
          grokEvidenceConfigured(),
        ]);
        if (input.action === 'x-search') {
          report.xEvidence = xEvidenceReceipt(table, null);
          await store.putState('terminal-case:' + session.id, report);
          return Response.json({ search, evidence: table, grokConfigured }, { headers });
        }
        const summary = await summarizeXEvidence(table);
        report.xEvidence = xEvidenceReceipt(table, summary);
        await store.putState('terminal-case:' + session.id, report);
        return Response.json({ evidence: table, summary }, { headers });
      }
      if (input.action === 'x-post' || input.action === 'x-scan') {
        const link = parsePostLink(input.url);
        const usageKey = 'terminal-social:' + input.ticket;
        const usage = await store.getState(usageKey) || { posts: [], scans: [] };
        if (!usage.posts.includes(link.id) && usage.posts.length >= 6) throw Error('This case session supports up to six X post lookups.');
        if (input.action === 'x-post') {
          const post = await loadXPost(input.url);
          usage.posts = [...new Set([...usage.posts, link.id])];
          await store.putState(usageKey, usage);
          return Response.json({ post }, { headers });
        }
        const minutes = Number(input.minutes);
        if (!POST_WINDOWS.includes(minutes)) throw Error('Choose a supported comparison window.');
        const windowId = link.id + ':' + minutes;
        const scanKey = 'terminal-post-window:' + report.id + ':' + windowId;
        const saved = await store.getState(scanKey);
        if (saved && Date.now() - Date.parse(saved.at) < 300000) return Response.json({ scan: saved }, { headers });
        if (!usage.scans.includes(windowId) && usage.scans.length >= 2) throw Error('This case session supports two targeted post windows. You can still compare the saved case sample.');
        const post = await loadXPost(input.url);
        const scan = await scanPostWindow(report, post, minutes);
        usage.posts = [...new Set([...usage.posts, link.id])];
        usage.scans = [...new Set([...usage.scans, windowId])];
        await store.putState(usageKey, usage);
        await store.putState(scanKey, scan);
        return Response.json({ scan, post }, { headers });
      }
      if (input.action === 'drill') {
        const kind = input.kind ?? 'token';
        if (kind !== 'wallet' && kind !== 'token') throw Error('Choose wallet or token mode.');
        walletAddress(input.address);
        let related = relatedLookup(report, kind, input.address);
        if (!related) {
          const usage = await store.getState('terminal-social:' + input.ticket);
          for (const windowId of (usage?.scans || []).slice(0, 2)) {
            const scan = await store.getState('terminal-post-window:' + report.id + ':' + windowId);
            if (scan && relatedLookup({ events: scan.events, flow: { transfers: scan.transfers } }, kind, input.address)) { related = true; break; }
          }
        }
        if (!related) throw Object.assign(Error('Choose a wallet or token observed in this case.'), { status: 404 });
        const root = session.root || session.id;
        const key = 'terminal-linked:' + identity.owner + ':' + root;
        const linkLock = key + ':lock';
        if (!await store.acquire(linkLock, owner, 100)) throw Object.assign(Error('Another linked lookup is running.'), { status: 429 });
        try {
          const links = await store.getState(key) || {};
          const target = kind + ':' + input.address;
          if (!links[target] && Object.keys(links).length >= 6) throw Object.assign(Error('This case has reached six linked lookups. Start a fresh lookup to continue.'), { status: 409 });
          let child = links[target] ? await store.getState('terminal-case:' + links[target]) : null;
          if (child?.version !== TERMINAL_VERSION) {
            const latest = await store.getState('terminal-latest:' + target);
            child = latest && Date.now() - latest.at < 60000 ? await store.getState('terminal-case:' + latest.id) : null;
            if (child?.version !== TERMINAL_VERSION) child = await buildTerminal(kind, input.address);
            await store.putState(key, { ...links, [target]: child.id });
          }
          const ticket = crypto.randomUUID();
          await store.putState('terminal-session:' + ticket, { owner: identity.owner, id: child.id, root, expires: session.expires });
          return Response.json({ ...child, depth:child.kind==='token'?await publishedDepth(child.address):null, ticket }, { headers });
        } finally { await store.release(linkLock, owner); }
      }
      if (input.action === 'funding' && !report.funding) {
        report.funding = await traceFunding(report);
        await store.putState('terminal-case:' + session.id, report);
      }
      if (input.action === 'exit-trails') {
        if (report.kind !== 'wallet') throw Error('Open a wallet case to check token exits.');
        const existing = report.exitTrail;
        if (input.routeId != null) {
          const scan = existing ?? {
            at: new Date().toISOString(), from: Math.floor(Date.now() / 1000) - EXIT_LOOKBACK, batch: false,
            manualChecks: 0, routes: exitRoutesFor(report.exitTransfers || []),
            source: { available: true, decoded: 0, capped: false, description: 'Showing transfers already decoded in this wallet case. Check recipients to search for additional sends.' },
          };
          const index = scan.routes.findIndex((row: any) => row.id === input.routeId);
          if (index < 0) throw Object.assign(Error('Select a recipient from this wallet’s exit trails.'), { status: 404 });
          const route = normalizedExitRoute(scan.routes[index]);
          const transfer = input.transferSignature == null ? route.transfers[0] :
            route.transfers.find((row: any) => row.signature === input.transferSignature);
          if (!transfer) throw Object.assign(Error('Select a transfer from this trail.'), { status: 404 });
          const check = route.checks?.[transfer.signature];
          if (!check || ((check.open || check.status === 'unavailable') && Date.now() - (check.at || 0) >= EXIT_CACHE_MS)) {
            const manualChecks = scan.manualChecks || 0;
            if (manualChecks >= EXIT_MANUAL_LIMIT) throw Object.assign(Error('This case has reached its recipient check limit.'), { status: 409 });
            scan.routes[index] = withTransferCheck(route, transfer, await checkExitRoute(transfer));
            scan.manualChecks = manualChecks + 1;
            report.exitTrail = scan;
            await store.putState('terminal-case:' + session.id, report);
          }
        } else if (!existing || existing.batch === false || Date.now() - Date.parse(existing.at) >= EXIT_CACHE_MS) {
          report.exitTrail = await traceExits(report);
          await store.putState('terminal-case:' + session.id, report);
        }
      }
      if (input.action === 'bundle') {
        if (!/^[a-f0-9]{64}$/i.test(input.bundleId)) throw Error('Enter a 64-character hexadecimal Jito bundle ID.');
        const result = await rpcRequest('getBundleStatuses', [[input.bundleId]], 'https://mainnet.block-engine.jito.wtf/api/v1/getBundleStatuses');
        const receipt = assessBundleReceipt(input.bundleId, result?.value?.[0], report.signatures);
        report.receipt = { ...receipt, wallets: receipt.verified ? [...new Set(report.events.filter((event: any) => receipt.matched.includes(event.signature)).map((event: any) => event.wallet))] : [], source: 'Jito Block Engine' };
        await store.append('terminal-bundle-receipt', report.address, report.receipt);
        await store.putState('terminal-case:' + session.id, report);
      }
      return Response.json({ ...report, ticket: input.ticket }, { headers });
    } finally { await store.release(lock, owner); }
  } catch (error: any) {
    const message = publicError(error);
    const hidden = message.startsWith('Saved investigation storage');
    return Response.json({ error: message }, { status: error.status || (hidden ? 503 : 400), headers });
  }
}
