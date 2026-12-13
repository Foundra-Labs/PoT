import { solanaBytes } from './evidence-packet.mjs';
import { holderIsExcluded } from './holder-cluster.mjs';
import { classifyHolderOwner } from './holder-map.mjs';
import { classifyOwner } from './supply-read.mjs';

function contextSlot(read) {
  const slot = read?.context?.slot;
  return Number.isSafeInteger(slot) && slot > 0 ? slot : null;
}

/**
 * Exclusion flags for one largest-account sample.
 * Owner and program reads must be the same context slot. Program, LP,
 * and burn classification is the existing owner and holder-map
 * classification, not a second list.
 * @param {string} mint
 * @param {string[]} addresses token accounts, in sample order
 * @param {{ context?: { slot?: number }, value?: unknown[] }} ownersRead
 * @param {{ context?: { slot?: number }, value?: unknown[] }} programsRead aligned with first-seen owners
 */
export function classifyLargestSample(mint, addresses, ownersRead, programsRead) {
  const ownerSlot = contextSlot(ownersRead);
  const programSlot = contextSlot(programsRead);
  const owners = Array.isArray(ownersRead?.value) ? ownersRead.value : null;
  const programs = Array.isArray(programsRead?.value) ? programsRead.value : null;
  if (!ownerSlot || ownerSlot !== programSlot || !owners || !programs || !Array.isArray(addresses) || owners.length !== addresses.length) return null;
  const tokenOwners = [];
  const unique = [];
  const seen = new Set();
  for (let index = 0; index < addresses.length; index += 1) {
    if (!solanaBytes(addresses[index], 32)) return null;
    const info = owners[index]?.data?.parsed?.info;
    const owner = info?.owner;
    if (!solanaBytes(owner, 32)) return null;
    if (info?.mint && info.mint !== mint) return null;
    tokenOwners.push(owner);
    if (!seen.has(owner)) {
      seen.add(owner);
      unique.push(owner);
    }
  }
  if (programs.length !== unique.length) return null;
  const programByOwner = new Map();
  for (let index = 0; index < unique.length; index += 1) {
    const programId = programs[index]?.owner;
    if (!solanaBytes(programId, 32)) return null;
    programByOwner.set(unique[index], programId);
  }
  return {
    slot: ownerSlot,
    rows: addresses.map((address, index) => {
      const owner = tokenOwners[index];
      const programId = programByOwner.get(owner);
      const kind = classifyOwner(owner, programId, mint);
      const holder = classifyHolderOwner({ read: true, accountOwner: programId, label: null, address: owner });
      return {
        address,
        excluded: holderIsExcluded({
          address,
          owner,
          programOwned: kind.programOwned,
          label: kind.label,
          type: holder.type,
        }),
      };
    }),
  };
}

/** Owner reads for a largest-account sample. A miss or a different slot emits nothing. */
export async function loadHolderExclusions(read, mint, addresses, holderSlot) {
  if (typeof read !== 'function' || !Number.isSafeInteger(holderSlot) || holderSlot <= 0) return null;
  if (!Array.isArray(addresses) || addresses.length < 3 || addresses.length > 20) return null;
  const parsed = { encoding: 'jsonParsed', commitment: 'finalized' };
  let owners;
  try { owners = await read('getMultipleAccounts', [addresses, parsed]); }
  catch { return null; }
  if (contextSlot(owners) !== holderSlot || !Array.isArray(owners?.value)) return null;
  const unique = [];
  const seen = new Set();
  for (const account of owners.value) {
    const owner = account?.data?.parsed?.info?.owner;
    if (!seen.has(owner)) {
      seen.add(owner);
      unique.push(owner);
    }
  }
  let programs;
  try { programs = await read('getMultipleAccounts', [unique, parsed]); }
  catch { return null; }
  if (contextSlot(programs) !== holderSlot) return null;
  const sample = classifyLargestSample(mint, addresses, owners, programs);
  if (!sample || sample.slot !== holderSlot) return null;
  return { rows: sample.rows };
}
