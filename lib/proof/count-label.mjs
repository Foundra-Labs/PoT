/** A count and its word. One uses the singular; every other count uses the plural. */
export function countLabel(count, singular, plural = singular + 's') {
  const n = Number(count);
  return n + ' ' + (n === 1 ? singular : plural);
}

/** The word alone, for a figure that already shows the number. */
export function countWord(count, singular, plural = singular + 's') {
  return Number(count) === 1 ? singular : plural;
}

/** "One approval" or "2 approvals". Zero is empty so an unread or empty count is omitted. */
export function countPhrase(count, singular, plural = singular + 's', cap = true) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return '';
  const one = cap ? 'One' : 'one';
  return (n === 1 ? one : String(n)) + ' ' + (n === 1 ? singular : plural);
}

/** "one approval, one fake token and one risky token" */
export function joinClauses(parts) {
  const items = (Array.isArray(parts) ? parts : []).filter(Boolean);
  if (items.length <= 1) return items[0] || '';
  if (items.length === 2) return items[0] + ' and ' + items[1];
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}
