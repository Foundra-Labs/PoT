import { readJsonBody } from '../../../lib/proof/request-security.mjs';
import { walletActor } from '@/lib/proof/accounts';
import { sameOrigin } from '@/lib/proof/access';
import { getStore } from '@/lib/proof/runtime';
import { canReadSupport, supportId, supportText, supportView, SUPPORT_CATEGORIES, SUPPORT_STATUSES } from '@/lib/proof/support-policy.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const fail = (message: string, status: number) => Response.json({ error: message }, { status, headers });
const fields = "json_extract(value_json,'$.id') id, json_extract(value_json,'$.title') title, json_extract(value_json,'$.category') category, json_extract(value_json,'$.status') status, json_extract(value_json,'$.createdAt') createdAt, json_extract(value_json,'$.updatedAt') updatedAt, json_array_length(value_json,'$.messages') messageCount, substr(json_extract(value_json,'$.messages[#-1].body'),1,160) preview";

export async function GET(request: Request) {
  try {
    const actor = await walletActor(request);
    if (!actor) return fail('Sign in with your wallet to send and follow support requests.', 401);
    const query = new URL(request.url).searchParams, store = getStore();
    if (query.has('ticket')) {
      const ticket = await store.getState('support-ticket:' + supportId(query.get('ticket')));
      if (!canReadSupport(ticket, actor)) return fail('Support request not found.', 404);
      return Response.json({ ticket: supportView(ticket), admin: actor.admin }, { headers });
    }
    const inbox = query.get('scope') === 'inbox';
    if (inbox && !actor.admin) return fail('Only the verified dev wallet can open the support inbox.', 403);
    const tickets = await store.all('SELECT ' + fields + " FROM system_state WHERE key >= 'support-ticket:' AND key < 'support-ticket;'" +
      (inbox ? '' : " AND json_extract(value_json,'$.accountId')=?") + ' ORDER BY updated_at DESC LIMIT 60', ...(inbox ? [] : [actor.account.id]));
    return Response.json({ tickets, admin: actor.admin, scope: inbox ? 'inbox' : 'mine' }, { headers });
  } catch { return fail('Support is temporarily unavailable. Try again shortly.', 503); }
}

export async function POST(request: Request) {
  try { sameOrigin(request); } catch { return fail('Request origin does not match this app.', 403); }
  let actor: Awaited<ReturnType<typeof walletActor>>;
  try { actor = await walletActor(request); } catch { return fail('Support is temporarily unavailable. Try again shortly.', 503); }
  if (!actor) return fail('Sign in with your wallet to use support.', 401);
  const store = getStore(), owner = crypto.randomUUID();
  let lock = '';
  try {
    const input = await readJsonBody(request, 10000), at = new Date().toISOString();
    const author = { wallet: actor.address, name: actor.account.displayName || actor.address.slice(0, 6) + '…' + actor.address.slice(-5), role: actor.admin ? 'support' : 'requester' };
    if (input.action === 'create') {
      const title = supportText(input.title, 'Subject', 120), body = supportText(input.body, 'Details', 4000);
      if (!SUPPORT_CATEGORIES.includes(input.category)) return fail('Choose a support category.', 400);
      lock = 'support-create:' + actor.account.id;
      if (!await store.acquire(lock, owner, 30)) { lock = ''; return fail('A support request is being saved. Try again.', 429); }
      const count = await store.first("SELECT COUNT(*) total FROM system_state WHERE key >= 'support-ticket:' AND key < 'support-ticket;' AND json_extract(value_json,'$.accountId')=? AND json_extract(value_json,'$.createdAt')>=?", actor.account.id, new Date(Date.now() - 86400000).toISOString());
      if (Number(count?.total) >= 5) return fail('Five requests have been created today. Reply to an existing thread to continue.', 429);
      const ticket = { id: crypto.randomUUID(), accountId: actor.account.id, title, category: input.category, status: 'open', createdAt: at, updatedAt: at,
        messages: [{ id: crypto.randomUUID(), ...author, body, at }] };
      await store.putState('support-ticket:' + ticket.id, ticket);
      return Response.json({ ticket: supportView(ticket), admin: actor.admin }, { status: 201, headers });
    }
    if (!['reply', 'status'].includes(input.action)) return fail('Unknown support action.', 400);
    const id = supportId(input.id);
    if (input.action === 'status' && !actor.admin) return fail('Only the verified dev wallet can change request status.', 403);
    lock = 'support-update:' + id;
    if (!await store.acquire(lock, owner, 30)) { lock = ''; return fail('This thread is being updated. Try again.', 429); }
    const ticket = await store.getState('support-ticket:' + id);
    if (!canReadSupport(ticket, actor)) return fail('Support request not found.', 404);
    if (input.action === 'reply') {
      if (ticket.messages.length >= 50) return fail('This thread has reached its reply limit. Open a new request.', 409);
      const body = supportText(input.body, 'Reply', 4000);
      ticket.messages.push({ id: crypto.randomUUID(), ...author, body, at });
      if (!actor.admin && ticket.status === 'resolved') ticket.status = 'open';
    } else {
      if (!SUPPORT_STATUSES.includes(input.status)) return fail('Choose a valid request status.', 400);
      ticket.status = input.status;
    }
    ticket.updatedAt = at;
    await store.putState('support-ticket:' + id, ticket);
    return Response.json({ ticket: supportView(ticket), admin: actor.admin }, { headers });
  } catch (error: any) {
    const message = typeof error.message === 'string' && /^(Subject|Details|Reply|Select a valid)/.test(error.message) ? error.message : 'The support update could not be saved. Try again.';
    return fail(message, error.status || 400);
  } finally { if (lock) await store.release(lock, owner); }
}
