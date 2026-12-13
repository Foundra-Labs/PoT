import { FREE_LINE, PRICING_PLANS } from './pricing.mjs';
import { promoPerDay } from './promo-scans.mjs';
import { accountHeading, signedInWith } from './account-me.mjs';
import { xLoginMessage } from './x-auth.mjs';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

const I = {
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M19 7V5a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h14a1 1 0 0 1 1 1v3"/><path d="M3 6v12a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-3"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>',
  receipt: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>',
  link: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  key: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9"/></svg>',
  user: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  help: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7"/></svg>',
  out: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>',
  ext: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17 17 7M8 7h9v9"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3 4 6v6c0 4.5 3.2 8 8 9 4.8-1 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
  chev: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>',
};

function short(address) {
  return address && address.length > 8 ? address.slice(0, 4) + '…' + address.slice(-4) : address || '';
}

function money(usd) {
  return Number.isSafeInteger(usd) ? '$' + usd.toFixed(2) : '';
}

function when(iso, mode) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const text = new Intl.DateTimeFormat('en-US', mode === 'date'
    ? { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }
    : { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }).format(date);
  return '<time data-local="' + mode + '" datetime="' + esc(iso) + '">' + esc(text) + '</time>';
}

function avatar(me, large) {
  const photo = me?.identities?.x?.avatar;
  const letter = (accountHeading(me) || 'A').replace('@', '').slice(0, 1).toUpperCase();
  if (photo) return '<img class="av' + (large ? ' av--lg' : '') + '" src="' + esc(photo) + '" alt="" width="' + (large ? 64 : 28) + '" height="' + (large ? 64 : 28) + '">';
  return '<span class="av' + (large ? ' av--lg' : '') + '" aria-hidden="true">' + esc(letter) + '</span>';
}

function item(href, icon, label) {
  return '<a role="menuitem" href="' + href + '">' + icon + esc(label) + '</a>';
}

export function accountMenuHtml(me, options = {}) {
  const open = options.open === true;
  const here = options.current === true;
  const signed = me?.signedIn === true;
  const admin = signed && me.admin === true;
  const pro = signed && me.plan?.tier === 'Pro';
  const tag = signed ? '<span class="tag' + (admin || pro ? ' tag--pro' : '') + '">' + (admin ? 'Admin' : pro ? 'Pro' : 'Starter') + '</span>' : '';
  const button = signed
    ? '<button type="button" class="acct-btn" data-acct-btn aria-haspopup="menu" aria-expanded="' + (open ? 'true' : 'false') + '"' + (here ? ' aria-current="page"' : '') + '>' + avatar(me, false) + tag + I.chev + '</button>'
    : '<button type="button" class="acct-btn acct-btn--out" data-acct-btn aria-haspopup="menu" aria-expanded="' + (open ? 'true' : 'false') + '"' + (here ? ' aria-current="page"' : '') + '>Sign in</button>';
  const credits = signed && me.credits && Number.isSafeInteger(me.credits.balance)
    ? '<div><span>Credits</span><b>' + me.credits.balance + '</b></div>' : '';
  const checks = signed && me.freeChecks
    ? '<div><span>Checks today</span><b>' + me.freeChecks.left + ' of ' + me.freeChecks.limit + ' left</b></div>' : '';
  const planStat = !signed ? '' : '<div><span>Access</span><b>' + (admin ? 'Pro workspace' : pro ? 'Pro · ' + me.plan.daysLeft + ' days left' : 'Starter') + '</b></div>';
  const cta = admin
    ? '<a class="btn btn--brand" role="menuitem" href="/?view=home">Open Pro workspace</a><a class="btn" role="menuitem" href="/admin">Admin panel</a>'
    : pro
    ? '<a class="btn btn--brand" role="menuitem" href="/pricing">Buy credits</a><a class="btn" role="menuitem" href="/pricing">Extend Pro</a>'
    : '<a class="btn btn--brand" role="menuitem" href="/pricing">Buy credits</a><a class="btn" role="menuitem" href="/pricing">Get Pro</a>';
  const panel = signed
    ? '<div class="menu__id">' + avatar(me, false) + '<div><b>' + esc(accountHeading(me)) + '</b><small>' + esc(signedInWith(me) || 'Signed in') + '</small></div>' + tag + '</div>'
      + '<div class="menu__stats">' + planStat + credits + checks + '</div>'
      + '<div class="cta">' + cta + '</div><hr>'
      + item('/account', I.user, 'Account overview')
      + item('/account#purchases', I.receipt, 'Purchases and receipts')
      + item('/account#connected', I.link, 'Connected accounts')
      + item('/support', I.help, 'Support')
      + '<hr><form method="post" action="/api/auth/x/logout"><button class="row" type="submit" role="menuitem">' + I.out + 'Sign out</button></form>'
    : '<div class="menu__id"><span class="av" aria-hidden="true">' + I.user + '</span><div><b>You\'re signed out</b><small>Sign in to see your plan and credits</small></div></div>'
      + '<div class="menu__in"><a class="btn btn--x btn--lg" role="menuitem" href="/api/auth/x">' + I.x + 'Sign in with X</a>'
      + '<button type="button" class="btn btn--lg" role="menuitem" aria-haspopup="dialog" data-wallet-sign="phantom">' + I.wallet + 'Sign in with Phantom</button>'
      + '<p class="status err" data-wallet-error role="alert" hidden></p></div><hr>'
      + item('/pricing', I.bolt, 'Pricing')
      + item('/support', I.help, 'Support');
  return '<div class="acct" data-acct>' + button
    + '<div class="menu' + (open ? ' open' : '') + '" data-acct-panel role="menu" aria-label="Account"' + (open ? '' : ' hidden') + '>' + panel + '</div></div>';
}

