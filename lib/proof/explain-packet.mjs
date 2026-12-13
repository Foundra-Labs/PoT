import { sha256 } from './store.mjs';

export const storedFactsKey = mint => 'alpha-mint-facts:v1:' + mint;
export const storedLpKey = mint => 'alpha-mint-lp:v2:' + mint;
export const STORED_MAX_AGE_MS = 15 * 60_000;

const factId = /^[a-z][a-z0-9-]{0,39}$/;

export function freshStored(row, mint, now) {
  const age = now - Date.parse(row?.checkedAt ?? '');
  return row?.mint === mint && Number.isFinite(age) && age >= 0 && age < STORED_MAX_AGE_MS ? row : null;
}

function factRow(fact) {
  if (!fact || typeof fact.id !== 'string' || !factId.test(fact.id)) return null;
  if (typeof fact.title !== 'string' && typeof fact.text !== 'string') return null;
  const text = fact.text || fact.title;
  if (!text || text.length > 240) return null;
  const href = typeof fact.href === 'string' && /^https:\/\/\S+$/.test(fact.href) ? fact.href : null;
  const slot = Number.isSafeInteger(fact.slot) && fact.slot > 0 ? fact.slot : null;
  return { id: fact.id, text, href, slot };
}

/** Deterministic packet. The reading headline is not included, so a model cannot replace it. */
export function buildEvidencePacket({ facts, lp, receipt } = {}) {
  const rows = [];
  for (const fact of Array.isArray(facts) ? facts : []) {
    const row = factRow(fact);
    if (row) rows.push(row);
  }
  if (lp && typeof lp.reason === 'string' && lp.reason && typeof lp.status === 'string') {
    rows.push({
      id: 'lp-read',
      text: lp.reason,
      href: typeof lp.href === 'string' && /^https:\/\/\S+$/.test(lp.href) ? lp.href : null,
      slot: Number.isSafeInteger(lp.slot) && lp.slot > 0 ? lp.slot : null,
    });
  }
  if (receipt?.kind === 'receipt' && Number.isSafeInteger(receipt.count) && receipt.count >= 0) {
    const count = receipt.count;
    const signature = receipt.launch?.signature;
    rows.push({
      id: 'opening-buys',
      text: count === 1
        ? '1 wallet made a verified opening buy in this sample.'
        : count + ' wallets made verified opening buys in this sample.',
      href: typeof signature === 'string' ? 'https://solscan.io/tx/' + signature : null,
      slot: Number.isSafeInteger(receipt.launch?.slot) ? receipt.launch.slot : null,
    });
  }
  const receiptSha = typeof receipt?.id === 'string' && /^[0-9a-f]{64}$/.test(receipt.id) ? receipt.id : null;
  const receiptCount = receipt?.kind === 'receipt' && Number.isSafeInteger(receipt.count) && receipt.count >= 0 ? receipt.count : null;
  return { receiptSha, receiptCount, facts: rows };
}

export const EXPLAIN_LEADS = Object.freeze(['Key finding:', 'Also:', 'Note:']);

/** Schema for one packet. factId can only be an id that is actually in the packet. */
export function explainSchema(factIds) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        minItems: 2,
        maxItems: 3,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['lead', 'factId'],
          properties: {
            lead: { type: 'string', enum: [...EXPLAIN_LEADS] },
            factId: { type: 'string', enum: [...factIds] },
          },
        },
      },
    },
  };
}

/** One sentence per fact, at most three. The template copies fact text; the model never does. */
export function templateExplain(packet) {
  return (packet?.facts || []).slice(0, 3).map(fact => {
    const text = /[.!?]$/.test(fact.text) ? fact.text : fact.text + '.';
    return { text, factIds: [fact.id] };
  });
}

/** Server-side check of the structured choice. The sentence is the lead plus the exact fact text. */
export function acceptExplanation(value, packet) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'shape' };
  if (Object.keys(value).join() !== 'items') return { ok: false, reason: 'shape' };
  const items = value.items;
  if (!Array.isArray(items) || items.length < 2 || items.length > 3) return { ok: false, reason: 'count' };
  const byId = new Map((packet?.facts || []).map(fact => [fact.id, fact.text]));
  const seen = new Set();
  const sentences = [];
  for (const row of items) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return { ok: false, reason: 'shape' };
    if (Object.keys(row).sort().join() !== 'factId,lead') return { ok: false, reason: 'extra' };
    if (!EXPLAIN_LEADS.includes(row.lead)) return { ok: false, reason: 'lead' };
    if (typeof row.factId !== 'string' || !byId.has(row.factId)) return { ok: false, reason: 'fact' };
    if (seen.has(row.factId)) return { ok: false, reason: 'duplicate' };
    seen.add(row.factId);
    const factText = byId.get(row.factId);
    const sentence = /[.!?]$/.test(factText) ? factText : factText + '.';
    sentences.push({ text: row.lead + ' ' + sentence, factIds: [row.factId] });
  }
  return { ok: true, sentences };
}

export function packetDigest(packet) {
  return sha256({
    receiptSha: packet?.receiptSha || null,
    facts: (packet?.facts || []).map(fact => [fact.id, fact.text, fact.href, fact.slot]),
  });
}
