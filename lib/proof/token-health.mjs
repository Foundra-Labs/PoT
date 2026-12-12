import { knownIssuer } from './known-issuers.mjs';
import { buyerReasons } from './buyers-insiders.mjs';

const PROVIDERS = ['RugCheck', 'PumpData', 'GoPlus'];
const SEVERITY = { avoid: 0, caution: 1, failed: 2, info: 3 };
const DEFAULT_PUBKEY = '11111111111111111111111111111111';

function solscan(kind, id) {
  if (!id || id === DEFAULT_PUBKEY) return null;
  if (kind === 'tx') return 'https://solscan.io/tx/' + id;
  if (kind === 'token') return 'https://solscan.io/token/' + id;
  return 'https://solscan.io/account/' + id;
}

function linkReason(severity, text, fields = {}) {
  const { account = null, signature = null, slot = null, mint = null } = fields;
  const href = 'href' in fields
    ? fields.href
    : (signature ? solscan('tx', signature) : (solscan('account', account) || solscan('token', mint)));
  return { severity, text, account, signature, slot, href };
}

function bps(amount, total) {
  try {
    const part = BigInt(amount);
    const whole = BigInt(total);
    if (whole <= 0n || part < 0n) return null;
    return Number((part * 10000n) / whole);
  } catch { return null; }
}

function percent(value) {
  return (value / 100).toFixed(2) + '%';
}

/** Missing scope means every section, which is the token-page behavior. */
function inScope(evidence, name) {
  return !Array.isArray(evidence?.scope) || evidence.scope.includes(name);
}

const EXTENSIONS = {
  transferHook: { severity: 'avoid', text: 'A Token-2022 transfer hook can block or redirect a transfer.' },
  permanentDelegate: { severity: 'avoid', text: 'A Token-2022 permanent delegate can move tokens without the holder.' },
  transferFee: { severity: 'caution', text: 'A Token-2022 transfer fee takes a cut of each transfer.' },
  defaultFrozen: { severity: 'avoid', text: 'New Token-2022 accounts start frozen.' },
  nonTransferable: { severity: 'avoid', text: 'This Token-2022 mint is non-transferable.' },
  mintCloseAuthority: { severity: 'caution', text: 'A Token-2022 mint close authority can close the mint.' },
  confidentialTransfer: { severity: 'caution', text: 'Token-2022 confidential transfer is configured.' },
  pausable: { severity: 'avoid', text: 'A Token-2022 pause authority can stop transfers.' },
};

const SYSTEM_EXTENSION = {
  transferHook: 'The transfer hook is set to the System Program, so it cannot block or redirect a transfer.',
  permanentDelegate: 'The permanent delegate is set to the System Program, so it cannot move tokens.',
  transferFee: 'The transfer fee authority is set to the System Program, so it cannot take a cut of each transfer.',
  mintCloseAuthority: 'The mint close authority is set to the System Program, so the mint cannot be closed.',
  confidentialTransfer: 'The confidential transfer authority is set to the System Program, so it cannot move balances confidentially.',
  pausable: 'The pause authority is set to the System Program, so it cannot stop transfers.',
};

function signs(authority) {
  return typeof authority === 'string' && authority !== '' && authority !== DEFAULT_PUBKEY;
}

function headlineClause(text) {
  const holder = text.match(/Largest included holder has (\d+(?:\.\d+)?)%/);
  if (holder) return 'one wallet holds ' + Math.round(Number(holder[1])) + '% of supply';
  const cleaned = text.replace(/\.$/, '');
  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

function finish(level, reasons, thirdParty, issuer) {
  const ordered = [...reasons].sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity] || a.text.localeCompare(b.text));
  const lead = ordered.find(row => row.severity === (level === 'Avoid' ? 'avoid' : 'caution'));
  const failed = ordered.find(row => row.severity === 'failed');
  const summary = level === 'Known issuer' && issuer ? 'Known issuer: issuer-controlled by ' + issuer.issuer
    : level === 'Healthy' ? 'Healthy: authorities are off and no included holder is concentrated'
    : level === 'Unverified' ? 'Unverified: ' + (failed ? headlineClause(failed.text) : 'the mint account was not read')
    : level + ': ' + (lead ? headlineClause(lead.text) : 'a check needs attention');
  return { level, summary, reasons: ordered, thirdParty };
}

function poolUsd(liquidity) {
  if (Number.isFinite(Number(liquidity?.usd))) return Number(liquidity.usd);
  const raw = String(liquidity?.amount || '').replace(/[$,\s]/g, '');
  const value = Number(raw);
  return Number.isFinite(value) && raw !== '' ? value : null;
}

function liquidityLine(liquidity, slot, mint) {
  const usd = poolUsd(liquidity);
  const severity = usd == null ? 'info' : usd < 1000 ? 'avoid' : usd < 5000 ? 'caution' : 'info';
  const near = severity === 'info' ? '' : ', near zero';
  return linkReason(severity, 'Pool liquidity is ' + liquidity.amount + near + '.', { account: liquidity.pool, slot: liquidity.slot ?? slot, mint });
}

