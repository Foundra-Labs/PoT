import AnalyticsScreen from '../../components/analytics-screen';
import PublicProofShell from '@/components/public-proof-shell';
import type { Metadata } from 'next';
import styles from './methodology.module.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Sources & methodology | Proof of Touch',
  alternates: {canonical:'https://proofoftouch.com/methodology'},
  description: 'How Proof of Touch ranks Solana pools and distinguishes sourced observations, screening signals and verified transaction receipts.',
};

const sources = [
  ['CoinGecko API', 'On-chain Solana pool data for Trending and the market context in a token report. It does not decide the on-chain verdict.', 'https://www.coingecko.com/en/api'],
  ['GeckoTerminal', 'Exact-pool price, liquidity, volume, percentage change and buy/sell counts. Also reports pool creation, market cap and fully diluted valuation when available.', 'https://docs.coingecko.com/reference/pool-address'],
  ['DEX Screener', 'Fallback market data and supplemental reported market cap and project links when the chain, base mint and pool match. Listed links describe what the provider indexed, not an endorsement or identity check.', 'https://docs.dexscreener.com/api/reference'],
  ['pumpdata.fun', 'Indexed Pump.fun graduation and migration events, plus available launch/deployer evidence and early supply concentration. Coverage is for its indexed launches, not every Solana launchpad or wallet.', 'https://pumpdata.fun/methodology'],
  ['RugCheck', 'Mint and freeze authority reports, sampled holder concentration, and reported LP lock or quote reserves where the tracked pool matches. A mint report is not a full audit.', 'https://api.rugcheck.xyz/swagger/index.html'],
  ['Solana RPC', 'Finalized transaction records for matching receipt signatures and, where requested, token-account balances for a limited labelled wallet sample. A sampled wallet list is not a full holder list or an identity check.', 'https://solana.com/docs/rpc/http/gettransaction'],
  ['Jito Block Engine', 'Bundle status, slot and transaction signatures for a supplied bundle ID when Jito can return the receipt.', 'https://docs.jito.wtf/lowlatencytxnsend/#getbundlestatuses'],
] as const;

export default function MethodologyPage() {
  return <PublicProofShell badge=""><div className={styles.page} id="main">
    <AnalyticsScreen page="method"/>
    <header className={styles.hero}>
      <a href="/">← Back to Proof of Touch</a>
      <p className={styles.eyebrow}>SOLANA</p>
      <h1>Sources &amp; methodology</h1>
      <p>What we observed, how we interpreted it, and what you can check for yourself.</p>
      <nav aria-label="On this page">
        <a href="#sources">Data sources</a><a href="#pool-shares">Pool shares</a><a href="#ranking">Ranking &amp; risk</a><a href="#receipts">Bundle receipts</a><a href="#launch-history">Deep scan</a><a href="#credits">Access &amp; credits</a>
      </nav>
    </header>
    <section id="sources" className={styles.section}>
      <h2>Follow the source</h2>
      <p>Start with the Solana mint address, not the ticker. Market stats describe the selected pool. A different pool for the same mint can report different volume and liquidity. When a report offers a source link, compare the exact mint and pool and check the timestamp before comparing numbers.</p>
      <dl className={styles.sourceList}>{sources.map(([name,detail,url]) =>
        <div key={name}><dt><a href={url} rel="noreferrer">{name} ↗</a></dt><dd>{detail}</dd></div>)}</dl>
      <p>“Retrieved” means when the app fetched a response. An observation time, where the source supplies one, tells you when the underlying data was recorded. A recent request can return older or partial data. A saved report does not update itself, and an unavailable measurement is not zero.</p>
    </section>
    <section id="pool-shares" className={styles.section}>
      <h2>Liquidity pool shares</h2>
      <p>For PumpSwap and Raydium CPMM and AMM v4 pools, we divide each wallet’s LP balance by the total shares the pool uses for withdrawals. The pool can still count shares after their tokens are burned. A wallet holding every remaining LP token may own only a fraction of the pool.</p>
      <p>Burned or reserved shares include protocol minimums. We show recognized lockers separately. If the sampled accounts do not explain the entire LP supply, wallet ownership stays unverified. Shares describe one pool at a finalized slot. Fees and withdrawal rules can affect the amount a wallet receives. We do not estimate withdrawal shares for concentrated liquidity positions.</p>
    </section>
    <section id="ranking" className={styles.section}>
      <h2>Activity is not safety</h2>
      <p>The ranked scanner scores price movement (40 points), volume (30), liquidity (20) and two-sided trade activity (10) over 5 minutes, 1 hour or 24 hours. It samples indexed pools rather than ranking all of Solana. Trade counts are not counts of distinct wallets, and pool liquidity is not a guaranteed sell quote.</p>
      <p><strong>Activity screen:</strong> Unusually high volume relative to reported pool liquidity can trigger Review. An extreme reading combined with enough two-sided trade activity can trigger Avoid. This is a screening rule, not proof of wash trading. A <strong>Verified Avoid</strong> warning refers to a qualifying current source finding, not a verdict that a token is a scam. <strong>Risk unverified</strong> is not clearance.</p>
    </section>
    <section id="receipts" className={styles.section}>
      <h2>What a bundle receipt proves</h2>
      <p>Same-slot entries, tips and first-10-second supply concentration can guide investigation. They do not establish bundle membership. In the token overview, a supplied Jito bundle ID is verified for the selected mint only if the receipt is successful and finalized and at least one receipt signature matches a finalized Solana transaction at the same slot with a recorded balance change for that mint.</p>
      <p>Verification applies to the matching signatures only. It does not prove that the same person controls the wallets, coordinated a sale, or acted maliciously. A receipt missing from recent Jito history does not rule out a bundle. We do not verify the person or location behind a deployer wallet.</p>
    </section>
    <section id="launch-history" className={styles.section}><h2>Deep launch history and SOL funding</h2>
      <p>The deep scan starts at the signed creation receipt and reads up to 2,000 finalized, successful mint-address transactions in ascending order. Opening wallets signed an observed buy in the first 25 slots. A linked sale comes after that wallet’s first buy in the scanned history. The report shows the indexed row count, duplicate rows, unusable rows and cutoff time.</p>
      <p>For each selected buyer, the funding trace walks backward up to six times. At each step it picks the largest receipt-verified native SOL payment from a 24-hour sample. It checks the three largest candidates among up to 100 indexed payments and reads up to 40 wallet transactions. Where the buy has a measurable SOL outflow, the report compares its size with the first payment. Two paths can cross at a common wallet, including an exchange. Each payment remains independently inspectable.</p>
    </section>
    <section id="site-analytics" className={styles.section}><h2>Site usage analytics</h2><p>Proof of Touch counts visited screens, navigation between tools and completed investigations. For scanner reliability, we record a random attempt ID, the entry point, the outcome category and elapsed time. A random browser identifier lasts up to 30 days. Analytics omit wallet addresses, lookup inputs and full referral URLs. Global Privacy Control and Do Not Track disable collection. Wallet sign-ins are recorded separately for account administration.</p></section>
    <section id="credits" className={styles.section}>
      <h2>Access &amp; credits</h2>
      <p>Your first 3 health checks each day are on us. The Scanner is part of Pro. A saved report can be reopened without spending another check.</p>
    </section>
  </div></PublicProofShell>;
}
