import abr from '@/lib/proof/fixtures/abr-buyer-sample.json';
import { sameOrigin } from '@/lib/proof/access';
import { savedBuyerSample } from '@/lib/proof/active-wallet-feed';
import { grokConfigured } from '@/lib/proof/mint-investigation';
import { env } from 'cloudflare:workers';
import { enforceRequestRate, readJsonBody } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { xSearchConfigured } from '@/lib/proof/social-live';
import { mintPattern, mintSampleWithHistory, saveMintReport } from '@/lib/proof/mint-reports';

export const dynamic = 'force-dynamic';
const hashPattern = /^[a-f0-9]{64}$/;
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers:{'Cache-Control':'private, no-store'} });


export async function GET(request: Request) {
  const params = new URL(request.url).searchParams, id = params.get('report'), mint = params.get('mint') ?? '';
  try {
    if (id === 'abr') return reply({report:{chain:abr},id});
    if (id !== null) {
      if (!hashPattern.test(id)) return reply({error:'Invalid report link.'}, 400);
      const report = await getStore().getState('mint-investigation:' + id);
      return report ? reply({ report, id }) : reply({error:'Report could not be found.'}, 404);
    }
    if (!mintPattern.test(mint)) return reply({error:'Choose a mint from the buyer leaderboard.'}, 400);
    const chain = await mintSampleWithHistory(mint, await savedBuyerSample(Number(params.get('sample'))));
    if (!chain) return reply({ error:'This buyer sample has expired. Open an updated row from the leaderboard.' }, 404);
    return reply({report: {chain}, services:{x:await xSearchConfigured(), grok:await grokConfigured()}});
  } catch { return reply({error:'Buyer evidence is temporarily unavailable.'}, 503); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const body = await readJsonBody(request);
    if (typeof body.mint !== 'string' || !mintPattern.test(body.mint) || !Number.isSafeInteger(body.sample) ||
        !['save','investigate','ticker'].includes(body.action)) return reply({error:'Choose a buyer sample and mint.'}, 400);
    const store = getStore();
    await enforceRequestRate(store, request, 'mint-investigation', 8, env);
    if (body.action !== 'save') {
      if (!await xSearchConfigured()) return reply({error:'Live X research is disconnected.'}, 503);
      const access = await workspaceEntitlement(request);
      if (!access.tools) return reply({error:'Investigations require a signed-in wallet with an active Pro pass or admin access.'}, access.signedIn ? 402 : 401);
    }
    const chain = await mintSampleWithHistory(body.mint, await savedBuyerSample(body.sample));
    if (!chain) return reply({error:'This buyer sample has expired. Open an updated row from the leaderboard.'}, 409);
    return reply(await saveMintReport(chain, body.action));
  } catch (error) {
    const status = (error as {status?:number})?.status ?? 503;
    return reply({error: status === 429 ? 'Too many requests or a check is already running. Try again shortly.' :
      status === 403 ? 'Open the investigation from this site.' : 'The report could not be prepared.'}, status);
  }
}
