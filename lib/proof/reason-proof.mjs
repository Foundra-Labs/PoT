const EVIDENCE = /^https:\/\/solscan\.io\/(?:tx\/[1-9A-HJ-NP-Za-km-z]{64,88}|account\/[1-9A-HJ-NP-Za-km-z]{32,44}|token\/[1-9A-HJ-NP-Za-km-z]{32,44}(?:#[A-Za-z0-9._~-]*)?)$/;

const SOURCES = [
  ['rugcheck', 'RugCheck'],
  ['coingecko', 'CoinGecko'],
  ['geckoterminal', 'GeckoTerminal'],
  ['pumpdata', 'PumpData'],
  ['goplus', 'GoPlus'],
  ['dexscreener', 'DexScreener'],
];

export function evidenceHref(value) {
  return typeof value === 'string' && EVIDENCE.test(value) ? value : '';
}

export function thirdPartySource(row) {
  const href = typeof row?.href === 'string' ? row.href : '';
  if (/rugcheck\.xyz/i.test(href)) return 'RugCheck';
  const blob = [row?.source, row?.provider, row?.thirdParty, row?.text, row?.title].filter(value => typeof value === 'string').join(' ');
  const lower = blob.toLowerCase();
  for (const [needle, name] of SOURCES) {
    if (lower.includes(needle)) return name;
  }
  return '';
}

/** On-chain Solscan links are evidence. A named outside flag is third-party and is not a proof link. */
export function classifyReason(row) {
  const href = evidenceHref(row?.href);
  const source = thirdPartySource(row);
  if (href) return { proof: 'evidence', href, thirdParty: '' };
  if (source) return { proof: 'third-party', href: '', thirdParty: source };
  return { proof: '', href: '', thirdParty: '' };
}

export function withProof(row) {
  const proof = classifyReason(row);
  if (proof.proof === 'evidence') return { ...row, href: proof.href, proof: 'evidence', thirdParty: '', unavailable: null };
  if (proof.proof === 'third-party') return { ...row, href: null, proof: 'third-party', thirdParty: proof.thirdParty, unavailable: null };
  return { ...row, href: null, proof: '', thirdParty: '', unavailable: 'source unavailable' };
}

export function reasonIsProven(row) {
  const proof = row?.proof === 'evidence' || row?.proof === 'third-party' ? row : withProof(row);
  if (proof.proof === 'evidence') return Boolean(evidenceHref(proof.href)) && !proof.thirdParty;
  if (proof.proof === 'third-party') return Boolean(proof.thirdParty) && !proof.href;
  return false;
}
