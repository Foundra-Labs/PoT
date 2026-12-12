import { guestCase, resolveGuestCaseId } from '../../../lib/proof/guest-cases.mjs';
import { caseOrigin, guestHeaders, guestMiss, renderCaseHtml } from '../../../lib/proof/case-page.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const key = resolveGuestCaseId((await context.params).id);
  const model = key ? await guestCase(key) : null;
  if (!model) return guestMiss();
  return new Response(renderCaseHtml(model, caseOrigin(request.url)), { status: 200, headers: guestHeaders('html') });
}
