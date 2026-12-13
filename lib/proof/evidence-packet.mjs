import { decode58 } from './core.mjs';
import { sha256 } from './store.mjs';

export const PACKET_FORMAT = 'proof-of-touch-evidence-packet/1';
export const PACKET_FORMAT_V2 = 'proof-of-touch-evidence-packet/2';
export const PACKET_FORMAT_V3 = 'proof-of-touch-evidence-packet/3';
export const SUPPLY_WINDOW_IDS = Object.freeze(['creation-slot', 'opening-window', 'later-accumulation', 'current-holdings']);
export const SUPPLY_DENOMINATORS = Object.freeze([
  { id: 'mint-supply', label: 'On-chain mint supply' },
  { id: 'circulating', label: 'Circulating supply' },
  { id: 'observed-holder-supply', label: 'Top 10 resolved owners in this sample / observed holder supply' },
]);
export const SUPPLY_DENOMINATORS_V3 = Object.freeze([
  { id: 'mint-supply', label: 'On-chain mint supply' },
  { id: 'circulating', label: 'Circulating supply' },
  { id: 'observed-holder-supply', label: 'All resolved owners in this sample / observed holder supply' },
  { id: 'excluding-program-owned', label: 'Resolved owners excluding labeled program-owned accounts / observed holder supply after exclusions' },
]);
const SUPPLY_WINDOW_LABELS = Object.freeze({
  'creation-slot': 'Creation slot',
  'opening-window': 'Opening window',
  'later-accumulation': 'Later accumulation',
  'current-holdings': 'Current holdings',
});

const noDigits = value => typeof value === 'string' && value.length > 0 && value.length <= 240 && !/[0-9]/.test(value);

export async function sha256Bytes(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes));
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function solanaBytes(value, size) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 88) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  try { return decode58(value).length === size; }
  catch { return false; }
}

function citation(value) {
  if (!value || typeof value !== 'object' || !solanaBytes(value.signature, 64)) throw new Error('A cited figure needs a transaction signature.');
  if (!Number.isSafeInteger(value.slot) || value.slot < 0) throw new Error('A cited figure needs a slot.');
  return { signature: value.signature, slot: value.slot };
}

function figure(value) {
  if (!value || typeof value !== 'object' || !/^[a-z0-9:-]{1,120}$/.test(value.id || '')) throw new Error('Figure id is invalid.');
  if (!noDigits(value.label)) throw new Error('Figure label cannot carry a number.');
  const reason = value.reason ?? '';
  if (reason !== '' && !noDigits(reason)) throw new Error('Figure reason cannot carry a number.');
  if (value.status === 'unknown') {
    if (value.value !== null || value.unit !== null) throw new Error('An unknown figure has no value.');
    if (Array.isArray(value.citations) && value.citations.length) throw new Error('An unknown figure has no citation.');
    return { id: value.id, label: value.label, status: 'unknown', value: null, unit: null, citations: [], reason };
  }
  if (value.status !== 'cited' && value.status !== 'derived') throw new Error('Figure status is invalid.');
  if (typeof value.value !== 'string' || !value.value || value.value.length > 120) throw new Error('A cited figure needs a string value.');
  if (typeof value.unit !== 'string' || !/^[a-z-]{1,24}$/.test(value.unit)) throw new Error('Figure unit is invalid.');
  if (!Array.isArray(value.citations) || !value.citations.length) throw new Error('A cited figure needs a receipt.');
  return {
    id: value.id, label: value.label, status: value.status, value: value.value, unit: value.unit,
    citations: value.citations.map(citation), reason,
  };
}

function supplyCoverage() {
  return {
    slot: null, slotStart: null, slotEnd: null, accountsExamined: null, resolvedOwners: null,
    observedHolderSupply: null, excludedUnits: null, unresolvedUnits: null,
  };
}

