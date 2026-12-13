export type SupportSummary = { id: string; title: string; category: string; status: string; updatedAt: string; preview: string; messageCount: number };
export type SupportTicket = SupportSummary & { messages: { id: string; body: string; wallet: string; name: string; role: string; at: string }[] };
export type SupportSnapshot = { tickets: SupportSummary[]; admin: boolean; ticket?: SupportTicket };

export class SupportRequestError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

async function read(url: string, signal: AbortSignal, fetcher: typeof fetch) {
  const response = await fetcher(url, { signal, cache: 'no-store', credentials: 'same-origin' });
  const data = await response.json().catch(() => null) as { error?: unknown; tickets?: unknown; ticket?: SupportTicket; admin?: unknown } | null;
  if (!response.ok || !data || typeof data !== 'object') {
    throw new SupportRequestError(typeof data?.error === 'string' ? data.error : 'Support is temporarily unavailable. Refresh to try again.', response.status);
  }
  return data;
}

/** A refresh includes the open thread, so new replies appear without reopening it. */
export async function loadSupportSnapshot(inbox: boolean, ticketId: string | undefined, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<SupportSnapshot> {
  const list = await read('/api/support?scope=' + (inbox ? 'inbox' : 'mine'), signal, fetcher);
  if (!Array.isArray(list.tickets)) throw new SupportRequestError('The support list could not be read. Refresh to try again.', 502);
  const detail = ticketId ? await read('/api/support?ticket=' + encodeURIComponent(ticketId), signal, fetcher) : undefined;
  if (detail && (detail.ticket?.id !== ticketId || !Array.isArray(detail.ticket?.messages))) {
    throw new SupportRequestError('The returned conversation did not match this request. Refresh to try again.', 502);
  }
  return { tickets: list.tickets, admin: Boolean(list.admin), ...(detail ? { ticket: detail.ticket } : {}) };
}
