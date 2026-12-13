import { loadSetupRisk, setupRiskTarget } from '@/lib/proof/setup-risk';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  let target;
  try {
    target = setupRiskTarget(params.get('network'), params.get('mint'), params.get('pool'), params.get('createdAt'));
  } catch {
    return Response.json({ error: 'Choose a supported network and an exact token and pool address.' }, { status: 400, headers });
  }
  try {
    const bond = { mint: target.mint, pool: target.pool, createdAt: target.createdAt };
    return Response.json(await loadSetupRisk(target.network, bond, request.signal), { headers });
  } catch {
    if (request.signal.aborted) return new Response(null, { status: 499, headers });
    return Response.json({ error: 'The risk check is temporarily unavailable. No paid request was made.' }, { status: 503, headers });
  }
}
