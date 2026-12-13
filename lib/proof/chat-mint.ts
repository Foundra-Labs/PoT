import abr from './fixtures/abr-buyer-sample.json';
import { readActiveWalletSample } from './active-wallet-feed';
import { chatPair } from './chat-research';
import { mintPattern, mintSampleWithHistory, saveMintReport } from './mint-reports';
import { ensureBuyerCoverage } from './buyer-coverage.mjs';
import { env } from 'cloudflare:workers';
import { enforceRequestRate } from './request-security.mjs';
import { getStore } from './runtime';
import { workspaceEntitlement } from './scanner-entitlements';
import { xSearchConfigured } from './social-live';
import { walletAddress } from './wallet.mjs';

const reportBase = 'https://proofoftouch.com/mint-investigation?report=';

export async function chatMint(request: Request, args: Record<string,unknown> = {}) {
  const {mint,include_ticker} = args;
  if (typeof mint !== 'string' || !mintPattern.test(mint)) throw Error('Provide the full Solana token mint address.');
  walletAddress(mint);
  if (include_ticker !== undefined && typeof include_ticker !== 'boolean') throw Error('include_ticker must be true or false.');
  await enforceRequestRate(getStore(),request,'chat-mint-investigation',8,env);
  const pair = await chatPair(request);
  if (!pair.wallet) return {status:'authorization_required',authorizationUrl:pair.authorizationUrl,expiresAt:pair.expiresAt,
    next:'Open the authorization link yourself, sign in to Proof of Touch, and approve. Then ask for the mint investigation again.'};
  const access = await workspaceEntitlement(request,{address:pair.wallet});
  if (!access.tools) return {status:'pass_required',message:'The linked wallet needs an active Pro pass or dev access.',authorizationUrl:pair.authorizationUrl};
  if (!await xSearchConfigured()) throw Error('Live X research is disconnected.');
  const sample = await readActiveWalletSample({waitForFresh:true}).catch(()=>null);
  const current = sample?.blocks.at(-1);
  const chain = sample && current && Date.now()/1000-current.time<=150 ? await mintSampleWithHistory(mint,sample,false) : null;
  const resolved = chain ?? (mint===abr.mint ? {...abr,name:undefined,buyerCoverage:ensureBuyerCoverage(abr)} : null);
  if (!resolved) throw Error('A current finalized block sample is unavailable. Try again shortly.');
  const target = mint===abr.mint && !resolved.symbol ? {...resolved,symbol:abr.symbol} : resolved;
  const saved = await saveMintReport(target,include_ticker ? 'ticker' : 'investigate');
  return {status:'report_ready', reportUrl:reportBase+saved.id, accessExpiresAt:pair.expiresAt, report:saved.report};
}
