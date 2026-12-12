import { rankedScanMode } from './ranked-scan.mjs';
import { canonicalJson } from './store.mjs';

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const leaseGate = 'EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())';
const defaultState = { freeUsed: false, day: '', used: 0, spent: 0 };
const prefixFor = account => 'chain-scan-job:' + account + ':';
const endFor = prefix => prefix.slice(0, -1) + ';';
const integer = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const at = () => new Date().toISOString();

export function scanTerms(input, networks = ['solana', 'bsc', 'robinhood']) {
  if (!integer(input.maxCredits)) throw fail('maxCredits must be a nonnegative safe integer.', 400);
  if (typeof input.id !== 'string' || !/^[-0-9a-f]{36}$/.test(input.id)) throw fail('Missing scan identifier.', 400);
  if (!Array.isArray(input.chains) || input.chains.length < 1 || input.chains.length > 3 ||
      new Set(input.chains).size !== input.chains.length || input.chains.some(chain => !networks.includes(chain))) {
    throw fail('Select one to three distinct supported chains.', 400);
  }
  if (input.report !== undefined && input.report !== rankedScanMode) throw fail('Unknown scan report type.', 400);
  return { version: 1, chains: [...input.chains].sort(), maxCredits: input.maxCredits,
    ...(input.report ? {report:input.report} : {}),
    unit: 'successful-chain', creditsPerChain: 1 };
}

/** Legacy counters remain untouched. New debits and usage belong to completed job records only. */
export async function chainBillingState(store, account, day) {
  const key = 'chain-scan:' + account, prefix = prefixFor(account);
  const row = await store.first('SELECT value_json FROM system_state WHERE key=?', key);
  const raw = row?.value_json ?? null, legacy = { ...defaultState, ...(raw === null ? {} : JSON.parse(raw)) };
  if (![legacy.used, legacy.spent].every(integer)) throw fail('Credit accounting is unavailable.', 503);
  const totals = await store.first(`SELECT COUNT(*) jobs,
    COALESCE(SUM(COALESCE(json_extract(value_json,'$.debit'),0)),0) debit,
    COALESCE(SUM(COALESCE(json_extract(value_json,'$.free'),0)),0) free,
    COALESCE(SUM(CASE WHEN json_extract(value_json,'$.day')=? THEN COALESCE(json_extract(value_json,'$.included'),0) ELSE 0 END),0) included
    FROM system_state WHERE key>=? AND key<? AND json_extract(value_json,'$.status')='completed'`, day, prefix, endFor(prefix));
  const jobs = Number(totals?.jobs || 0), debit = Number(totals?.debit || 0);
  const used = (legacy.day === day ? legacy.used : 0) + Number(totals?.included || 0), spent = legacy.spent + debit;
  if (![jobs, debit, used, spent].every(integer)) throw fail('Credit accounting is unavailable.', 503);
  return { account, key, raw, legacy, jobs, day,
    state: { ...legacy, day, used, spent, freeUsed: Boolean(legacy.freeUsed || Number(totals?.free || 0)) } };
}

/** Paid balance is receipts minus durable debits, not the free allowance or pass. */
export async function paidScanCredits(store, account, spent) {
  const prefix = 'scan-credit:' + account + ':';
  const row = await store.first('SELECT SUM(CAST(value_json AS INTEGER)) total FROM system_state WHERE key>=? AND key<?', prefix, endFor(prefix));
  const received = Number(row?.total ?? 0);
  if (!integer(received) || !integer(spent) || spent > received) throw fail('Credit accounting is unavailable.', 503);
  return received - spent;
}

function snapshotGate(snapshot) {
  const prefix = prefixFor(snapshot.account);
  return {
    sql: `(SELECT value_json FROM system_state WHERE key=?) IS ?
      AND (SELECT COUNT(*) FROM system_state WHERE key>=? AND key<? AND json_extract(value_json,'$.status')='completed')=?`,
    args: [snapshot.key, snapshot.raw, prefix, endFor(prefix), snapshot.jobs],
  };
}

function assertTerms(job, terms) {
  if (canonicalJson(job.terms.chains) !== canonicalJson(terms.chains) ||
      ((!job.legacy || job.replayTerms) && canonicalJson(job.replayTerms ?? job.terms) !== canonicalJson(terms))) {
    throw fail('This scan identifier already belongs to different chains or spending terms. Start a new scan.');
  }
}

