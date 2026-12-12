import type { ReactNode } from 'react';
import { COINGECKO_PRICE_CREDIT, COINGECKO_PRICE_HREF, FINAL_SALE, ONE_TIME, PRICING_PLANS } from '@/lib/proof/pricing.mjs';
import { X_BOT_USER_DAILY_CAP, X_REPLY_FREE_CREDITS, X_REPLY_PRO_CREDITS } from '@/lib/proof/x-reply-bot.mjs';

const updated = 'Last updated Dec 6, 2026';

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return <article className="pot-legal">
    <header>
      <h1>{title}</h1>
      <p>{updated}</p>
      <p>Foundra Labs LLC, a Wyoming limited liability company. Contact <a href="mailto:info@foundralabs.com">info@foundralabs.com</a>.</p>
    </header>
    {children}
  </article>;
}

export function TermsBody() {
  const month = PRICING_PLANS['pro-30'];
  const year = PRICING_PLANS['pro-365'];
  const packs = [PRICING_PLANS['credits-20'], PRICING_PLANS['credits-60'], PRICING_PLANS['credits-200']];
  return <Frame title="Terms of Service">
    <section>
      <h2>What this is</h2>
      <p>Proof of Touch is an informational tool. It is not financial advice, investment advice, or a recommendation to buy or sell anything. Verdicts can be wrong. A reading shows what was checked, and what was not. You decide what to do with it.</p>
    </section>
    <section>
      <h2>Data from other services</h2>
      <p>Figures come from third parties. Market data includes the <a href={COINGECKO_PRICE_HREF}>{COINGECKO_PRICE_CREDIT}</a>. Chain facts come from Solana RPC providers. Those sources can be delayed, incomplete, or wrong. We do not guarantee that a number, a verdict, or a receipt is accurate or current.</p>
    </section>
    <section>
      <h2>Acceptable use</h2>
      <p>Do not abuse the service. Do not scrape it past the limits we publish. Do not try to evade a rate limit, including by rotating addresses or accounts to reset a cap. We may refuse or stop access when a limit is hit or when use looks abusive.</p>
    </section>
    <section>
      <h2>Paid plans</h2>
      <p>{month.name} is ${month.usd} for {month.length}. {year.name} is ${year.usd} for {year.length}. {ONE_TIME} Buying {month.name} again adds days to the current pass.</p>
      <p>Credit packs are one-time: {packs.map(plan => plan.name + ' for $' + plan.usd).join(', ')}. One credit pays for one health check after the daily checks, or for one successful chain on a ranked report when you do not have a {month.name} pass. Credits do not expire. The first 3 health checks each UTC day are included.</p>
      <p>If a paid health check does not finish, that credit is put back. A finished check is not refunded as a credit.</p>
    </section>
    <section>
      <h2>Payments</h2>
      <p>You pay in USDC or SOL on Solana. You approve the transfer in your wallet. We never see a wallet secret. The price is set on the server. A SOL quote is held for 10 minutes. On-chain payments are irreversible. {FINAL_SALE} There are no refunds except where the law requires one.</p>
      <p>We may change prices or features. A change does not alter a pass or a credit pack you already paid for.</p>
    </section>
    <section>
      <h2>X reply bot</h2>
      <p>The X reply bot is an automated account. It replies only when you turn it on for your linked X account. An account without Pro can receive {X_REPLY_FREE_CREDITS} reply. A {month.name} account can receive {X_REPLY_PRO_CREDITS}. The usual cap is {X_BOT_USER_DAILY_CAP} replies in a day. Replies do not include web addresses. You can turn replies off. Do not use the bot to harass anyone or to get around a limit.</p>
    </section>
    <section>
      <h2>No warranty</h2>
      <p>The service is provided as is and as available. We disclaim warranties of accuracy, fitness for a particular purpose, and uninterrupted access, to the fullest extent the law allows.</p>
    </section>
    <section>
      <h2>Liability</h2>
      <p>To the fullest extent the law allows, Foundra Labs LLC is not liable for lost profits, lost data, or indirect damages arising from the service or from a payment. Our total liability for a claim is limited to the amount you paid us for the plan or credit pack that claim is about, or ten dollars if you paid nothing. Some places do not allow these limits. In those places, the limit is the smallest one the law allows.</p>
    </section>
    <section>
      <h2>Stopping access</h2>
      <p>You may stop using the service at any time. We may suspend or end access if you break these terms, abuse the service, or if we stop offering it. Ending access does not undo an on-chain payment.</p>
    </section>
    <section>
      <h2>Changes</h2>
      <p>We may change these terms. The date at the top is the latest version. If you keep using the service after that date, the new terms apply. A change does not rewrite a payment you already made.</p>
    </section>
    <section>
      <h2>Law</h2>
      <p>These terms are governed by the laws of Wyoming, without regard to conflict-of-law rules. Courts in Wyoming are the venue for a dispute, except where the law says otherwise.</p>
    </section>
  </Frame>;
}