/** Four supply windows. Version 2 records denominators and leaves uncited quantities unknown. */
export function unknownSupply(notes) {
  const byId = new Map((Array.isArray(notes) ? notes : []).map(row => [row?.id, row?.note]));
  if (byId.size !== SUPPLY_WINDOW_IDS.length) throw new Error('Supply notes must cover the four windows.');
  return {
    windows: SUPPLY_WINDOW_IDS.map(id => {
      const note = byId.get(id);
      if (!noDigits(note)) throw new Error('Supply note cannot carry a number.');
      return { id, note };
    }),
  };
}

function supplyWindows(input, mint) {
  const windows = input?.windows;
  if (!Array.isArray(windows) || windows.map(row => row?.id).join() !== SUPPLY_WINDOW_IDS.join()) {
    throw new Error('Supply windows must be creation slot, opening window, later accumulation, and current holdings.');
  }
  return windows.map(row => {
    if (row.value != null || row.amount != null || (Array.isArray(row.denominators) && row.denominators.some(item => item?.value != null))) {
      throw new Error('A supply quantity needs a signature and a slot.');
    }
    if (!noDigits(row.note)) throw new Error('Supply note cannot carry a number.');
    return {
      id: row.id,
      label: SUPPLY_WINDOW_LABELS[row.id],
      mint,
      grouping: 'token-account-owner',
      note: row.note,
      denominators: SUPPLY_DENOMINATORS.map(item => ({
        id: item.id, label: item.label, status: 'unknown', value: null, unit: null, citations: [],
        reason: 'This fixture does not record that quantity for this window.',
      })),
      coverage: supplyCoverage(),
    };
  });
}

const NON_PROGRAM_LABELS = new Set(['system-account', 'unlabeled']);