function ageText(seconds) {
  if (seconds < 3600) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes + ' minute' + (minutes === 1 ? '' : 's') + ' old';
  }
  if (seconds < 86400) {
    const hours = Math.max(1, Math.round(seconds / 3600));
    return hours + ' hour' + (hours === 1 ? '' : 's') + ' old';
  }
  const days = Math.floor(seconds / 86400);
  return days + ' day' + (days === 1 ? '' : 's') + ' old';
}

/** Verdict from already-read accounts. Third-party names never decide the level. */
export function healthVerdict(evidence) {
  const mint = evidence?.mint || null;
  const reason = (severity, text, fields = {}) => linkReason(severity, text, { mint, ...fields });
  const reasons = [];
  const account = evidence?.mintAccount;
  if (!account || account.ok === false) {
    return finish('Unverified', [reason('failed', 'Mint account read failed (' + (account?.read || 'getAccountInfo') + ').', { account: mint, href: solscan('token', mint) })], evidence?.thirdParty);
  }
  const slot = Number.isSafeInteger(account.slot) ? account.slot : null;
  const issuer = knownIssuer(mint);
  const mintSigns = signs(account.mintAuthority);
  const freezeSigns = signs(account.freezeAuthority);
  const extensionLive = name => EXTENSIONS[name] && account.extensionAccounts?.[name] !== DEFAULT_PUBKEY;
  const issuerControls = issuer && (freezeSigns || mintSigns || (account.extensions || []).some(extensionLive));
  const tokenHref = solscan('token', mint);
  if (issuerControls) {
    const held = [freezeSigns ? 'Freeze' : null, mintSigns ? 'mint' : null].filter(Boolean);
    reasons.push(reason('caution', (held.length ? held.join(' and ') + ' authority held by ' + issuer.issuer + '.' : 'Issuer controls remain on this mint.') + ' Expected for ' + issuer.symbol + ', not an Avoid signal.', { account: (freezeSigns && account.freezeAuthority) || (mintSigns && account.mintAuthority) || mint, slot, href: tokenHref }));
  } else {
    if (freezeSigns) reasons.push(reason('avoid', 'Freeze authority is still active.', { account: account.freezeAuthority, slot }));
    else if (account.freezeAuthority === DEFAULT_PUBKEY) reasons.push(reason('info', 'Freeze authority is set to the System Program, so no accounts can be frozen.', { account: mint, slot, href: tokenHref }));
    if (mintSigns) reasons.push(reason('caution', 'Mint authority is still active, so more supply can be created.', { account: account.mintAuthority, slot }));
    else if (account.mintAuthority === DEFAULT_PUBKEY) reasons.push(reason('info', 'Mint authority is set to the System Program, so no more supply can be minted.', { account: mint, slot, href: tokenHref }));
    if (!mintSigns && !freezeSigns) reasons.push(reason('info', 'Mint authority and freeze authority are both revoked.', { account: mint, slot, href: tokenHref }));
    for (const name of account.extensions || []) {
      const rule = EXTENSIONS[name];
      if (!rule) continue;
      if (account.extensionAccounts?.[name] === DEFAULT_PUBKEY) {
        reasons.push(reason('info', SYSTEM_EXTENSION[name] || 'This Token-2022 authority is set to the System Program, so it cannot act.', { account: mint, slot, href: tokenHref }));
      } else reasons.push(reason(rule.severity, rule.text, { account: account.extensionAccounts?.[name] || mint, slot, href: tokenHref }));
    }
  }
  const holders = evidence?.holders;
  if (inScope(evidence, 'holders') && issuerControls) {
    if (typeof evidence?.coinGeckoHolders === 'string' && evidence.coinGeckoHolders) {
      reasons.push(reason('info', 'CoinGecko: ' + evidence.coinGeckoHolders, { account: null, href: null }));
    }
  } else if (inScope(evidence, 'holders') && (!holders || holders.ok === false)) {
    reasons.push(reason('failed', 'Holder sample read failed (' + (holders?.read || 'getTokenLargestAccounts') + ').', { account: mint, slot, href: solscan('token', mint) }));
  } else if (inScope(evidence, 'holders')) {
    const holderSlot = Number.isSafeInteger(holders.slot) ? holders.slot : slot;
    for (const row of holders.excluded || []) {
      reasons.push(reason('info', 'Excluded ' + row.owner + ': ' + row.why + '.', { account: row.owner, slot: holderSlot }));
    }
    const included = (holders.included || []).filter(row => row?.owner && row.amount != null)
      .map(row => ({ ...row, share: bps(row.amount, holders.supply) }))
      .filter(row => row.share != null)
      .sort((a, b) => b.share - a.share || a.owner.localeCompare(b.owner));
    const top = included[0];
    const top10 = included.slice(0, 10).reduce((sum, row) => sum + row.share, 0);
    if (!top) {
      reasons.push(reason('info', 'No holder remains after program, LP, and burn accounts are excluded.', { account: mint, slot: holderSlot, href: solscan('token', mint) }));
    } else {
      reasons.push(reason(top.share >= 5000 ? 'avoid' : top.share >= 2000 ? 'caution' : 'info',
        'Largest included holder has ' + percent(top.share) + ' of mint supply.',
        { account: top.owner, slot: holderSlot }));
      reasons.push(reason(top10 >= 8000 && top.share < 5000 ? 'caution' : 'info',
        'Top 10 included holders have ' + percent(Math.min(top10, 10000)) + ' of mint supply.',
        { account: mint, slot: holderSlot, href: solscan('token', mint) }));
    }
  }
  const liquidity = evidence?.liquidity;
  if (!issuerControls && inScope(evidence, 'liquidity')) {
    if (!liquidity || liquidity.ok === false) {
      reasons.push(reason('failed', 'Pool liquidity read failed (' + (liquidity?.read || 'pool lookup') + ').', { account: liquidity?.pool || null, slot }));
    } else {
      reasons.push(liquidityLine(liquidity, slot, mint));
      if (liquidity.lpStatus === 'burned' || liquidity.lpStatus === 'locked') {
        reasons.push(reason('info', 'LP tokens are ' + liquidity.lpStatus + '.', { account: liquidity.lpAccount, slot: liquidity.slot ?? slot }));
      } else if (liquidity.lpStatus === 'held') {
        reasons.push(reason('caution', 'LP tokens are held by a wallet.', { account: liquidity.lpAccount, slot: liquidity.slot ?? slot }));
      } else {
        reasons.push(reason('caution', 'LP lock could not be confirmed.', { account: liquidity.pool, slot: liquidity.slot ?? slot }));
      }
    }
    if (inScope(evidence, 'creator')) {
    const creator = evidence?.creator;
    if (!creator || creator.ok === false) {
      reasons.push(reason('failed', 'Creator wallet read failed (' + (creator?.read || 'first transaction') + ').', { account: creator?.wallet || null, signature: creator?.signature || null, slot: creator?.slot ?? null }));
    } else if (creator.sold) {
      reasons.push(reason('caution', 'The creator wallet has sold this token.', { account: creator.wallet, signature: creator.sellSignature || null, slot: creator.slot ?? null }));
    } else if (creator.holding) {
      reasons.push(reason('info', 'The creator wallet still holds ' + creator.holding + '.', { account: creator.wallet, slot: creator.slot ?? slot }));
    } else {
      reasons.push(reason('info', 'The first transaction fee payer is recorded.', { account: creator.wallet, slot: creator.slot ?? slot }));
    }
    }
    if (evidence.buyers && inScope(evidence, 'buyers')) reasons.push(...buyerReasons(evidence.buyers));
    if (inScope(evidence, 'age')) {
    const age = evidence?.age;
    if (!age || age.ok === false) {
      reasons.push(reason('failed', 'First mint transaction read failed (' + (age?.read || 'getTransactionsForAddress') + ').', { account: mint, href: solscan('token', mint) }));
    } else {
      reasons.push(reason('info', !Number.isFinite(age.ageSeconds) ? 'The first mint transaction is known, but its clock time was not returned.' : 'The first mint transaction is ' + ageText(age.ageSeconds) + '.',
        { account: mint, signature: age.signature, slot: age.slot, href: solscan('tx', age.signature) }));
    }
    }
  } else if (!issuerControls && inScope(evidence, 'pool')) {
    if (!liquidity || liquidity.ok === false) {
      reasons.push(reason('failed', 'Pool liquidity read failed (' + (liquidity?.read || 'pool lookup') + ').', { account: liquidity?.pool || null, slot }));
    } else {
      reasons.push(liquidityLine(liquidity, slot, mint));
    }
  } else if (liquidity?.ok && (inScope(evidence, 'liquidity') || inScope(evidence, 'pool'))) {
    reasons.push(reason('info', 'Pool liquidity is ' + liquidity.amount + '.', { account: liquidity.pool, slot: liquidity.slot ?? slot }));
  }
  const failed = reasons.filter(row => row.severity === 'failed');
  const kept = reasons.filter(row => row.severity !== 'failed');
  if (failed.length) {
    const labels = failed.map(row => row.text.replace(/ read failed.*/, '').replace(/\.$/, ''));
    kept.push(reason('failed', 'Not read: ' + labels.join(', ') + '.', { account: mint, href: solscan('token', mint) }));
  }
  const level = issuerControls ? 'Known issuer'
    : kept.some(row => row.severity === 'avoid') ? 'Avoid'
    : kept.some(row => row.severity === 'caution') ? 'Caution'
    : 'Healthy';
  return finish(level, kept, evidence?.thirdParty, issuerControls ? issuer : null);
}

export function thirdPartyLine(input) {
  const parts = PROVIDERS.flatMap(name => {
    const row = input?.[name];
    const label = row && typeof row.label === 'string' && row.label.trim() ? row.label.trim() : '';
    return label ? [name + ': ' + label] : [];
  });
  return parts.length ? 'Third-party screen (not an on-chain verdict): ' + parts.join(' · ') : '';
}
