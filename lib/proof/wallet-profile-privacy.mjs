import { walletAddress } from './wallet.mjs';

// A provider profile may contain a biography, contact details or location.
// Wallet lookup only needs the public chain address.
export function publicProfileData(profile) {
  for (const candidate of [profile?.walletAddress, profile?.address, profile?.wallet]) {
    if (typeof candidate !== 'string' || candidate.length > 44) continue;
    try {
      return { walletAddress: walletAddress(candidate) };
    } catch {
      // Some providers use "address" for a postal address.
    }
  }
  return { walletAddress: null };
}

export function publicWalletSnapshot(snapshot) {
  const attribution = snapshot?.attribution;
  if (!attribution || !Object.hasOwn(attribution, 'data')) return snapshot;
  return { ...snapshot, attribution: { ...attribution, data: publicProfileData(attribution.data) } };
}

export function publicLedgerEntry(entry) {
  if (entry.kind !== 'wallet-snapshot') return entry;
  // Keep chain links intact. Only withhold a historical body if the complete
  // original cannot be served using the current profile policy.
  try {
    const body = JSON.parse(entry.body_json);
    if (body && typeof body === 'object' && !Array.isArray(body) &&
        JSON.stringify(publicWalletSnapshot(body)) === JSON.stringify(body)) return entry;
  } catch {
    // An unreadable wallet snapshot cannot be cleared for publication.
  }
  return { ...entry, body_json: null, body_withheld: true };
}