function planCard(me, perDay, proUsd) {
  if (me.admin === true) {
    return '<article class="card card--pro"><div class="card__head"><h2 class="card__name">Pro workspace</h2><span class="tag tag--ok">Admin access</span></div>'
      + '<p class="sub">Your verified admin wallet unlocks the full workspace and scanners.</p>'
      + '<div class="actions"><a class="btn btn--brand" href="/?view=home">Open Pro workspace</a><a class="btn" href="/scanner">Open Scanner</a><a class="btn" href="/admin">Admin panel</a></div></article>';
  }
  const plan = me.plan || {};
  const ended = plan.passEndsAt && plan.daysLeft === 0 && Date.parse(plan.passEndsAt) <= Date.now();
  if (plan.tier === 'Pro') {
    const width = plan.totalDays > 0 ? Math.max(0, Math.min(100, Math.round(plan.daysLeft / plan.totalDays * 100))) : 0;
    const stacked = plan.stackedPasses > 1 ? '<span>' + plan.stackedPasses + ' passes stacked</span>' : '';
    return '<article class="card card--pro"><div class="card__head"><h2 class="card__name">Pro pass</h2><span class="tag tag--ok">Active</span></div>'
      + '<div class="stat"><b>' + plan.daysLeft + '</b><span>days left</span></div>'
      + '<p class="sub">Ends ' + when(plan.passEndsAt, 'time') + '</p>'
      + '<div class="bar" role="progressbar" aria-valuenow="' + plan.daysLeft + '" aria-valuemin="0" aria-valuemax="' + plan.totalDays + '" aria-label="Pro days left"><i style="width:' + width + '%"></i></div>'
      + '<div class="barlbl"><span>' + plan.daysLeft + ' of ' + plan.totalDays + ' days left</span>' + stacked + '</div>'
      + '<div class="actions"><a class="btn btn--brand" href="/pricing">Extend Pro</a></div>'
      + '<p class="sub sub--3">Buying again adds days. Pro does not renew by itself.</p></article>';
  }
  if (ended) {
    return '<article class="card"><div class="card__head"><h2 class="card__name">Pro pass</h2><span class="tag">Expired ' + when(plan.passEndsAt, 'date') + '</span></div>'
      + '<div class="stat"><b>0</b><span>days left</span></div>'
      + '<div class="actions"><a class="btn btn--brand" href="/pricing">Renew Pro</a></div></article>';
  }
  return '<article class="card"><div class="card__head"><h2 class="card__name">Starter plan</h2><span class="tag">Current</span></div>'
    + '<div class="stat"><b>' + perDay + '</b><span>health checks a day</span></div>'
    + '<p class="sub">Pro covers every health check and unlocks deep scans, charts and workspace tools.</p>'
    + '<div class="actions"><a class="btn btn--brand" href="/pricing">Get Pro · $' + proUsd + '</a></div>'
    + '<p class="sub sub--3">30 days, one-time payment. No auto-renew.</p></article>';
}

