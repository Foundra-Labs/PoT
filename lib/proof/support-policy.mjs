export const SUPPORT_CATEGORIES = ['Bug report', 'Wallet or account', 'Charts or data', 'Premium access', 'Feedback'];
export const SUPPORT_STATUSES = ['open', 'investigating', 'resolved'];
export function supportText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || value.includes('\u0000')) throw new Error(label + ' must be between 1 and ' + max + ' characters.');
  return value.trim();
}
export function supportId(value) {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) throw new Error('Select a valid support request.');
  return value;
}
export function canReadSupport(ticket, actor) { return Boolean(actor && ticket && (actor.admin || ticket.accountId === actor.account.id)); }
export function supportView(ticket) {
  const { accountId, ...visible } = ticket;
  return visible;
}