/** Archive the one historical result without adding its already-accounted debit or allowance again. */
export async function migrateLastChainJob(store, snapshot, owner) {
  const last = snapshot.legacy.last;
  if (!last || typeof last.id !== 'string' || !/^[-0-9a-f]{36}$/.test(last.id) || !Array.isArray(last.results) || !integer(last.cost)) return false;
  const chains = last.results.map(result => result.chain).sort();
  if (!chains.length || new Set(chains).size !== chains.length || chains.some(chain => !['solana', 'bsc', 'robinhood'].includes(chain))) return false;
  const job = { version: 1, id: last.id, legacy: true, status: 'completed',
    terms: { chains, maxCredits: null, authorization: 'not-recorded-by-legacy-version' },
    results: last.results, cost: last.cost, debit: 0, included: 0, free: 0, day: snapshot.legacy.day,
    migratedAt: at() };
  const gate = snapshotGate(snapshot);
  const result = await store.run(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
    SELECT ?,?,? WHERE ${leaseGate} AND ${gate.sql}`,
    prefixFor(snapshot.account) + last.id, canonicalJson(job), at(), snapshot.key, owner, ...gate.args);
  return result.meta.changes === 1;
}

export async function recentRankedSnapshots(store, account, seconds) {
  const prefix=prefixFor(account);
  const rows=await store.all(`SELECT value_json FROM system_state WHERE key>=? AND key<?
    AND json_extract(value_json,'$.status')='completed' AND json_extract(value_json,'$.terms.report')=? AND updated_at>=?
    ORDER BY updated_at DESC LIMIT 30`,prefix,endFor(prefix),rankedScanMode,new Date(Date.now()-seconds*1000).toISOString());
  return new Set(rows.flatMap(row=>(JSON.parse(row.value_json).results??[]).flatMap(result=>
    result.windows&&!result.error&&Number.isFinite(result.checkedAt)?[result.chain+':'+result.checkedAt]:[])));
}

export async function recentScanHistory(store, account, limit = 20) {
  const prefix=prefixFor(account);
  const rows=await store.all(`SELECT json_extract(value_json,'$.id') id, json_extract(value_json,'$.cost') cost,
    json_extract(value_json,'$.terms.chains') chains, updated_at completedAt,
    json_extract(value_json,'$.terms.report') report FROM system_state
    WHERE key>=? AND key<? AND json_extract(value_json,'$.status')='completed'
    ORDER BY updated_at DESC LIMIT ?`,prefix,endFor(prefix),limit);
  return rows.map(row=>({...row,chains:JSON.parse(row.chains??'[]')}));
}

export async function recentPoolReport(store,account,{network,mint,pool}){
  const prefix=prefixFor(account);
  const normalize=network==='solana'?'':'lower';
  const compare=path=>normalize?`lower(json_extract(item.value,'$.${path}'))`:`json_extract(item.value,'$.${path}')`;
  const row=await store.first(`SELECT json_extract(report.value_json,'$.id') id FROM
    (SELECT value_json,updated_at FROM system_state WHERE key>=? AND key<?
      AND json_extract(value_json,'$.status')='completed' ORDER BY updated_at DESC LIMIT 20) report
    WHERE EXISTS(SELECT 1 FROM json_each(report.value_json,'$.results') chain
      WHERE json_extract(chain.value,'$.chain')=? AND (
        EXISTS(SELECT 1 FROM json_each(chain.value,'$.tokens') item WHERE ${compare('mint')}=? AND ${compare('pool')}=?) OR
        EXISTS(SELECT 1 FROM json_each(chain.value,'$.windows') window
          JOIN json_each(window.value,'$.rows') item WHERE ${compare('mint')}=? AND ${compare('pool')}=?)
      )) ORDER BY report.updated_at DESC LIMIT 1`,prefix,endFor(prefix),network,mint,pool,mint,pool);
  return typeof row?.id==='string'?row.id:null;
}

export async function reopenChainJob(store, account, id) {
  const job=await store.getState(prefixFor(account)+id);
  return job?.status==='completed'&&Array.isArray(job.results)?job:null;
}

export async function completedChainJob(store, account, id, terms, owner) {
  const key = prefixFor(account) + id;
  const row = await store.first('SELECT value_json FROM system_state WHERE key=?', key);
  if (!row) return null;
  const job = JSON.parse(row.value_json);
  assertTerms(job, terms);
  if (job.legacy && !job.replayTerms) {
    // Original maxCredits did not exist in historical state.last. Bind the first no-charge replay separately.
    const bound = { ...job, replayTerms: terms, replayTermsBoundAt: at() };
    const result = await store.run(`UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND value_json=? AND ${leaseGate}`,
      canonicalJson(bound), at(), key, row.value_json, 'chain-scan:' + account, owner);
    if (result.meta.changes === 1) return bound;
    const saved = await store.getState(key);
    if (saved?.replayTerms) { assertTerms(saved, terms); return saved; }
    throw fail('The scan lease expired. Retry this saved scan.');
  }
  return job.status === 'completed' ? job : null;
}

/** A pending job freezes the request and first accepted ceiling; retries may never raise that ceiling. */
export async function beginChainJob(store, snapshot, owner, id, terms, quote) {
  const key = prefixFor(snapshot.account) + id;
  const existing = await store.first('SELECT value_json FROM system_state WHERE key=?', key);
  const previous = existing ? JSON.parse(existing.value_json) : null;
  if (previous) {
    assertTerms(previous, terms);
    if (previous.status === 'completed') return { job: await completedChainJob(store, snapshot.account, id, terms, owner), completed: true };
  }
  const admin = quote.admin ?? 0;
  if (![quote.cost, quote.included, quote.free, admin].every(integer) || quote.cost + quote.included + quote.free + admin !== terms.chains.length) {
    throw fail('Scan quote is unavailable.', 503);
  }
  if (!quote.allowed || quote.cost > terms.maxCredits) throw fail('This selection needs ' + quote.cost + ' paid chain credits. Choose fewer chains or add credits.', 402);
  if (previous && quote.cost > previous.quotedCeiling) throw fail('Available allowances changed. Start a new scan to accept its updated quote.');
  const job = { version: 1, id, terms, quotedCeiling: previous?.quotedCeiling ?? quote.cost,
    createdAt: previous?.createdAt ?? at(), status: 'pending', owner, attemptAt: at(),
    quote: { cost: quote.cost, included: quote.included, free: quote.free, ...(admin?{admin}:{}), day: snapshot.day } };
  const raw = canonicalJson(job), gate = snapshotGate(snapshot);
  const result = existing
    ? await store.run(`UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND value_json=? AND ${leaseGate} AND ${gate.sql}`,
      raw, at(), key, existing.value_json, snapshot.key, owner, ...gate.args)
    : await store.run(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at) SELECT ?,?,? WHERE ${leaseGate} AND ${gate.sql}`,
      key, raw, at(), snapshot.key, owner, ...gate.args);
  if (result.meta.changes !== 1) throw fail('The scan lease or balance changed. Retry this scan without changing its identifier.');
  return { key, job, raw, completed: false };
}