function creditsCard(me, perDay) {
  if (!me.credits || !Number.isSafeInteger(me.credits.balance)) {
    return '<article class="card"><div class="card__head"><h2 class="card__name">Credits</h2></div><p class="sub" role="status">The credit balance could not be read. Try again.</p></article>';
  }
  const note = me.plan?.tier === 'Pro'
    ? 'Pro covers your checks while it is active, so credits stay put.'
    : 'Credits are spent only after your ' + perDay + ' checks.';
  return '<article class="card"><div class="card__head"><h2 class="card__name">Credits</h2></div>'
    + '<div class="stat"><b>' + me.credits.balance + '</b><span>credits</span></div>'
    + '<p class="sub">1 credit is 1 health check after the first ' + perDay + ' a day. Credits do not expire.</p>'
    + '<div class="actions"><a class="btn" href="/pricing">Buy more</a></div>'
    + '<p class="sub sub--3">' + note + '</p></article>';
}

function checksCard(me) {
  if (me.plan?.tier === 'Pro' || me.admin === true) {
    return '<article class="card"><div class="card__head"><h2 class="card__name">Checks today</h2></div>'
      + '<p class="sub">Pro covers your health checks.</p></article>';
  }
  const checks = me.freeChecks;
  if (!checks) return '';
  const parts = [];
  for (let i = 0; i < checks.limit; i += 1) parts.push('<i' + (i < checks.left ? ' class="on"' : '') + '></i>');
  const used = Math.max(0, checks.limit - checks.left);
  return '<article class="card"><div class="card__head"><h2 class="card__name">Checks today</h2></div>'
    + '<div class="stat"><b>' + checks.left + '</b><span>of ' + checks.limit + ' left</span></div>'
    + '<div class="bar bar--seg" style="grid-template-columns:repeat(' + checks.limit + ',1fr)" role="img" aria-label="' + checks.left + ' of ' + checks.limit + ' checks left">' + parts.join('') + '</div>'
    + '<div class="barlbl"><span>' + used + ' used</span><span>Resets at 00:00 UTC</span></div>'
    + '<p class="sub sub--3">' + esc(FREE_LINE) + '</p></article>';
}

function identityRows(me) {
  const rows = [];
  const x = me.identities?.x;
  if (x) {
    rows.push('<div class="row"><span class="ico">' + I.x + '</span><div class="txt"><b>@' + esc(x.handle) + '</b><small><span class="tag tag--ok">Connected</span><span>X</span></small></div></div>');
  }
  for (const wallet of me.identities?.wallets || []) {
    rows.push('<div class="row"><span class="ico">' + I.wallet + '</span><div class="txt"><b class="mono">' + esc(short(wallet.address)) + '</b><small><span class="tag tag--ok">' + (wallet.signedIn ? 'Signed in' : 'Connected') + '</span><span>Wallet</span></small></div><div class="end"><button type="button" class="copy" data-copy="' + esc(wallet.address) + '" aria-label="Copy wallet address">Copy</button></div></div>');
  }
  if (!x) rows.push('<a class="btn" href="/api/auth/x">' + I.x + 'Connect X</a>');
  if ((me.identities?.wallets || []).length < 6) rows.push('<button type="button" class="btn" aria-haspopup="dialog" data-wallet-link data-wallet-purpose="link"'
    + (x?.handle ? ' data-x-handoff' : '') + '>Connect wallet</button>');
  return rows.join('');
}

