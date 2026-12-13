![foundra](public/foundra-mark.png)

# Proof of Touch: Solana Rug Check, With Receipts

A trending token can trade in several pools. Proof of Touch lets you follow one Solana mint from discovery to a source-linked verdict, see what could not be checked and save a dated receipt. You can do this signed out, without connecting a wallet or paying.

1. Open [Trending on Solana](https://proofoftouch.com/?api=1). Check the provider and observation time, then pick a token. You can also paste the exact mint or open `/t/<mint>` directly.
2. Compare the full mint address with the linked Solana account. Look for a chain fact you can verify and a check whose coverage is limited. A missing observation stays unknown.
3. Open the verdict receipt, choose **Save dated receipt**, then reopen the resulting link in a new tab. A separate launch receipt is available when the app can archive a launch sample.

[Reviewer walkthrough](docs/LONG-TAIL-DEMO.md) · [Run locally](#run-locally) · [What each receipt proves](#receipts) · [Source layout](docs/REPOSITORY.md)

This walkthrough covers the [December 12 public source export](https://github.com/Foundra-Labs/PoT/commit/82c6fae7ca9c4e967212cfa95c461966b7cea0d7) (`b44152c6`). The hosted app can change between exports. When comparing a recording with this checkout, record `git rev-parse HEAD` and the hosted page’s `data-alpha-release` separately.

The reading follows deterministic rules. An optional explanation cannot change it. A result describes the evidence checked and carries no guarantee about a token’s safety or price.

## What a check looks like

![Homepage search and the past-hour Solana trending row, credited to the CoinGecko API](docs/screenshots/home-discovery.png)

The homepage identifies the source of the trending row and the time of observation.

![Token health verdict for Jupiter (JUP), with the holder evidence and CoinGecko and Solana RPC credits](docs/screenshots/token-health.png)

The verdict for Jupiter (JUP) links to the evidence behind it and identifies the sources.

![Dated Jupiter (JUP) receipt with the verdict, evidence links, and the CoinGecko API credit](docs/screenshots/dated-receipt.png)

A dated receipt saved from that token. The snapshot keeps the verdict, the evidence links, and the CoinGecko API credit.

![Wallet health page, signed out, with the example briefing beside the address form](docs/screenshots/wallet-briefing.png)

Wallet health is a separate feature. The example card shows the layout before a user supplies a public address.

## How CoinGecko API is used

| Endpoint | What it drives on screen | Cache | Plan |
| --- | --- | --- | --- |
| `/onchain/networks/solana/trending_pools` | Homepage trending row | Short shared cache on the Worker | Analyst, with a public fallback |
| `/onchain/networks/solana/tokens/{mint}/pools` | Price, 24h change, candidate pools and pool age | 60 seconds | Analyst, then GeckoTerminal, then DEX Screener |
| `/onchain/networks/solana/tokens/{mint}/info` | Name, logo, holder count, GT score, authority cross-check | 5 minutes | Analyst, then public GeckoTerminal |
| `/onchain/networks/solana/tokens/{mint}/top_holders` | Holder map and the concentration fallback when `getTokenLargestAccounts` fails | 5 minutes | Analyst. Public GeckoTerminal returns 401 for holders |
| `/onchain/search/pools` | Name and ticker search. The page does not auto-pick | 60 seconds | Analyst, then public GeckoTerminal |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Price chart for 1m, 15m, 1hr, 4hr, 24hr, and w | 5 minutes | Analyst, public fallback |
| `/onchain/networks/solana/pools/{pool}/trades` | Recent trades | 5 minutes | Analyst, public fallback |
| `/onchain/networks/solana/trending_pools` | Whether the token is on the trending list | 5 minutes | Analyst, public fallback |

Read the credit beside each observation. [Data by CoinGecko API](https://www.coingecko.com/en/api) identifies CoinGecko reads. Public fallback data carries its own source, including [GeckoTerminal](https://www.geckoterminal.com/). Turn on **Show the API** (`?api=1`) for endpoint and timing details where available.

### One mint can have several pools

The trending row identifies a **discovery pool** and its base mint. The market check uses that mint to select an **evaluated pool** from eligible results. It prefers an approved quote asset, then a base-side match, then higher liquidity. That choice can differ from the discovery pool. The liquidity-provider (LP) ownership check uses the evaluated pool. The [vault liquidity total](lib/proof/token-headline.mjs) can span several pools. Compare addresses and check the scope of each figure before quoting it.

For a reproducible comparison, read `mint` and `pool` from the selected entry in `/api/trending-example` → `picks`. Compare them with `mint` and `pool` from `/api/mint-market-snapshot?mint=<mint>` when it returns a market. The mint must match. Record both pool addresses and observation times if they differ. [The two-pool test](tests/verdict-liquidity-parity.test.mjs) demonstrates this case.

## How Solana is used

| RPC method or program | Fact | Slot rule |
| --- | --- | --- |
| `getAccountInfo` on the mint | Mint authority, freeze authority, Token-2022 extensions | Finalized |
| `getTokenLargestAccounts` | Top token-account share of supply | Same finalized slot as the mint |
| `getAccountInfo` on Raydium AMM v4, Raydium CPMM, or PumpSwap | LP mint, then burned, locked, or withdrawable | Finalized |
| Raydium CLMM, Orca Whirlpool, Meteora DLMM | Concentrated-liquidity positions use NFTs. LP lock status stays unchecked. | Finalized account owner |
| `getTransaction` / indexed history | Launch slot, opening buys, creator balance | Finalized, 7-day window for the early-block signal |

A funding link documents an observed signed transfer. It cannot establish identity, common control or which SOL paid for the buy.

The scanner reads the mint account and, when the slots match, the largest token accounts. A bounded index of finalized transactions supplies mint creation, opening buys, and later sales or balance decreases, each tied to a signature. Sampled amounts use integer token balances.

LP percentages use the pool's internal supply (PumpSwap and Raydium CPMM `lp_supply`, Raydium AMM v4 `lp_amount`). A direct burn reduces the SPL mint supply while the pool still counts those shares. The gap also includes protocol minimums. The burned or reserved bucket adds any outstanding shares held by the incinerator to that gap. Known lockers and wallet owners are counted separately. A wallet share measures a claim on the selected pool, with no guarantee of a particular payout.

The final `getMultipleAccounts` read takes the pool, LP mint, both vaults, any required global settings, holder accounts and authorities at one finalized slot. The largest-account list is only used to discover addresses. If the top 20 accounts do not reconcile to the full issued supply or custody is unclear, the wallet percentage stays unverified. A live pool with zero issued shares or all issued shares held by the incinerator is classified as burned.

## What's new

Since Dec 1, 2026, the new investigation flow has connected signed-out Solana discovery, a check of the exact mint, finalized launch observations and receipts that another reader can reopen. CoinGecko supplies attributed market context when available. Solana account and transaction evidence supports the chain findings.

A separate [wallet health briefing](https://proofoftouch.com/wallet) accepts a public address. It checks holdings, delegate approvals and close authorities without a signature. An optional approval removal is a separate wallet action. The Pro scanner, account features and checkout are outside the signed-out walkthrough.

<details>
<summary>Change history through the documented source export</summary>

| Date (AKST) | What landed |
| --- | --- |
| 2026-12-02 | No-wallet mint check and a no-login public alpha (`#4`, `#6`) |
| 2026-12-02 | CoinGecko discovery board, exact-mint navigation into the token page, holder concentration, bounded exact-mint X mentions (`#10`–`#13`) |
| 2026-12-02 | Finalized launch observations (mint creation, sampled opening buys, later sampled movement) and a snapshot you can reopen (`#14`, `#17`) |
| 2026-12-02 | Plain token reading, evidence links, LP and Token-2022 checks, PumpSwap and Raydium CPMM, public `/api/health`, share cards, market depth, Token Info, and name or ticker search (`#20`, `#23`) |
| 2026-12-02 | Claim vs chain, and post timing vs sampled opening buys (`#21`) |
| 2026-12-02 | Sources drawer, token header, and visual readouts (`#24`) |
| 2026-12-02 | **Read-only wallet health briefing**: connect or paste, holdings, delegate approvals, Token-2022 close-authority flags, Evidence links, optional revoke, count-only share card (`#25`) |
| 2026-12-03 | Public scanner redesign (`#26`) |
| 2026-12-03 | Holder spiral map, launch-slot bars, example card (the saved ABR reading), and axe CI (`#27`) |
| 2026-12-03 | Public `/api/health` returns `degradedBy` and allowlisted per-check errors; CoinGecko `top_holders` is the holder fallback when `getTokenLargestAccounts` fails; close-authority flags on legacy SPL as well as Token-2022 (`#28`) |
| 2026-12-03 | Per-reason proof links on each verdict reason. Evidence links already existed where a finding cites an account or transaction. The token page shows the creator's funder before launch and the creator's prior launches. Wallet health reads recent SetAuthority owner and close-authority changes, with signature links, beside the existing current close-authority flag (`#29`) |
| 2026-12-03 | Verdict hero with the evidence fallback (a concern, then a watch, then the count of checks that were not read, then a clean check with no figure). A failed read downgrades the hero and the pill together; a launch-window omission does not. The safety grid is six columns, the concentration gauge stays 220px, the LP cell shows burned, locked, and wallet shares, and the hero LP strip is a 10px ownership track. Top 10 splits wallets and pool accounts when both shares were read. Token-2022 is one cell. The wallet entry is a 7/5 layout with an example briefing, and the briefing sections sit in two columns. The unread state is one grey card. Revoke opens the connected wallet to sign. Share this briefing is a 44px button. A prior Pump launch counts only when that wallet signed the create. The visual gate closes Chrome itself, so a hung browser fails CI (`#31`) |
| 2026-12-03 | Public support form at `/support`, and a shareable verdict receipt at `/receipt/<mint>` with a 1200×630 card. The count-only wallet share card and the saved launch observation stay live. |
| 2026-12-06 | Terms and Privacy (`#89`). USDC or SOL checkout, including a USDC payment that creates the receiving account (`#85`, `#86`, `#87`, `#92`, `#95`). X sign-in (`#98`, `#100`, `#102`, `#110`) and Solana wallet sign-in, including the wallet app when no provider is injected (`#101`, `#105`, `#107`). Account page and live membership in the header (`#94`). A signed-in account can pay USDC without a linked wallet (`#109`). An X account can be linked with a wallet, and an empty account is merged into the one with purchases (`#114`, `#117`). The Scanner returns as a Pro page. The included plan is Starter (`#116`). |
| 2026-12-09 | Wallet health and evidence receipts stay aligned in `llms.txt` (`#121`). |
| 2026-12-11 | The verified admin wallet opens the alpha Pro workspace (`#124`, `#126`). Indexer visibility, evidence comparison, and wallet recovery (`#127`). Public releases no longer ship source archives (`#128`). CoinGecko API, GeckoTerminal, and DEX Screener credits are links, and a stale mint URL is cleared (`#129`). |
| 2026-12-12 | CoinGecko Pro serves pool reads before the public GeckoTerminal and DEX Screener backups. Liquidity timestamps are separate, and the stale example is gone (`#136`, `#138`). Live check, receipt, and methodology fixes (`#140`). Grey wallet holdings, and outlier pool prices are rejected (`#142`). The CoinGecko Analyst daily cap is 20,000 calls, with an `analystBudget` health check and 429 handling, so a spent budget cannot hide a CoinGecko Pro outage (`#146`, `#149`). Home, verdict, and scanner are one full-width terminal screen (`#144`, `#148`). Public "Connect wallet" buttons open the Wallet Standard picker, and it stays open across a stale close (`#151`, `#153`). The verdict and liquidity reading now match across `/?mint=`, `/t/`, and `/receipt/`. `/api/token-search` returns Solana results only. A fresh clone builds without a hosting file. The Pro `/wallet` page shows the right plan copy (`#156`). |
| 2026-12-12 | False "Not checked" tiles fixed, and a live creator balance is scored instead (`#158`, `#160`). Scanner columns aligned, early 24h volume kept, and a false wallet "Not checked" dropped (`#162`). One-click share receipt cards for token and wallet verdicts (`#164`). LP shares calculated from pool redemption supply on PumpSwap and Raydium (`#167`). Token page layout redesigned (`#165`). Price chart stretched to full height on desktop, with six timeframes: 1m, 15m, 1hr, 4hr, 24hr, and w (`#169`). Sign in with any Solana wallet while keeping X linked (`#170`, `#175`). Solana wallet actions reviewed before signing, and checkout submissions verified (`#171`). Released as `b44152c6` (`#176`). |

</details>

## Run locally

Use Node.js 24 with Corepack and the pnpm version pinned in [package.json](package.json). The regular test suite needs Chrome or Chromium. On Linux it checks common installation paths. Elsewhere, set `CHROME_PATH` to the full path of the browser executable before testing.

From a clean checkout in a POSIX shell, install, test and build the app. The tests use fixtures and do not require live API keys.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm test
pnpm build
```

Prepare the built Worker and initialize its local D1 database. The helper uses the example database ID, enables public demo mode, generates a local rate-limit salt and disables scheduled jobs. It writes only to the ignored `dist/server/wrangler.local.json`. Run the helper again after each build.

```sh
node scripts/prepare-local-demo.mjs
export WRANGLER_SEND_METRICS=false
pnpm exec wrangler d1 migrations apply DB --local --config dist/server/wrangler.local.json --persist-to .wrangler/state
pnpm exec wrangler dev --local --config dist/server/wrangler.local.json --persist-to .wrangler/state --ip 127.0.0.1 --port 8787
```

Open [the local demo](http://127.0.0.1:8787/) and look for **Trending on Solana**. The server runs locally, but the interactive page can request live provider data. A fresh local database has no hosted receipts. Public fallback data and missing observations are expected when providers are unavailable.

See [.env.example](.env.example) for configuration names. The local demo needs no hosted credentials. Keep any optional development values outside version control.

| Variable | Role |
| --- | --- |
| `POT_RPC_URL` | Solana endpoint. Launch receipts need finalized address history. |
| `POT_COINGECKO_PRO_KEY` | Enables Analyst reads for trending pools and market snapshots. A Demo key does not enable Analyst endpoints. |
| `POT_X_BEARER_TOKEN` | Optional exact-mint X search. |
| `POT_XAI_API_KEY` and `POT_GROK_MODEL` | Optional explanation. Both must be set or the page uses the deterministic template. |
| `POT_RATE_SALT` | 16–128 printable ASCII characters, no spaces. Per-IP counters are hashed with this salt. A missing salt fails closed. Rotating it resets those caps. |
| `POT_HEALTH_TOKEN` | Optional bearer for the detailed `GET /api/health` body. 16–128 printable ASCII characters, no spaces. |
| `POT_SUPPORT_READ_TOKEN` | Bearer for `GET /api/support/queue` and staff notes. 16–128 printable ASCII characters, no spaces. A missing token fails closed. Do not commit a value. |

## Receipts

| Link | What you can check |
| --- | --- |
| `/receipt/<mint>` | The latest stored verdict for the mint. This can change after another check. |
| `/receipt/<mint>?snapshot=<sha>` | The dated verdict saved with **Save dated receipt**. Reopen this full link to compare the reading, time and evidence. |
| `/launch-receipt?report=<id>` | A separate saved launch sample. Check the mint, capture time, transaction links and coverage, then use **Download receipt JSON**. This archive excludes market observations, X posts and separately requested funding lookups. |

From the repository root, verify a downloaded **launch** receipt offline. Replace the filename with the path to your download.

```sh
node scripts/verify-launch-receipt.mjs proof-of-touch-launch-receipt.json
```

Compare the printed SHA-256 with the original report ID. The digest verifies the saved payload. Use the linked Solana transactions to check the observations. A missing launch record or an empty sample cannot establish that no buys occurred.

## Pages and caps

`/t/<mint>` and `/?mint=<mint>` open the same investigation. The 1200×630 PNG at `/api/share-card?mint=<mint>&v=<sha>` uses the dated verdict snapshot. An image URL without a hash uses the latest stored evidence and returns a neutral preview if none is available. Image requests do not start provider reads.

The **Check X mentions** button makes a same-origin `POST /api/mint-x-mentions?mint=<mint>`. A GET reads only the existing short-lived cache, if available. A signed-out mint check can reuse a shared minute-old observation without spending a fresh-scan slot.

`POST /api/support/queue` accepts a public support report. `GET /api/support/queue` and `POST /api/support/queue/<id>/reply` require `Authorization: Bearer <POT_SUPPORT_READ_TOKEN>`. Staff notes stay on the queue and are not emailed.

`GET /api/health` returns `status`, `degradedBy`, and a per-check `ok`, `lastError`, and `via`. `via` is `primary` when the configured host answers, `public` when no distinct host is configured, and `public fallback` only after that primary failed. A recovered fallback also includes `primaryError`. Send `Authorization: Bearer <POT_HEALTH_TOKEN>` for latency and the rest of the upstream breakdown. `HEAD /api/health` returns 200 and no body.

Per-IP caps use `POT_RATE_SALT`. Current public caps include 40 mint checks, 40 market snapshots, 8 X searches, 8 launch receipts, 6 funding reads, 8 explanations, 30 verdict saves, and 30 image cache misses per IP per day, plus shorter per-minute caps. Separate site-wide daily caps protect provider quota. A full explanation is cached per receipt SHA.

`GET /api/explain?mint=<mint>` optionally takes `receipt=<sha>`. The model receives the fact ids from the evidence packet and must cite those ids. A sentence that cites an id outside the packet is rejected, and the response falls back to a template built from those facts. The reading headline stays the deterministic one.

Exact-mint posts can show `Project says: … / Chain shows: …` with the post link and the chain link. The chain line is the observation from the mint account, the LP read, or the launch sample. A post time can be compared with the sampled opening buys when both clocks are present, for example `posted 40s after these N wallets bought`.

Proof of Touch is the product. foundra is the developer credit. The fingerprint mark is `public/proof-mark.png`. Code is [MIT-licensed](LICENSE).

[Evidence boundaries](docs/ALPHA-PRODUCT.md)
