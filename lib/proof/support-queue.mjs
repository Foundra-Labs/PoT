import { isMintAddress } from './mint-quick-check.mjs';
import { currentHealthSnapshot } from './health-snapshot.mjs';
import { enforceRequestRate, readJsonBody } from './request-security.mjs';

export const SUPPORT_QUEUE_CATEGORIES = Object.freeze([
  'wrong or confusing verdict',
  'wallet health or revoke',
  'health-check limit or billing',
  'site bug or display',
  'security report',
  'other',
]);

const QUEUE_PREFIX = 'support-queue:';
const BODY_LIMIT = 8_000;
const TOKEN = /^[\x21-\x7e]{16,128}$/;
const REPORT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAJOR_TEXT = /\b(?:drained|stolen|hack|phishing|payment|charge)\b|\brevoke failed\b|\bsite down\b/i;
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

const fail = (message, status) => Response.json({ error: message }, { status, headers: NO_STORE });
const reject = (message) => Object.assign(new Error(message), { status: 400 });

/** Compare every byte. A length mismatch is its own flag, and the loop still walks the longer input. */
export function tokensEqual(left, right) {
  const a = new TextEncoder().encode(String(left ?? ''));
  const b = new TextEncoder().encode(String(right ?? ''));
  const lengthMismatch = a.length !== b.length;
  let diff = 0;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const leftByte = i < a.length ? a[i] : 0;
    const rightByte = i < b.length ? b[i] : 0;
    diff |= leftByte ^ rightByte;
  }
  return diff === 0 && !lengthMismatch;
}

/** 503 when the token is missing or not a real secret. A wrong bearer is 401. */
export function supportReadDecision(request, env) {
  const expected = typeof env?.POT_SUPPORT_READ_TOKEN === 'string' ? env.POT_SUPPORT_READ_TOKEN : '';
  if (!TOKEN.test(expected)) return 503;
  const match = /^Bearer\s+(\S+)$/.exec((request.headers.get('authorization') || '').trim());
  if (!match || !tokensEqual(match[1], expected)) return 401;
  return 0;
}

export function supportMessage(value) {
  if (typeof value !== 'string' || /[<>\u0000]/.test(value) || /[\u0001-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) {
    throw reject('Message must be plain text between 10 and 2000 characters.');
  }
  const text = value.trim();
  if (text.length < 10 || text.length > 2000) throw reject('Message must be plain text between 10 and 2000 characters.');
  return text;
}

export function staffNoteText(value) {
  if (typeof value !== 'string' || /[<>\u0000]/.test(value) || /[\u0001-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) {
    throw reject('Note must be plain text up to 2000 characters.');
  }
  const text = value.trim();
  if (!text || text.length > 2000) throw reject('Note must be plain text up to 2000 characters.');
  return text;
}

export function supportAddress(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !isMintAddress(value.trim())) throw reject('Mint or wallet address must be a Solana address.');
  return value.trim();
}

export function supportPage(value, origin) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw reject('Page path must stay on this site.');
  const text = value.trim();
  if (!text) return null;
  if (text.length > 300 || text.includes('\\') || text.includes('\u0000') || text.startsWith('//')) {
    throw reject('Page path must stay on this site.');
  }
  let url;
  try { url = new URL(text, origin); } catch { throw reject('Page path must stay on this site.'); }
  if (url.origin !== origin || url.username || url.password) throw reject('Page path must stay on this site.');
  return url.pathname + url.search;
}

export function replyContact(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw reject('Reply contact must be an email address or an X handle.');
  const text = value.trim();
  if (!text) return null;
  if (text.length > 254 || /[<>\s]/.test(text)) throw reject('Reply contact must be an email address or an X handle.');
  if (text.includes('@') && !text.startsWith('@')) {
    if (!/^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/.test(text)) {
      throw reject('Reply contact must be an email address or an X handle.');
    }
    return text.toLowerCase();
  }
  const handle = text.startsWith('@') ? text.slice(1) : text;
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw reject('Reply contact must be an email address or an X handle.');
  return '@' + handle;
}

export function honeypotTripped(input) {
  if (!input || typeof input !== 'object') return true;
  if (!Object.hasOwn(input, 'company')) return true;
  return !(typeof input.company === 'string' && input.company.trim() === '');
}

function messageNamesMint(message) {
  return String(message || '').split(/[^1-9A-HJ-NP-Za-km-z]+/).some(word => isMintAddress(word));
}

export function severityHint({ category, message, address }) {
  if (category === 'security report') return 'MAJOR';
  if (MAJOR_TEXT.test(message || '')) return 'MAJOR';
  if (category === 'wrong or confusing verdict' && (address || messageNamesMint(message))) return 'MAJOR';
  return 'MINOR';
}

function storageReady(store) {
  return Boolean(store && typeof store.run === 'function' && typeof store.putState === 'function' && typeof store.getState === 'function');
}

const SUPPORT_RATE_PREFIX = 'auth-rate:v1:support-queue:';
const SUPPORT_RATE_RETENTION_MS = 86_400_000;
const SUPPORT_RATE_BATCH = 32;
const SUPPORT_RATE_BATCHES = 8;