export function chargeChainResults(job, results) {
  if (!Array.isArray(results) || canonicalJson(results.map(result => result.chain).sort()) !== canonicalJson(job.terms.chains)) {
    throw fail('Scan results did not match the requested chains.', 503);
  }
  const normalized = results.map(result => !result.error && (!Array.isArray(result.tokens) || result.tokens.length === 0)
    ? { ...result, tokens: [], error: 'No usable token results. No credit charged for this chain.' } : result);
  const successful = normalized.filter(result => !result.error && !result.reused && Array.isArray(result.tokens) && result.tokens.length > 0).length;
  const admin = Math.min(successful, job.quote.admin ?? 0);
  const included = Math.min(successful - admin, job.quote.included), free = Math.min(successful - admin - included, job.quote.free);
  const cost = successful - admin - included - free;
  if (!integer(cost) || cost > job.quotedCeiling || cost > job.terms.maxCredits) throw fail('The result exceeded its authorized credit quote.', 503);
  return { results: normalized, included, free, ...(admin?{admin}:{}), cost, debit: cost, day: job.quote.day };
}

/** The report and debit are one row/one SQL write. No second update to legacy state.spent is performed. */
export async function completeChainJob(store, snapshot, owner, pending, results) {
  const charges = chargeChainResults(pending.job, results);
  const job = { ...pending.job, ...charges, status: 'completed', completedAt: at() };
  delete job.owner;
  const gate = snapshotGate(snapshot);
  const result = await store.run(`UPDATE system_state SET value_json=?,updated_at=?
    WHERE key=? AND value_json=? AND ${leaseGate} AND ${gate.sql}`,
    canonicalJson(job), at(), pending.key, pending.raw, snapshot.key, owner, ...gate.args);
  if (result.meta.changes !== 1) {
    const saved = await completedChainJob(store, snapshot.account, pending.job.id, pending.job.terms, owner);
    if (saved) return { ...saved, replayed: true };
    throw fail('The scan lease or balance changed before completion. No credit was charged by this attempt; retry the same scan.');
  }
  return job;
}

/** Fence manual receipt inserts as well as scan debits against expired/replaced account leases. */
export async function insertLeasedCreditReceipt(store, leaseName, owner, key, value) {
  const result = await store.run(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
    SELECT ?,?,? WHERE ${leaseGate}`, key, String(value), at(), leaseName, owner);
  if (result.meta.changes !== 1 && !(await store.first('SELECT key FROM system_state WHERE key=?', key))) {
    throw fail('The payment lease expired. Retry verification; your transfer will not be charged again.');
  }
  return result.meta.changes === 1;
}

/** Used only after immutable invoice verification. The receipt and invoice removal share a D1 batch. */
export async function settleLeasedInvoice(store, { leaseName, owner, invoiceKey, reference, receiptKey, value }) {
  const invoiceGate = `EXISTS (SELECT 1 FROM system_state WHERE key=? AND json_extract(value_json,'$.reference')=?)`;
  await store.db.batch([
    store.db.prepare(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE ${leaseGate} AND ${invoiceGate}`)
      .bind(receiptKey, String(value), at(), leaseName, owner, invoiceKey, reference),
    store.db.prepare(`DELETE FROM system_state WHERE key=? AND json_extract(value_json,'$.reference')=?
      AND ${leaseGate} AND EXISTS (SELECT 1 FROM system_state WHERE key=?)`)
      .bind(invoiceKey, reference, leaseName, owner, receiptKey),
  ]);
  if (!(await store.first('SELECT key FROM system_state WHERE key=?', receiptKey))) {
    throw fail('The payment lease or invoice changed. Retry verification; your transfer will not be charged again.');
  }
  return true;
}