function supplyText(value, label) {
  if (typeof value !== 'string' || !noDigits(value)) throw new Error(`${label} cannot carry a number.`);
  if (value.toLowerCase().includes(['api', 'key'].join('-')) || /https?:\/\//i.test(value)) throw new Error(`${label} cannot carry an endpoint.`);
  return value;
}

function wholeSlot(value, label) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} is invalid.`);
  return value;
}

function signatureOrNull(value) {
  if (value == null) return null;
  if (!solanaBytes(value, 64)) throw new Error('Supply signature is invalid.');
  return value;
}

function rawUnits(value) {
  if (typeof value !== 'string' || !/^\d{1,30}$/.test(value)) throw new Error('Supply quantity is invalid.');
  return value;
}

function sumRaw(rows) {
  return rows.reduce((sum, row) => (BigInt(sum) + BigInt(row.amount)).toString(), '0');
}

function blankWindowCoverage() {
  return {
    slot: null, slotStart: null, slotEnd: null, accountsExamined: null, resolvedOwners: null,
    observedHolderSupply: null, programOwnedUnits: null, excludedUnits: null, unresolvedUnits: null,
  };
}

function unknownDenominator(spec, reason) {
  return {
    id: spec.id, label: spec.label, status: 'unknown', value: null, unit: null,
    method: null, contextSlot: null, confirmingMethod: null, confirmingContextSlot: null,
    ownerMethod: null, ownerContextSlot: null, signature: null, slot: null, decimals: null,
    owners: [], reason,
  };
}

function sealDormant(row, spec, rejectValue) {
  if (!row || row.id !== spec.id || row.label !== spec.label) throw new Error('Supply denominator is missing.');
  const reason = supplyText(row.reason, 'Supply reason');
  if (row.value != null || row.amount != null || row.status === 'cited' || row.status === 'derived') throw new Error(rejectValue);
  if (row.status != null && row.status !== 'unknown') throw new Error('Supply denominator status is invalid.');
  for (const key of ['method', 'contextSlot', 'signature', 'slot', 'confirmingMethod', 'confirmingContextSlot', 'ownerMethod', 'ownerContextSlot', 'decimals']) {
    if (row[key] != null) throw new Error('An unknown supply quantity has no evidence.');
  }
  if (Array.isArray(row.owners) && row.owners.length) throw new Error('An unknown supply quantity has no owners.');
  return unknownDenominator(spec, reason);
}

function sealOwner(row) {
  if (!row || typeof row !== 'object') throw new Error('Holder row is invalid.');
  if (!solanaBytes(row.owner, 32)) throw new Error('Holder owner is invalid.');
  const amount = rawUnits(row.amount);
  if (typeof row.label !== 'string' || !/^[a-z0-9.-]{1,48}$/.test(row.label)) throw new Error('Holder label is invalid.');
  if (typeof row.programOwned !== 'boolean' || NON_PROGRAM_LABELS.has(row.label) === row.programOwned) throw new Error('Holder label does not match the program flag.');
  if (!Array.isArray(row.accounts) || !row.accounts.length || !row.accounts.every(account => solanaBytes(account, 32))) throw new Error('Holder accounts are invalid.');
  const programId = row.programId == null ? null : solanaBytes(row.programId, 32) ? row.programId : undefined;
  if (programId === undefined) throw new Error('Holder program id is invalid.');
  return { owner: row.owner, amount, accounts: [...row.accounts], label: row.label, programOwned: row.programOwned, programId };
}

function sameOwners(left, right) {
  const key = row => [row.owner, row.amount, row.label, row.programOwned, row.programId, row.accounts.join(',')].join('|');
  return left.length === right.length && left.every((row, index) => key(row) === key(right[index]));
}

function sealMint(row) {
  const spec = SUPPLY_DENOMINATORS_V3[0];
  if (!row || row.id !== spec.id || row.label !== spec.label) throw new Error('Supply denominator is missing.');
  const reason = supplyText(row.reason, 'Supply reason');
  if (row.status === 'unknown' || (row.value == null && row.status !== 'cited')) return sealDormant(row, spec, 'A supply quantity needs a signature and a slot.');
  if (row.status !== 'cited' || row.unit !== 'raw-units') throw new Error('Mint supply status is invalid.');
  if (row.method !== 'getAccountInfo' && row.method !== 'getTokenSupply') {
    throw new Error(row.method == null ? 'A supply quantity needs a signature and a slot.' : 'Supply method is invalid.');
  }
  const contextSlot = wholeSlot(row.contextSlot, 'Context slot');
  if (contextSlot == null) throw new Error('A supply quantity needs a signature and a slot.');
  if (signatureOrNull(row.signature) != null || wholeSlot(row.slot, 'Slot') != null) throw new Error('Mint supply has no transaction signature.');
  if (!Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 18) throw new Error('Mint decimals are invalid.');
  let confirmingMethod = null;
  let confirmingContextSlot = null;
  if (row.method === 'getAccountInfo' && (row.confirmingMethod != null || row.confirmingContextSlot != null)) {
    if (row.confirmingMethod !== 'getTokenSupply') throw new Error('Confirming mint supply read is invalid.');
    confirmingContextSlot = wholeSlot(row.confirmingContextSlot, 'Confirming context slot');
    if (confirmingContextSlot == null) throw new Error('Confirming mint supply read is invalid.');
    confirmingMethod = 'getTokenSupply';
  } else if (row.confirmingMethod != null || row.confirmingContextSlot != null) throw new Error('Confirming mint supply read is invalid.');
  return {
    id: spec.id, label: spec.label, status: 'cited', value: rawUnits(row.value), unit: 'raw-units',
    method: row.method, contextSlot, confirmingMethod, confirmingContextSlot,
    ownerMethod: null, ownerContextSlot: null, signature: null, slot: null, decimals: row.decimals,
    owners: [], reason,
  };
}

function sealHolders(observedRow, excludingRow) {
  const observedSpec = SUPPLY_DENOMINATORS_V3[2];
  const excludingSpec = SUPPLY_DENOMINATORS_V3[3];
  const observedReason = supplyText(observedRow?.reason, 'Supply reason');
  const excludingReason = supplyText(excludingRow?.reason, 'Supply reason');
  if (observedRow?.id !== observedSpec.id || observedRow.label !== observedSpec.label || excludingRow?.id !== excludingSpec.id || excludingRow.label !== excludingSpec.label) {
    throw new Error('Supply denominator is missing.');
  }
  const observedKnown = observedRow.value != null || observedRow.status === 'derived' || observedRow.status === 'cited';
  const excludingKnown = excludingRow.value != null || excludingRow.status === 'derived' || excludingRow.status === 'cited';
  if (observedKnown !== excludingKnown) throw new Error('Holder concentration must include and exclude program-owned accounts together.');
  if (!observedKnown) return [sealDormant(observedRow, observedSpec, 'A supply quantity needs a signature and a slot.'), sealDormant(excludingRow, excludingSpec, 'A supply quantity needs a signature and a slot.')];
  if (observedRow.status !== 'derived' || excludingRow.status !== 'derived' || observedRow.unit !== 'raw-units' || excludingRow.unit !== 'raw-units') throw new Error('Holder concentration status is invalid.');
  if (observedRow.method !== 'getTokenLargestAccounts' || excludingRow.method !== 'getTokenLargestAccounts' || observedRow.ownerMethod !== 'getMultipleAccounts' || excludingRow.ownerMethod !== 'getMultipleAccounts') {
    throw new Error('Supply method is invalid.');
  }
  const contextSlot = wholeSlot(observedRow.contextSlot, 'Context slot');
  const ownerContextSlot = wholeSlot(observedRow.ownerContextSlot, 'Owner context slot');
  if (contextSlot == null || ownerContextSlot == null || excludingRow.contextSlot !== contextSlot || excludingRow.ownerContextSlot !== ownerContextSlot) throw new Error('A supply quantity needs a signature and a slot.');
  if (signatureOrNull(observedRow.signature) != null || signatureOrNull(excludingRow.signature) != null || wholeSlot(observedRow.slot, 'Slot') != null || wholeSlot(excludingRow.slot, 'Slot') != null) {
    throw new Error('Holder concentration has no transaction signature.');
  }
  if (observedRow.decimals != null || excludingRow.decimals != null || observedRow.confirmingMethod != null || excludingRow.confirmingMethod != null) throw new Error('Holder concentration evidence is invalid.');
  if (!Array.isArray(observedRow.owners) || !Array.isArray(excludingRow.owners)) throw new Error('Holder concentration needs resolved owners.');
  const owners = observedRow.owners.map(sealOwner);
  const excludingOwners = excludingRow.owners.map(sealOwner);
  if (!owners.length || new Set(owners.map(row => row.owner)).size !== owners.length) throw new Error('Holder owners must be unique.');
  const accounts = owners.flatMap(row => row.accounts);
  if (new Set(accounts).size !== accounts.length) throw new Error('Holder accounts must be unique.');
  const filtered = owners.filter(row => !row.programOwned);
  if (!sameOwners(excludingOwners, filtered) && !sameOwners(excludingOwners, owners)) throw new Error('Excluding owners do not match the sample.');
  const observedValue = rawUnits(observedRow.value);
  const excludingValue = rawUnits(excludingRow.value);
  if (observedValue !== sumRaw(owners) || excludingValue !== sumRaw(filtered)) throw new Error('Holder supply does not match the owners.');
  if (observedRow.topSampleRaw != null && rawUnits(observedRow.topSampleRaw) !== sumRaw(owners.slice(0, 10))) throw new Error('Top sample does not match the owners.');
  const shared = {
    unit: 'raw-units', method: 'getTokenLargestAccounts', contextSlot, confirmingMethod: null, confirmingContextSlot: null,
    ownerMethod: 'getMultipleAccounts', ownerContextSlot, signature: null, slot: null, decimals: null,
  };
  return [
    { ...shared, id: observedSpec.id, label: observedSpec.label, status: 'derived', value: observedValue, owners, reason: observedReason },
    { ...shared, id: excludingSpec.id, label: excludingSpec.label, status: 'derived', value: excludingValue, owners: filtered, reason: excludingReason },
  ];
}

function sealCreationAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') throw new Error('Creation slot needs an anchor.');
  const reason = supplyText(anchor.reason, 'Supply anchor reason');
  if (anchor.status === 'unknown') {
    for (const key of ['value', 'unit', 'method', 'contextSlot', 'signature', 'slot']) {
      if (anchor[key] != null) throw new Error('An unknown creation slot has no evidence.');
    }
    return { status: 'unknown', value: null, unit: null, method: null, contextSlot: null, signature: null, slot: null, reason };
  }
  if (anchor.status !== 'cited') throw new Error('Creation slot status is invalid.');
  if (anchor.method !== 'getTransactionsForAddress' && anchor.method !== 'getSignaturesForAddress') throw new Error('Supply method is invalid.');
  const signature = signatureOrNull(anchor.signature);
  const slot = wholeSlot(anchor.slot, 'Creation slot');
  const contextSlot = wholeSlot(anchor.contextSlot, 'Creation context slot');
  if (!signature || slot == null || anchor.unit !== 'slot' || anchor.value !== String(slot)) throw new Error('A supply quantity needs a signature and a slot.');
  return { status: 'cited', method: anchor.method, value: String(slot), unit: 'slot', contextSlot, signature, slot, reason };
}

function sealCreationCoverage(coverage, anchor) {
  const out = blankWindowCoverage();
  const present = coverage && typeof coverage === 'object' ? coverage : {};
  if (anchor.status !== 'cited') {
    if (Object.values(present).some(value => value != null)) throw new Error('Unknown creation slot has no coverage.');
    return out;
  }
  if (present.slot !== anchor.slot || present.slotStart !== anchor.slot || present.slotEnd !== anchor.slot) throw new Error('Creation coverage does not match the signature slot.');
  for (const key of ['accountsExamined', 'resolvedOwners', 'observedHolderSupply', 'excludedUnits', 'unresolvedUnits', 'programOwnedUnits']) {
    if (present[key] != null) throw new Error('Creation slot has no holder census.');
  }
  out.slot = anchor.slot;
  out.slotStart = anchor.slot;
  out.slotEnd = anchor.slot;
  return out;
}

function sealCurrentCoverage(coverage, mint, holders) {
  const out = blankWindowCoverage();
  const present = coverage && typeof coverage === 'object' ? coverage : {};
  if (mint.status === 'cited') out.slot = mint.contextSlot;
  if (!holders) {
    for (const key of ['accountsExamined', 'resolvedOwners', 'observedHolderSupply', 'programOwnedUnits', 'excludedUnits', 'unresolvedUnits', 'slotStart', 'slotEnd']) {
      if (present[key] != null) throw new Error('Current holdings have no holder census.');
    }
    if (present.slot != null && present.slot !== out.slot) throw new Error('Supply slot does not match the cited read.');
    if (out.slot == null && present.slot != null) throw new Error('Supply slot does not match the cited read.');
    return out;
  }
  const [observed] = holders;
  const accounts = observed.owners.reduce((sum, row) => sum + row.accounts.length, 0);
  if (!Number.isSafeInteger(present.accountsExamined) || present.accountsExamined < accounts) throw new Error('Accounts examined do not match the sample.');
  if (typeof present.unresolvedUnits !== 'string' || !/^\d{1,30}$/.test(present.unresolvedUnits)) throw new Error('Unresolved units are invalid.');
  if (present.unresolvedUnits === '0' && present.accountsExamined !== accounts) throw new Error('Accounts examined do not match the sample.');
  if (present.resolvedOwners !== observed.owners.length) throw new Error('Resolved owners do not match the sample.');
  if (present.observedHolderSupply !== observed.value) throw new Error('Observed holder supply does not match the owners.');
  const programOwned = sumRaw(observed.owners.filter(row => row.programOwned));
  if (present.excludedUnits !== programOwned) throw new Error('Excluded units do not match program-owned accounts.');
  if (present.programOwnedUnits != null && present.programOwnedUnits !== programOwned) throw new Error('Excluded units do not match program-owned accounts.');
  if (out.slot == null) out.slot = observed.contextSlot;
  if (present.slot != null && present.slot !== out.slot) throw new Error('Supply slot does not match the cited read.');
  if (present.slotStart != null || present.slotEnd != null) throw new Error('Current holdings have no single slot range.');
  return {
    ...out, accountsExamined: present.accountsExamined, resolvedOwners: observed.owners.length,
    observedHolderSupply: observed.value, programOwnedUnits: programOwned, excludedUnits: programOwned, unresolvedUnits: present.unresolvedUnits,
  };
}

function emptyCoverageOnly(coverage) {
  const present = coverage && typeof coverage === 'object' ? coverage : {};
  if (Object.values(present).some(value => value != null)) throw new Error('This supply window has no recorded coverage.');
  return blankWindowCoverage();
}

function windowShell(row, mint) {
  if (!row || typeof row !== 'object') throw new Error('Supply window is missing.');
  if (row.label != null && row.label !== SUPPLY_WINDOW_LABELS[row.id]) throw new Error('Supply window label is invalid.');
  if (row.mint != null && row.mint !== mint) throw new Error('Supply window mint does not match.');
  if (row.grouping != null && row.grouping !== 'token-account-owner') throw new Error('Supply grouping is invalid.');
  if (row.value != null || row.amount != null) throw new Error('A supply quantity needs a signature and a slot.');
  return { label: SUPPLY_WINDOW_LABELS[row.id], note: supplyText(row.note, 'Supply note') };
}

/** Version 3 supply windows. Quantities need a method and context slot, or a signature and slot. */
function supplyWindowsV3(input, mint) {
  const windows = input?.windows;
  if (!Array.isArray(windows) || windows.map(row => row?.id).join() !== SUPPLY_WINDOW_IDS.join()) {
    throw new Error('Supply windows must be creation slot, opening window, later accumulation, and current holdings.');
  }
  return windows.map(row => {
    const shell = windowShell(row, mint);
    const denoms = Array.isArray(row.denominators) ? row.denominators : [];
    if (denoms.map(item => item?.id).join() !== SUPPLY_DENOMINATORS_V3.map(item => item.id).join()) throw new Error('Supply denominators are incomplete.');
    if (row.id === 'creation-slot') {
      const anchor = sealCreationAnchor(row.anchor);
      return {
        ...shell, id: row.id, mint, grouping: 'token-account-owner', anchor,
        denominators: denoms.map((item, index) => sealDormant(item, SUPPLY_DENOMINATORS_V3[index], 'Creation slot is not a supply quantity.')),
        coverage: sealCreationCoverage(row.coverage, anchor),
      };
    }
    if (row.id === 'opening-window' || row.id === 'later-accumulation') {
      if (row.anchor != null) throw new Error('Opening window and later accumulation stay unknown.');
      return {
        ...shell, id: row.id, mint, grouping: 'token-account-owner', anchor: null,
        denominators: denoms.map((item, index) => sealDormant(item, SUPPLY_DENOMINATORS_V3[index], 'Opening window and later accumulation stay unknown.')),
        coverage: emptyCoverageOnly(row.coverage),
      };
    }
    if (row.anchor != null) throw new Error('Current holdings have no creation signature.');
    const mintSupply = sealMint(denoms[0]);
    const circulating = sealDormant(denoms[1], SUPPLY_DENOMINATORS_V3[1], 'Circulating supply is not defined.');
    const known = denoms[2]?.value != null || denoms[2]?.status === 'derived' || denoms[3]?.value != null || denoms[3]?.status === 'derived';
    const holders = known ? sealHolders(denoms[2], denoms[3]) : [sealDormant(denoms[2], SUPPLY_DENOMINATORS_V3[2], 'A supply quantity needs a signature and a slot.'), sealDormant(denoms[3], SUPPLY_DENOMINATORS_V3[3], 'A supply quantity needs a signature and a slot.')];
    return {
      ...shell, id: row.id, mint, grouping: 'token-account-owner', anchor: null,
      denominators: [mintSupply, circulating, ...holders],
      coverage: sealCurrentCoverage(row.coverage, mintSupply, known ? holders : null),
    };
  });
}

/**
 * Seal a packet. packetDigest is SHA-256 of the canonical body and is not part of that body.
 * original.digest stays the hash of the source bytes the caller already computed.
 * Packet version 2 adds four supply windows and leaves their quantities unknown.
 * Packet version 3 records method, context slot, and signature evidence for those windows.
 * Opening window, later accumulation, and circulating supply stay unknown.
 * @param {Record<string, unknown>} input
 */
export async function sealEvidencePacket(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Packet body is required.');
  if (!Number.isSafeInteger(input.packetVersion) || input.packetVersion < 1) throw new Error('packetVersion is required.');
  const original = input.original;
  if (!original || (original.status !== 'recorded' && original.status !== 'unknown')) throw new Error('Original digest status is required.');
  if (original.status === 'recorded') {
    if (typeof original.digest !== 'string' || !/^[a-f0-9]{64}$/.test(original.digest)) throw new Error('Original digest must be SHA-256 hex.');
    if (!Number.isSafeInteger(original.byteLength) || original.byteLength < 0) throw new Error('Original byte length is required.');
  } else if (original.digest !== null || original.byteLength !== null) {
    throw new Error('An unknown original has no digest.');
  }
  if (!noDigits(original.source ?? 'Source') && original.source != null) throw new Error('Original source cannot carry a number.');
  const subject = input.subject;
  if (!subject || subject.chain !== 'solana' || !solanaBytes(subject.mint, 32)) throw new Error('Packet subject needs a Solana mint.');
  if (subject.symbol != null && (typeof subject.symbol !== 'string' || !/^[A-Z0-9]{1,12}$/.test(subject.symbol))) throw new Error('Symbol is not a saved label.');
  if (subject.name !== null || subject.pool !== null) throw new Error('Name and pool stay null until a cited source exists.');
  const figures = (Array.isArray(input.figures) ? input.figures : []).map(figure);
  if (new Set(figures.map(row => row.id)).size !== figures.length) throw new Error('Figure ids must be unique.');
  const slots = figures.flatMap(row => row.citations.map(row => row.slot));
  const coverageIn = input.coverage && typeof input.coverage === 'object' ? input.coverage : {};
  if (coverageIn.accountsExamined != null || coverageIn.unresolvedUnits != null) {
    throw new Error('Accounts examined and unresolved units stay null until a cited census exists.');
  }
  let slotStart = null, slotEnd = null, slot = null;
  if (slots.length) {
    slotStart = Math.min(...slots);
    slotEnd = Math.max(...slots);
    slot = slotStart === slotEnd ? slotStart : null;
  }
  if (coverageIn.slotStart != null && coverageIn.slotStart !== slotStart) throw new Error('Slot range does not match the cited receipts.');
  if (coverageIn.slotEnd != null && coverageIn.slotEnd !== slotEnd) throw new Error('Slot range does not match the cited receipts.');
  if (input.packetVersion < 2 && input.supply) throw new Error('Supply windows need packet version 2.');
  const supply = input.packetVersion >= 3 ? supplyWindowsV3(input.supply, subject.mint) : input.packetVersion >= 2 ? supplyWindows(input.supply, subject.mint) : null;
  const format = input.packetVersion >= 3 ? PACKET_FORMAT_V3 : input.packetVersion >= 2 ? PACKET_FORMAT_V2 : PACKET_FORMAT;
  const body = {
    format,
    packetVersion: input.packetVersion,
    original: {
      algorithm: 'SHA-256',
      status: original.status,
      digest: original.digest,
      byteLength: original.byteLength,
      mediaType: original.status === 'recorded' ? 'application/json' : null,
      source: original.source ?? null,
    },
    subject: { chain: 'solana', mint: subject.mint, symbol: subject.symbol ?? null, name: null, pool: null },
    coverage: { slot, slotStart, slotEnd, accountsExamined: null, unresolvedUnits: null },
    ...(supply ? { supply: { windows: supply } } : {}),
    figures,
  };
  return { ...body, packetDigest: await sha256(body) };
}

export async function packetBodyDigest(packet) {
  const { packetDigest, ...body } = packet;
  if (packetDigest && packetDigest !== await sha256(body)) throw new Error('Packet digest does not match the body.');
  return sha256(body);
}