function receiptRow(row) {
  const sub = row.plan.startsWith('credits')
    ? 'Added to balance'
    : (row.ended ? 'Ended ' : 'Now ends ') + when(row.passEnds, 'date');
  const paid = money(row.usd);
  const pill = '<a class="rcpt" href="' + esc(row.href) + '" rel="noopener" target="_blank">' + esc(short(row.signature)) + ' ' + I.ext + '</a>';
  const wide = '<a class="rcpt" href="' + esc(row.href) + '" rel="noopener" target="_blank">View on Solscan · ' + esc(short(row.signature)) + ' ' + I.ext + '</a>';
  return {
    desk: '<tr><td>' + when(row.at, 'time') + '</td><td><b>' + esc(row.label) + '</b><small>' + sub + '</small></td><td class="num"><b>' + paid + '</b><small>' + esc(row.amount) + '</small></td><td>' + pill + '</td></tr>',
    phone: '<div class="hcard"><div class="top2"><div><b>' + esc(row.label) + '</b><br><small>' + when(row.at, 'time') + '</small></div><div class="num"><b>' + paid + '</b><br><small>' + esc(row.amount) + '</small></div></div>' + wide + '</div>',
  };
}

function history(me) {
  const rows = (me.receipts || []).map(receiptRow);
  if (!rows.length) {
    return '<section class="card" id="purchases"><div class="card__head"><h2 class="card__name">Purchases and receipts</h2></div><p class="sub">No purchases yet.</p><div class="actions"><a class="btn btn--brand" href="/pricing">See pricing</a></div></section>';
  }
  return '<section class="card" id="purchases"><div class="card__head"><h2 class="card__name">Purchases and receipts</h2><a class="linkbtn" href="/pricing">Buy more</a></div>'
    + '<table class="hist"><thead><tr><th>Date</th><th>Item</th><th class="num">Paid</th><th>Receipt</th></tr></thead><tbody>' + rows.map(row => row.desk).join('') + '</tbody></table>'
    + '<div class="hist-cards">' + rows.map(row => row.phone).join('') + '</div>'
    + '<p class="note">' + I.receipt + '<span>Receipts come from finalized Solana payments. All sales are final. See <a href="/terms">Terms</a>.</span></p></section>';
}

function botCard(me) {
  if (!me.bot) return '';
  const on = me.bot.optedIn === true;
  const replies = Number.isSafeInteger(me.bot.replies) ? me.bot.replies : 0;
  const line = on ? 'On. ' + replies + ' 🔎 ' + (replies === 1 ? 'reply' : 'replies') + ' left.' : 'Off.';
  return '<section class="card bot" id="bot"><div><h2 class="card__name">Reply to my X posts with 🔎</h2><p class="sub sub--3">' + line + '</p></div>'
    + '<form method="post" action="/api/account/x-reply"><button class="switch' + (on ? ' on' : '') + '" type="submit" name="on" value="' + (on ? '0' : '1') + '" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="Reply to my X posts"></button></form></section>';
}

function linkError(message) {
  const text = message ? esc(message) : '';
  return '<p class="link-error" id="link-error" role="alert"' + (message ? '' : ' hidden') + '><span class="link-error__label">Error</span><span data-error-text>' + text + '</span></p>';
}

function linkConfirm(handle) {
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle || '')) return '';
  return '<button type="button" class="btn link-confirm" aria-haspopup="dialog" data-link-confirm>Link this wallet to @' + esc(handle) + '?</button>';
}

