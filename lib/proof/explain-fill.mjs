import { buildEvidencePacket, freshStored, storedFactsKey, storedLpKey } from './explain-packet.mjs';

const MEMORY_MS = 60_000;
const memory = new Map();

function remembered(kind, mint, now) {
  const hit = memory.get(kind + ':' + mint);
  if (!hit) return null;
  if (!Number.isFinite(now - hit.at) || now - hit.at < 0 || now - hit.at >= MEMORY_MS) {
    memory.delete(kind + ':' + mint);
    return null;
  }
  return hit.row;
}

function remember(kind, mint, now, row) {
  if (memory.size > 64) memory.delete(memory.keys().next().value);
  memory.set(kind + ':' + mint, { at: now, row });
}

async function readState(store, key) {
  try { return await store.getState(key); }
  catch { return null; }
}

async function saveState(store, key, value) {
  if (typeof store?.putState !== 'function') return;
  try { await store.putState(key, value); }
  catch { /* The packet still returns. The next read can fill again. */ }
}

/** Use a fresh stored read. When it is missing, compute it once and keep it for the stored window. A 429 still throws. */
export async function fillExplainPacket(store, mint, now, loaders = {}, receipt = null) {
  let factsRow = remembered('facts', mint, now) || freshStored(await readState(store, storedFactsKey(mint)), mint, now);
  let lpRow = remembered('lp', mint, now) || freshStored(await readState(store, storedLpKey(mint)), mint, now);
  if (!Array.isArray(factsRow?.facts) || !factsRow.facts.length) {
    if (typeof loaders.facts === 'function') {
      try {
        const loaded = await loaders.facts();
        if (Array.isArray(loaded) && loaded.length) {
          factsRow = { mint, checkedAt: new Date(now).toISOString(), facts: loaded };
          remember('facts', mint, now, factsRow);
          await saveState(store, storedFactsKey(mint), factsRow);
        }
      } catch (error) {
        if (error?.status === 429) throw error;
      }
    }
  } else remember('facts', mint, now, factsRow);
  if (!lpRow?.lp) {
    if (typeof loaders.lp === 'function') {
      try {
        const loaded = await loaders.lp();
        if (loaded && typeof loaded === 'object') {
          lpRow = { mint, checkedAt: new Date(now).toISOString(), lp: loaded };
          remember('lp', mint, now, lpRow);
          await saveState(store, storedLpKey(mint), lpRow);
        }
      } catch (error) {
        if (error?.status === 429) throw error;
      }
    }
  } else remember('lp', mint, now, lpRow);
  return buildEvidencePacket({ facts: factsRow?.facts, lp: lpRow?.lp, receipt });
}

/** An empty or rate-limited explain stays quiet. It does not invent a source-unavailable card. */
export function quietExplainBody(packet, explained, error) {
  if (error?.status === 429) {
    return { status: 429, body: { kind: 'limited', retryMinutes: error.retryMinutes || 1 } };
  }
  if (!packet?.facts?.length || !explained?.sentences?.length) {
    return { status: 200, body: { source: 'template', sentences: [] } };
  }
  return {
    status: 200,
    body: {
      source: explained.source,
      sentences: explained.sentences,
      receiptSha: explained.receiptSha,
      facts: packet.facts.map(fact => ({ id: fact.id, href: fact.href })),
    },
  };
}