/** Drop support IP-hash rows older than 24 hours, in batches, up to 256 per request. */
async function purgeExpiredSupportRates(store, now) {
  const cutoff = new Date(now - SUPPORT_RATE_RETENTION_MS).toISOString();
  const end = SUPPORT_RATE_PREFIX.slice(0, -1) + ';';
  for (let batch = 0; batch < SUPPORT_RATE_BATCHES; batch += 1) {
    const result = await store.run(`DELETE FROM system_state WHERE key IN (
      SELECT key FROM system_state WHERE key >= ? AND key < ? AND updated_at < ? LIMIT ?
    )`, SUPPORT_RATE_PREFIX, end, cutoff, SUPPORT_RATE_BATCH);
    if ((result?.meta?.changes || 0) < SUPPORT_RATE_BATCH) return;
  }
}

async function limitReports(store, request, env) {
  if (!storageReady(store)) throw Object.assign(new Error('source unavailable'), { status: 503 });
  await enforceRequestRate(store, request, 'support-queue', 8, Date.now(), 3_600_000, env);
}

function publicReport(record) {
  return { id: record.id, createdAt: record.createdAt, status: record.status };
}

/** @param {Request} request @param {{ store?: any, env?: any, health?: () => string }} [deps] */
export async function handleQueuePost(request, { store, env, health = currentHealthSnapshot } = {}) {
  if (storageReady(store)) {
    try { await purgeExpiredSupportRates(store, Date.now()); }
    catch { /* A failed purge does not change the report result. */ }
  }
  let input;
  try { input = await readJsonBody(request, BODY_LIMIT); }
  catch (error) { return fail(error.status === 413 ? 'Request is too large.' : error.status === 415 ? 'Use an application/json request.' : 'A valid JSON object is required.', error.status || 400); }
  try {
    if (honeypotTripped(input)) return fail('The report could not be accepted.', 400);
    if (!SUPPORT_QUEUE_CATEGORIES.includes(input.category)) return fail('Choose a support category.', 400);
    const message = supportMessage(input.message);
    const address = supportAddress(input.address);
    const page = supportPage(input.page, new URL(request.url).origin);
    const contact = replyContact(input.replyContact);
    await limitReports(store, request, env);
    const createdAt = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      createdAt,
      status: 'open',
      category: input.category,
      message,
      address,
      page,
      replyContact: contact,
      severityHint: severityHint({ category: input.category, message, address }),
      health: health() === 'ok' ? 'ok' : 'degraded',
      notes: [],
    };
    await store.putState(QUEUE_PREFIX + record.id, record);
    return Response.json(publicReport(record), { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error.status === 429) return fail('Too many reports. Try again later.', 429);
    if (error.status === 400) return fail(error.message || 'The report could not be accepted.', 400);
    return fail('Support is temporarily unavailable.', 503);
  }
}

/** @param {Request} request @param {{ store?: any, env?: any }} [deps] */
export async function handleQueueGet(request, { store, env } = {}) {
  const denied = supportReadDecision(request, env);
  if (denied) return fail(denied === 503 ? 'Support queue is unavailable.' : 'Unauthorized.', denied);
  if (!storageReady(store) || typeof store.all !== 'function') return fail('Support queue is unavailable.', 503);
  try {
    await store.getState(QUEUE_PREFIX + 'probe');
    const rows = await store.all("SELECT value_json FROM system_state WHERE key >= ? AND key < ? ORDER BY updated_at DESC LIMIT 60", QUEUE_PREFIX, 'support-queue;');
    const reports = rows.map(row => JSON.parse(row.value_json));
    return Response.json({ reports }, { headers: NO_STORE });
  } catch {
    return fail('Support queue is unavailable.', 503);
  }
}

/** @param {Request} request @param {string} id @param {{ store?: any, env?: any }} [deps] */
export async function handleQueueReply(request, id, { store, env } = {}) {
  const denied = supportReadDecision(request, env);
  if (denied) return fail(denied === 503 ? 'Support queue is unavailable.' : 'Unauthorized.', denied);
  if (!REPORT_ID.test(id || '')) return fail('Report not found.', 404);
  if (!storageReady(store)) return fail('Support queue is unavailable.', 503);
  let input;
  try { input = await readJsonBody(request, BODY_LIMIT); }
  catch (error) { return fail(error.status === 413 ? 'Request is too large.' : 'A valid JSON object is required.', error.status || 400); }
  try {
    const note = staffNoteText(input.note);
    if (input.status != null && input.status !== '' && input.status !== 'investigating' && input.status !== 'resolved') {
      return fail('Status must be investigating or resolved.', 400);
    }
    const record = await store.getState(QUEUE_PREFIX + id);
    if (!record || record.id !== id) return fail('Report not found.', 404);
    if (!Array.isArray(record.notes)) record.notes = [];
    if (record.notes.length >= 40) return fail('This report has enough notes.', 409);
    record.notes.push({ id: crypto.randomUUID(), at: new Date().toISOString(), body: note });
    if (input.status === 'investigating' || input.status === 'resolved') record.status = input.status;
    await store.putState(QUEUE_PREFIX + id, record);
    return Response.json({ id: record.id, status: record.status }, { headers: NO_STORE });
  } catch (error) {
    if (error.status === 400) return fail(error.message || 'The note could not be saved.', 400);
    return fail('Support queue is unavailable.', 503);
  }
}
