import { claimStatus } from './readout.mjs';

/** Observed claim labels. The chain line states what this check recorded. It does not accuse the post. */
export const CLAIM_LABELS = Object.freeze({
  'lp-burned': 'LP burned',
  'mint-revoked': 'Mint revoked',
  'dev-held': 'Dev sell claim',
  'no-team': 'No team wallets',
});

const CLAUSE_NEGATION = /n['’]t\b|\b(?:not|never|no|without|isnt|wasnt|hasnt|dont|doesnt|didnt)\b/i;
const SARCASM = /\(jk\)|(?<!\$)\bjk\b|\bkidding\b|\bsarcasm\b/i;
const RETRACTION_SEGMENT = /^(?:\(jk\)|lol\s+jk|just\s+kidding|jk(?:\s+not)?)$/i;

function skippedClaimSentence(sentence) {
  const line = sentence.trim();
  if (!line || line.includes('?')) return true;
  if (/^(?:please\s+)?(?:burn|revoke|renounce|sell)\b/i.test(line)) return true;
  return false;
}

function isRetractionTail(piece) {
  return /^(?:not|no|never)(?:\s+(?:really|actually|yet|though))?$/i.test(piece.trim());
}

/** A comma starts a new claim only when the next piece names one. A bare "not" stays with the claim; "not rugging" does not. */
function clausesOf(sentence) {
  const groups = [];
  for (const part of sentence.split(/[,;]/)) {
    const piece = part.trim();
    if (!piece) continue;
    const startsClaim = /\b(?:lp|liquidity|mint|devs?|team)\b/i.test(piece);
    if (!groups.length || startsClaim) groups.push(piece);
    else if (isRetractionTail(piece)) groups[groups.length - 1] += ', ' + piece;
    else groups.push(piece);
  }
  return groups;
}

function sentencesOf(text) {
  const marked = text.replace(/\.{3}|…/g, '\u0001');
  return marked.split(/(?<=[.!?])\s+|\n+/).map(part => part.split('\u0001').join('...'));
}

function mintSegments(text) {
  const marked = text.replace(/\.{3}|…/g, '\u0000');
  return marked.split(/\u0000|(?<=[.!?])\s+|\n+/).map(part => part.trim()).filter(Boolean);
}

function isRetractionSegment(segment) {
  const line = segment.trim().replace(/[.!?]+$/g, '').trim();
  return RETRACTION_SEGMENT.test(line);
}

function claimIds(sentence) {
  if (skippedClaimSentence(sentence) || SARCASM.test(sentence)) return [];
  const ids = [];
  for (const clause of clausesOf(sentence)) {
    const burned = /\b(?:lp|liquidity)\b[^.]{0,48}\bburn(?:ed|t)\b|\bburn(?:ed|t)\b[^.]{0,48}\b(?:lp|liquidity)\b/i.test(clause);
    if (burned && !CLAUSE_NEGATION.test(clause)) ids.push('lp-burned');
    const revoked = /\bmint(?: authority)?\b[^.]{0,48}\b(?:revoked|renounced)\b|\b(?:revoked|renounced)\b[^.]{0,48}\bmint(?: authority)?\b/i.test(clause);
    if (revoked && !CLAUSE_NEGATION.test(clause)) ids.push('mint-revoked');
    if (/\bdevs?\b/i.test(clause) && (
      /\b(?:did not|didn't|didn’t|has not|hasn't|hasn’t|never)\b[^.]{0,32}\b(?:sell|sold)\b/i.test(clause) ||
      /\b(?:won't|won’t|will not|will never)\b[^.]{0,32}\bsell\b/i.test(clause)
    )) ids.push('dev-held');
    if (/\bno team wallets\b|\bzero team wallets\b/i.test(clause)) ids.push('no-team');
  }
  return ids;
}

export function classifyClaims(text) {
  if (typeof text !== 'string' || !text || SARCASM.test(text)) return [];
  const ids = [];
  for (const sentence of sentencesOf(text)) {
    for (const id of claimIds(sentence)) if (!ids.includes(id)) ids.push(id);
  }
  return ids.map(id => ({ id, label: CLAIM_LABELS[id] }));
}

/** Claims count only inside a segment that also contains this mint. An ellipsis starts a new segment. */
export function claimsForMint(text, mint) {
  if (typeof text !== 'string' || typeof mint !== 'string' || mint.length < 32) return [];
  const segments = mintSegments(text);
  const found = [];
  for (let i = 0; i < segments.length; i++) {
    if (!segments[i].includes(mint) || isRetractionSegment(segments[i + 1] || '')) continue;
    for (const claim of classifyClaims(segments[i])) {
      if (!found.some(row => row.id === claim.id)) found.push(claim);
    }
  }
  return found;
}

export function chainFromEvidence({ facts, lp, receipt } = {}) {
  const rows = Array.isArray(facts) ? facts : [];
  const ids = new Set(rows.map(fact => fact?.id).filter(id => typeof id === 'string'));
  let mintAuthority = null;
  if (ids.has('mint-authority')) mintAuthority = 'active';
  else if (ids.has('no-mint-freeze') || ids.has('freeze-authority') || [...ids].some(id => id.startsWith('ext-'))) mintAuthority = 'absent';
  const mintFact = rows.find(fact => fact?.id === 'mint-authority' || fact?.id === 'no-mint-freeze' || fact?.id === 'freeze-authority');
  const holderFact = rows.find(fact => fact?.id === 'holder-top' || fact?.id === 'holder-largest');
  const creator = typeof receipt?.creator === 'string' ? receipt.creator : null;
  const buyers = Array.isArray(receipt?.buyers) ? receipt.buyers : [];
  const creatorSampled = Boolean(creator && buyers.some(buyer => buyer?.wallet === creator));
  const launchHref = typeof receipt?.launch?.signature === 'string' ? 'https://solscan.io/tx/' + receipt.launch.signature : null;
  const sale = creatorSampled
    ? buyers.find(buyer => buyer?.wallet === creator && typeof buyer?.laterSale?.signature === 'string')
    : null;
  return {
    mintAuthority,
    mintHref: typeof mintFact?.href === 'string' ? mintFact.href : null,
    holdersHref: typeof holderFact?.href === 'string' ? holderFact.href : null,
    lp: lp && typeof lp.status === 'string' ? lp : null,
    creatorChecked: Boolean(creator),
    creatorSampled,
    creatorSale: sale ? { href: 'https://solscan.io/tx/' + sale.laterSale.signature } : null,
    launchHref,
  };
}

function chainLine(id, chain) {
  if (id === 'lp-burned') {
    const lp = chain.lp;
    if (!lp || lp.unavailable === 'source unavailable') return { text: 'source unavailable', href: null };
    if (lp.status === 'burned') return { text: 'The LP mint supply is held by the incinerator in this read.', href: lp.href || null };
    if (lp.status === 'withdrawn') return { text: 'This read shows the LP supply gone and the pool reserve and both vaults empty.', href: lp.href || null };
    return { text: 'This read did not record the LP supply as fully held by the incinerator.', href: lp.href || null };
  }
  if (id === 'mint-revoked') {
    if (chain.mintAuthority === 'absent') return { text: 'The mint account has no mint authority set.', href: chain.mintHref };
    if (chain.mintAuthority === 'active') return { text: 'The mint account still has a mint authority.', href: chain.mintHref };
    return { text: 'source unavailable', href: null };
  }
  if (id === 'dev-held') {
    if (!chain.creatorChecked) return { text: 'source unavailable', href: null };
    if (!chain.creatorSampled) return { text: 'creator sales not sampled', href: chain.launchHref };
    if (chain.creatorSale) return { text: 'A later sale by the mint-creation fee payer is in this sample.', href: chain.creatorSale.href };
    return { text: 'No later sale by the mint-creation fee payer is in this sample.', href: chain.launchHref };
  }
  if (id === 'no-team') return { text: 'This check does not label team wallets.', href: chain.holdersHref };
  return { text: 'source unavailable', href: null };
}

/** One row per claim on an exact-mint post. `posts` carry labels already parsed from the post, not the post body. */
export function compareClaims(posts, chain) {
  const rows = [];
  for (const post of Array.isArray(posts) ? posts : []) {
    if (typeof post?.url !== 'string' || !post.url.startsWith('https://')) continue;
    for (const claim of post.claims || []) {
      if (!CLAIM_LABELS[claim?.id]) continue;
      const line = chainLine(claim.id, chain || {});
      rows.push({
        claim: CLAIM_LABELS[claim.id],
        chain: line.text,
        status: claimStatus(claim.id, chain || {}),
        postUrl: post.url,
        evidenceHref: typeof line.href === 'string' && line.href.startsWith('https://') ? line.href : null,
      });
    }
  }
  return rows.slice(0, 8);
}
