import { renderCaseCard } from '../../../../lib/proof/case-card.mjs';
import { guestCase, resolveGuestCaseId } from '../../../../lib/proof/guest-cases.mjs';
import { guestHeaders, guestMiss } from '../../../../lib/proof/case-page.mjs';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const key = resolveGuestCaseId((await context.params).id);
  const model = key ? await guestCase(key) : null;
  if (!model) return guestMiss();
  return new Response(renderCaseCard(model.cardLines), { status: 200, headers: guestHeaders('png') });
}