export function PrivacyBody() {
  return <Frame title="Privacy Policy">
    <section>
      <h2>X sign-in</h2>
      <p>If you sign in with X, we ask X for the account id, the handle, and the profile image address. We do not receive your X password. The access credential from X is used once to read that profile and is not saved. The reply bot keeps its own refresh credential, and that credential is encrypted before it is stored. Your sign-in is not that credential.</p>
      <p>The session record stores the X id, the handle, the account id, when you signed in, when the session ends, the site origin, and the profile image address when X sent one. The session cookie holds a random value. We store a hash of that value, not the value itself, as the record key.</p>
    </section>
    <section>
      <h2>Wallets</h2>
      <p>We store public wallet addresses you connect or type in. We never ask for a seed phrase or a private key. Wallet sign-in stores the public address and a short-lived nonce. An account record can hold those public addresses, an optional display name, and a linked X id and handle.</p>
    </section>
    <section>
      <h2>Payments</h2>
      <p>A payment order stores the plan, the amount, the rail (USDC or SOL), the receiving address, your public wallet address, the payment reference, and the quote time. When a payment is granted, we keep the transaction signature, the plan, the amount, and the time, and we remove the waiting order. The same signature cannot grant a second order.</p>
    </section>
    <section>
      <h2>Daily checks and credits</h2>
      <p>The daily health checks keep a count for the current UTC day: a total, a count per hashed visitor address, and a count per public wallet. After those checks, a health check spends one credit, or is covered by an active Pro pass. If that paid check does not finish, the credit is put back. Credit and pass records stay on the account.</p>
    </section>
    <section>
      <h2>IP addresses</h2>
      <p>Rate limits use the client address Cloudflare sends. We do not store that address in the rate-limit record. We store a salted SHA-256 hash of a normalized form: the IPv4 address, or the first half of an IPv6 address. The counter resets when its window ends (about a minute, or a UTC day, depending on the limit).</p>
      <p>The daily-check counter stores that same salted SHA-256 hash, with the public wallet address, for the current UTC day. It does not store the raw client address. A record from before this change drops any raw addresses the next time it is written, and that day's per-address counts start again. The day's total and wallet counts stay. The next UTC day replaces the record.</p>
    </section>
    <section>
      <h2>Logs</h2>
      <p>Sign-in failures write a short code, such as a failed profile read. Those lines do not include the X access credential, a password, or a wallet secret. Other operational logs record that a source failed or that a health check was degraded. They are basic service logs, not a profile of you.</p>
    </section>
    <section>
      <h2>Support</h2>
      <p>A support report stores the message, the category, an optional Solana mint or wallet address, the page you were on, a reply email or X handle if you give one, the severityHint, and the health of the service at that moment. The report stays until we delete it. The rate-limit hash for support reports is purged periodically, generally within about a day.</p>
    </section>
    <section>
      <h2>Why we use this, and who else sees it</h2>
      <p>We use this information to run sign-in, show a reading, enforce limits, grant a pass or credits, answer support, and reply on X when you turn that on. Cloudflare hosts the service. X handles sign-in and the reply bot. CoinGecko supplies market figures, shown as <a href="https://www.coingecko.com/en/api">Data by CoinGecko API</a>. GeckoTerminal supplies pool figures, shown as <a href="https://www.geckoterminal.com">Data by GeckoTerminal</a>. Solana RPC providers supply chain facts. We send those services the request needed to do that job. We do not sell personal information.</p>
    </section>
    <section>
      <h2>How long we keep it</h2>
      <p>A session lasts 24 hours and is deleted when you sign out. An expired session is ignored. The X sign-in cookie lasts 10 minutes and is cleared when sign-in finishes. The confirm cookie lasts 5 minutes, and the pending profile behind it is deleted when you continue or cancel. Rate-limit counters reset with their window. The daily-check record is replaced on the next UTC day. Wallet health caches expire and old rows are purged. Support reports, payment receipts, account records, and credit records stay until we delete them. Email info@foundralabs.com to ask for deletion.</p>
    </section>
    <section>
      <h2>Cookies</h2>
      <ul>
        <li><code>pot_session</code> keeps you signed in. It is HttpOnly, Secure, and Lax, and lasts 24 hours.</li>
        <li><code>pot_x_oauth</code> ties the X callback to this browser for 10 minutes. It is HttpOnly, Secure, and Lax. It does not hold the X access credential.</li>
        <li><code>pot_x_confirm</code> holds the confirm step for 5 minutes. It is HttpOnly, Secure, and Lax.</li>
        <li><code>__Host-pot-staging</code> is set only on the private staging gate. It is an hour-long HttpOnly session for that gate, not for the public site.</li>
      </ul>
    </section>
    <section>
      <h2>Children</h2>
      <p>The service is not for children under 13. We do not knowingly collect information from a child under 13.</p>
    </section>
    <section>
      <h2>Changes</h2>
      <p>We may change this policy. The date at the top is the latest version.</p>
    </section>
  </Frame>;
}
