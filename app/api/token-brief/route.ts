import { loadTokenBrief, TokenBriefError, tokenBriefTarget } from '@/lib/proof/token-brief';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  try {
    const target = tokenBriefTarget(params.get('network'), params.get('mint'), params.get('pool'));
    return Response.json(await loadTokenBrief(target, request.signal, target.network === 'solana'), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof TokenBriefError) return Response.json({ error: error.message, code: error.code }, {
      status: error.code === 'invalid_target' ? 400 : error.code === 'identity_mismatch' ? 502 : 503,
      headers: { 'Cache-Control': 'private, no-store' },
    });
    return Response.json({ error: 'The token brief is unavailable. No credits were charged.', code: 'unavailable' }, {
      status: 503, headers: { 'Cache-Control': 'private, no-store' },
    });
  }
}