function signedIn(me, perDay, proUsd, xError, linkHandle) {
  const since = me.account?.createdAt ? '<span>Member since ' + when(me.account.createdAt, 'date') + '</span>' : '';
  const withLine = signedInWith(me);
  const tier = me.admin === true ? 'Admin' : me.plan?.tier === 'Pro' ? 'Pro' : 'Starter';
  return '<section aria-labelledby="h-in"><div class="ahero"><div class="ident">' + avatar(me, true)
    + '<div class="grow"><h1 id="h-in">' + esc(accountHeading(me)) + '</h1><div class="meta"><span class="tag' + (tier !== 'Starter' ? ' tag--pro' : '') + '">' + tier + '</span>'
    + (withLine ? '<span>' + esc(withLine) + '</span>' : '') + since + '</div></div>'
    + '<form method="post" action="/api/auth/x/logout"><button class="btn btn--sm" type="submit">' + I.out + 'Sign out</button></form></div></div>'
    + '<div class="overview">' + planCard(me, perDay, proUsd) + creditsCard(me, perDay) + checksCard(me) + '</div>'
    + '<div class="cols"><div class="stack"><section class="card" id="connected"><h2 class="card__name">Connected accounts</h2>'
    + (me.identities?.x && (me.identities?.wallets || []).length ? '<p class="sub sub--3">Sign in with either one. Your plan, credits and receipts are the same.</p>' : '') + '<div class="rows">' + identityRows(me) + '</div>'
    + '<div class="stack" data-wallet-picker hidden></div>'
    + linkConfirm(linkHandle)
    + '<div class="stack" data-link-ask hidden><p data-link-ask-text></p><button type="button" class="btn" data-link-yes>Approve again</button><button type="button" class="btn" data-link-no>Cancel</button></div>'
    + '<p class="sub">Linking stores your X handle and wallet address with your account.</p>'
    + linkError(xError) + '</section>'
    + botCard(me) + '</div>' + history(me) + '</div></section>';
}

function signedOut(xError, linkHandle) {
  const alert = linkError(xError);
  return '<section aria-labelledby="h-out"><div class="ahero"><span class="eyebrow">Account</span><h1 id="h-out">See your plan and credits.</h1>'
    + '<p class="lead">Sign in with X or a Solana wallet to track your Pro pass, your credit balance and every receipt.</p></div>'
    + '<div class="signin"><div class="card card--pro"><h2 class="card__name">Sign in</h2><p class="sub sub--3">Use the X account or wallet you paid with.</p>'
    + alert
    + '<div class="big"><a class="btn btn--x btn--lg" href="/api/auth/x">' + I.x + 'Continue with X<span class="go">' + I.ext + '</span></a></div>'
    + '<p class="or">or</p>'
    + '<button type="button" class="btn btn--brand btn--lg" aria-haspopup="dialog" data-wallet-sign="phantom">' + I.wallet + 'Continue with Phantom</button>'
    + '<button type="button" class="linkbtn wallet-more" aria-haspopup="dialog" data-wallet-sign="choose">Use another Solana wallet (Solflare, Backpack, Jupiter, Coinbase)</button>'
    + linkConfirm(linkHandle)
    + '<p class="note">' + I.shield + '<span>Signing a message moves no funds. We never ask for your seed phrase or private key.</span></p></div>'
    + '<div class="card"><h2 class="card__name">Why sign in</h2><ul class="points">'
    + '<li>' + I.bolt + '<div><b>Pro days and credits, always in view</b><span>See exactly when your pass ends and how many credits are left.</span></div></li>'
    + '<li>' + I.receipt + '<div><b>Every payment has a receipt</b><span>Each purchase links to its transaction on Solscan.</span></div></li>'
    + '<li>' + I.link + '<div><b>Sign in with X or a wallet</b><span>Link a wallet to the X account you use for replies. Purchases stay on that account.</span></div></li>'
    + '<li>' + I.key + '<div><b>Sessions last 24 hours</b><span>Cookie is HttpOnly and Secure. Sign out any time.</span></div></li>'
    + '</ul></div></div></section>';
}

export function accountPageHtml(me, options = {}) {
  const notice = xLoginMessage(options.xError);
  const perDay = promoPerDay(options.env);
  const proUsd = PRICING_PLANS['pro-30'].usd;
  const linkHandle = typeof options.linkHandle === 'string' ? options.linkHandle : '';
  return '<div class="pot-acct" id="account">' + (me?.signedIn ? signedIn(me, perDay, proUsd, notice, linkHandle) : signedOut(notice, linkHandle)) + '</div>';
}
