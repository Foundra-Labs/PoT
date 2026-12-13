import { ANNUAL_SAVE_USD, COINGECKO_PRICE_CREDIT, COINGECKO_PRICE_HREF, FINAL_SALE, FREE_LINE, ONE_TIME, PRICING_HERO, PRICING_PLANS, pricingPlan, shortAddress, USDC_MINT } from './pricing.mjs';

export const PRO_LEAD = 'One-time pass for the full toolset.';
export const PRO_NOTE = 'Buying again adds days. Pro does not renew by itself.';
export const PRO_FEATURES = Object.freeze([
  'Health checks covered while the pass is active',
  'Deep scans',
  'Charts and workspace tools',
  'A receipt for every number',
]);
export const CREDIT_LEAD = '1 credit is 1 health check after the first 3 a day.';
export const CREDIT_NOTE = 'Credits do not expire.';
export const CREDIT_FEATURES = Object.freeze([
  Object.freeze(['Deep scans', '1 credit per successful chain']),
  Object.freeze(['Charts', 'Charts unlocked with any credit pack']),
]);
export const QUOTE_HOLD = 'Each quote is held for 10 minutes';
export const PASS_CONFIRMED = 'Your pass is active.';

/** Pro keeps the pass sentence. A credit pack names the credits added, and the live balance only when one was returned. */
export function confirmedDetail(plan, balance) {
  const spec = pricingPlan(plan);
  if (!spec || spec.kind !== 'credits') return PASS_CONFIRMED;
  const added = spec.credits + (spec.credits === 1 ? ' credit added.' : ' credits added.');
  if (!Number.isSafeInteger(balance) || balance < 0) return added;
  return added + ' Balance: ' + balance + '.';
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

const CHECK = '<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5l4 4 8-9"/></svg>';
const DASH = '<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 10h10"/></svg>';
const on = text => '<li class="on">' + CHECK + '<span>' + text + '</span></li>';
const off = (text, note) => '<li class="off">' + DASH + '<span>' + esc(text) + (note ? '<small>' + esc(note) + '</small>' : '') + '</span></li>';
const packLine = plan => {
  const each = (plan.usd / plan.credits).toFixed(2);
  return '<button type="button" class="pack" data-credits="' + plan.credits + '" data-usd="' + plan.usd + '" data-plan="' + plan.id + '" aria-pressed="' + (plan.id === 'credits-60' ? 'true' : 'false') + '"><span class="radio" aria-hidden="true"></span><span><b>' + esc(plan.name) + '</b><small>$' + each + ' a credit</small></span><span class="amt">$' + plan.usd + '</span></button>';
};

const STATES = ['idle', 'quote', 'awaiting', 'confirmed', 'expired', 'error'];

function stepClass(state, key) {
  if (state === 'confirmed') return 'done';
  const order = ['choose', 'pay', 'done'];
  const current = { idle: 'choose', quote: 'pay', awaiting: 'pay', expired: 'pay', error: 'pay' }[state] || 'choose';
  const idx = order.indexOf(key);
  const at = order.indexOf(current);
  return idx < at ? 'done' : idx === at ? 'now' : '';
}

export function pricingDocument(model) {
  const rails = Array.isArray(model.rails) ? model.rails : [];
  const live = rails.filter(rail => rail === 'SOL' || rail === 'USDC');
  const solReady = live.includes('SOL') && Number.isFinite(model.solPrice) && model.solPrice > 0;
  const offered = solReady ? live : live.filter(rail => rail !== 'SOL');
  const payWith = offered.includes('USDC') && offered.includes('SOL')
    ? 'Pay with USDC or SOL on Solana'
    : offered.length ? 'Pay with ' + offered.join(' or ') + ' on Solana' : 'Payments are unavailable';
  const month = PRICING_PLANS['pro-30'];
  const year = PRICING_PLANS['pro-365'];
  const packs = [PRICING_PLANS['credits-20'], PRICING_PLANS['credits-60'], PRICING_PLANS['credits-200']];
  const selected = packs[1];
  const receiving = model.receiving || '';
  const state = STATES.includes(model.previewState) ? model.previewState : 'idle';
  const open = Boolean(model.previewState);
  const rows = [
    ['Health checks each day', '3', 'Included with the pass', '1 credit each, after the first 3'],
    ['Deep scans', 'Not included', 'Included with the pass', '1 credit per successful chain'],
    ['Charts', 'Not included', 'Included with the pass', 'Charts unlocked with any credit pack'],
    ['Workspace tools', 'Not included', 'Included with the pass', 'Not included'],
    ['Receipt for every number', 'Yes', 'Yes', 'Yes'],
    ['Length and renewal', '3 health checks each day', '30 or 365 days. One-time. Does not renew.', 'Credits do not expire'],
    ['Pay with', live.length ? 'No payment' : 'No payment', live.join(' or ') || 'Unavailable', live.join(' or ') || 'Unavailable'],
  ];
  if (model.bot) rows.splice(4, 0, ['X reply bot', 'Not included', 'Replies to your posts while the bot is on', 'Not included']);
  const table = '<table class="table"><thead><tr><th></th><th>Starter</th><th class="pro">Pro</th><th>Credits</th></tr></thead><tbody>'
    + rows.map(row => '<tr><th>' + esc(row[0]) + '</th><td>' + esc(row[1]) + '</td><td class="pro">' + esc(row[2]) + '</td><td>' + esc(row[3]) + '</td></tr>').join('')
    + '</tbody></table>';
  const accordions = '<div class="mobile-compare">'
    + '<details class="f"><summary>Starter</summary><p>3 health checks each day. Deep scans, charts and workspace tools are not included. A receipt for every number. No payment.</p></details>'
    + '<details class="f" open><summary>Pro</summary><p>Health checks, deep scans, charts and workspace tools are included with the pass. A receipt for every number. 30 or 365 days, one-time, does not renew. Pay with SOL or USDC.</p></details>'
    + '<details class="f"><summary>Credits</summary><p>1 credit each health check after the first 3. 1 credit per successful chain for deep scans. Charts unlocked with any credit pack. Workspace tools are not included. Credits do not expire. Pay with SOL or USDC.</p></details>'
    + '</div>';
  const chips = '<div class="chips"><span class="chip">Solana mainnet</span>'
    + '<span class="chip"><span>USDC mint <span class="mono" title="' + USDC_MINT + '">' + esc(shortAddress(USDC_MINT)) + '</span></span><button type="button" data-copy="' + USDC_MINT + '">Copy</button></span>'
    + (receiving ? '<span class="chip"><span>Receiving address <span class="mono" title="' + esc(receiving) + '">' + esc(shortAddress(receiving)) + '</span></span><button type="button" data-copy="' + esc(receiving) + '">Copy</button></span>' : '')
    + '</div>';
  const xmoney = rails.includes('X_MONEY') ? '<p class="plan__note">Pay with X Money is not taking payments yet.</p>' : '';
  const boot = JSON.stringify({
    solPrice: Number.isFinite(model.solPrice) ? model.solPrice : null,
    receiving,
    rails: live,
    order: model.order || null,
    previewState: open ? state : '',
  }).replace(/</g, '\\u003c');
  const show = part => 'for-' + part;
  return '<div id="pricing-root">'
    + '<script type="application/json" id="pricing-boot">' + boot + '</script>'
    + '<div class="hero"><span class="eyebrow">Pricing</span><h1>' + esc(PRICING_HERO) + '</h1>'
    + '<div class="hero-meta"><span><i class="dot" aria-hidden="true"></i>' + esc(payWith) + '</span><span><i class="dot" aria-hidden="true"></i>One-time payments, no auto-renew</span></div></div>'
    + (model.resume ? '<p role="status"><button id="resume-wallet" type="button" class="btn">Sign in with wallet</button> or <a href="/account" target="_blank" rel="noopener">use another sign-in option</a> to reopen this order.</p>' : '')
    + '<div class="plans">'
    + '<article class="plan"><div class="plan__head"><h2 class="plan__name">Starter</h2></div><div class="price"><b>$0</b><span>every day</span></div>'
    + '<p class="plan__lead">' + esc(FREE_LINE) + '</p><p class="plan__note">No payment needed.</p><div class="divider"></div><ul class="feat">'
    + on('3 health checks each day') + on('A receipt for every number') + off('Deep scans', 'Not included') + off('Charts and workspace tools', 'Not included')
    + '</ul><div class="plan__cta"><a class="btn btn--block" href="/">Start checking</a></div></article>'
    + '<article class="plan plan--pro"><div class="plan__head"><h2 class="plan__name">Pro</h2><span class="pill">Most popular</span></div>'
    + '<div class="price"><b id="pro-price">$' + month.usd + '</b><span id="pro-unit">for ' + month.length + '</span></div>'
    + '<p class="plan__lead">' + esc(PRO_LEAD) + '</p><p class="plan__note" id="pro-note">' + esc(PRO_NOTE) + '</p>'
    + '<div class="seg" role="radiogroup" aria-label="Pass length" id="term">'
    + '<button type="button" role="radio" aria-checked="true" aria-pressed="true" data-term="30" data-plan="pro-30" data-usd="' + month.usd + '">30 days</button>'
    + '<button type="button" role="radio" aria-checked="false" aria-pressed="false" data-term="365" data-plan="pro-365" data-usd="' + year.usd + '">365 days <span class="save">Save $' + ANNUAL_SAVE_USD + '</span></button></div>'
    + '<div class="divider"></div><ul class="feat">' + PRO_FEATURES.map(item => on(esc(item))).join('') + '</ul>'
    + '<div class="plan__cta"><button type="button" class="btn btn--brand btn--block" id="pro-cta" data-open="pro">Pay $' + month.usd + '</button><p class="fine">' + esc(FINAL_SALE) + '</p></div></article>'
    + '<article class="plan"><div class="plan__head"><h2 class="plan__name">Credits</h2></div>'
    + '<div class="price"><b id="cr-price">$' + selected.usd + '</b><span id="cr-unit">for ' + selected.credits + ' credits</span></div>'
    + '<p class="plan__lead">' + esc(CREDIT_LEAD) + '</p><p class="plan__note">' + esc(CREDIT_NOTE) + '</p>'
    + '<div class="packs" role="radiogroup" aria-label="Credit pack" id="packs">' + packs.map(packLine).join('') + '</div>'
    + '<div class="divider"></div><ul class="feat">' + CREDIT_FEATURES.map(([title, note]) => on(esc(title) + '<small>' + esc(note) + '</small>')).join('') + '</ul>'
    + '<div class="plan__cta"><button type="button" class="btn btn--block" id="cr-cta" data-open="credits">Pay $' + selected.usd + '</button><p class="fine">' + esc(FINAL_SALE) + '</p></div>'
    + xmoney + '</article></div>'
    + '<div class="trust" role="list">'
    + '<div role="listitem"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h10v18l-2.5-1.6L12 21l-2.5-1.6L7 21z"/><path d="M10 8h4M10 12h4"/></svg><p><b>On-chain receipt</b><span>Every finalized payment gets a public receipt.</span></p></div>'
    + '<div role="listitem"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4h-4"/><path d="M4 4l16 16"/></svg><p><b>No auto-renew</b><span>One-time payment. Pro never renews by itself.</span></p></div>'
    + '<div role="listitem"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.2 7.6-8 9-4.8-1.4-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg><p><b>Secure Solana payment</b><span>Solana mainnet, USDC or SOL, settled to foundra\'s wallet.</span></p></div>'
    + '<div role="listitem"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg><p><b>Server never signs</b><span>You approve in your wallet; we never see a wallet secret.</span></p></div>'
    + '</div>'
    + '<section class="s" aria-labelledby="cmp"><h2 id="cmp">Compare Starter, Pro and credits</h2>' + table + accordions + '</section>'
    + '<section class="s faq-grid"><div><h2>How payment works</h2><ol class="how"><li>Pick a plan.</li><li>Review the payment, then approve it in your wallet.</li><li>We match the finalized transaction and grant it once.</li></ol>' + chips + '</div>'
    + '<div><h2>FAQ</h2>'
    + '<details class="f"><summary>What counts as a health check?</summary><p>A health check is one wallet health read or one mint health read. The first 3 each day are included. After that, 1 credit pays for 1 health check. A Pro pass covers those checks while it is active. A ranked report still uses 1 credit per successful chain when you do not have a Pro pass. Credits do not expire.</p></details>'
    + '<details class="f"><summary>How do I pay?</summary><p>Sign in with X or a wallet when you press Pay. The price is set on the server. For connected wallets, we check the transaction with a Solana RPC provider before you sign. Your wallet signs the payment. We submit the signed transaction to Solana unless your wallet sends it directly. We check the finalized receipt before granting access.</p></details>'
    + '<details class="f"><summary>Does Pro renew?</summary><p>' + esc(ONE_TIME) + ' Buying Pro again adds days to the pass.</p></details>'
    + '<details class="f"><summary>Where does the money go?</summary><p>Payments go to foundra\'s receiving wallet on Solana mainnet.</p></details>'
    + '<details class="f"><summary>What if a payment is stuck?</summary><p>Reopen the same checkout link and check your payment. If your wallet was interrupted, check its activity before starting another payment. A matching payment is granted once.</p></details>'
    + '</div></section>'
    + '<div class="legal" id="receipts"><span>' + esc(FINAL_SALE) + ' By paying you agree to the <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></span>'
    + '<span>Not investment advice. A reading shows what was checked, and what was not.</span></div>'
    + '<div class="scrim' + (open ? ' open' : '') + '" id="scrim" role="dialog" aria-modal="true" aria-labelledby="co-title">'
    + '<div class="sheet" id="sheet" data-s="' + state + '"><div class="grab" aria-hidden="true"></div>'
    + '<div class="sheet__bar"><h3 id="co-title">Checkout</h3><button class="x" type="button" id="close" aria-label="Close checkout">×</button></div>'
    + '<div class="steps" id="steps"><i data-k="choose" class="' + stepClass(state, 'choose') + '">Choose</i><hr><i data-k="pay" class="' + stepClass(state, 'pay') + '">Pay</i><hr><i data-k="done" class="' + stepClass(state, 'done') + '">Confirmed</i></div>'
    + '<div class="sheet__body"><div class="l">'
    + '<div class="sum"><div><b id="sum-name">Pro · 30 days</b><small id="sum-note">The pass ends 30 days after it starts, or 30 days after the current end if you already have one.</small></div><div class="t" id="sum-total">$9</div></div>'
    + '<div id="tok-wrap"><div class="lbl-row"><p class="lbl">Pay with</p><button type="button" class="btn btn--sm" id="change">Change</button></div><div class="tok" id="tok" role="radiogroup" aria-label="Pay with">'
    + '<button type="button" role="radio" aria-checked="true" aria-pressed="true" data-rail="usdc"><b>USDC</b><span id="tok-usdc">9.00 USDC</span></button>'
    + (solReady ? '<button type="button" role="radio" aria-checked="false" aria-pressed="false" data-rail="sol"><b>SOL</b><span id="tok-sol"></span></button>' : '')
    + '</div></div>'
    + '<div class="quote" id="quote">'
    + '<div class="row"><span id="q-label">You send</span><b id="q-amt">9.00 USDC</b></div>'
    + '<div class="row" id="q-rate" hidden><span>Rate</span><b id="q-rate-v"></b></div>'
    + '<div class="row" id="q-hold-row" hidden><span id="q-hold-l">' + esc(QUOTE_HOLD) + '</span><b id="q-hold" aria-live="off">10:00</b></div>'
    + '<div class="bar" id="q-bar" hidden><i></i></div>'
    + '<a id="q-src" hidden href="' + COINGECKO_PRICE_HREF + '">' + esc(COINGECKO_PRICE_CREDIT) + '</a>'
    + '<p id="q-live" class="pot-sr" aria-live="polite"></p></div>'
    + '<div class="rcpt ' + show('confirmed') + '" id="rcpt"><div class="row"><span>Plan</span><b id="r-plan"></b></div><div class="row"><span>Paid</span><b id="r-paid"></b></div><div class="row"><span id="r-extra-l">Pass ends</span><b id="r-extra"></b></div><div class="row"><span>Receipt</span><b id="r-receipt" class="mono"></b></div></div>'
    + '</div><div class="r">'
    + '<div class="status ' + show('idle') + '" role="status"><div><b id="idle-title">You approve in your wallet</b> <span id="idle-copy">Get a quote, approve it in your Solana wallet, and we grant it once the transaction is final. We never see a wallet secret.</span> <a id="idle-sign" href="/account" hidden>More sign-in options</a></div></div>'
    + '<div class="status ' + show('quote') + '" role="status"><div><b id="quote-title">Review before paying</b> <span id="quote-copy">Check the amount, recipient and fee before signing.</span></div></div>'
    + '<div class="status ' + show('awaiting') + '" role="status"><span class="spin" aria-hidden="true"></span><div><b id="await-title">Payment submitted. Waiting for Solana to finalize.</b> <span id="await-copy">You can reopen this checkout link to check again.</span> <button type="button" class="btn btn--sm" id="await-wallet" hidden>Sign in with wallet</button> <a id="await-sign" href="/account" target="_blank" rel="noopener" hidden>More sign-in options</a></div></div>'
    + '<div class="status ok ' + show('confirmed') + '" role="status"><div><b>Payment finalized</b> <span id="confirmed-copy">' + esc(PASS_CONFIRMED) + '</span> The receipt is public on Solana.</div></div>'
    + '<div class="status warn ' + show('expired') + '" role="status"><div><b>This quote expired</b> A SOL quote is held for 10 minutes. Start again to get a new one. A matching payment is granted once.</div></div>'
    + '<div class="status err ' + show('error') + '" role="alert"><div><b>We could not read the payment</b> Check again after Solana finalizes it. A matching payment is granted once.</div></div>'
    + '<div class="act">'
    + '<button type="button" class="btn btn--brand btn--block" id="main-btn">Get quote</button>'
    + '</div></div></div>'
    + '<div class="sheet__legal"><span>' + esc(FINAL_SALE) + ' By paying you agree to the <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></span><span>You approve in your wallet; we never see a wallet secret.</span></div>'
    + '</div></div></div>';
}
