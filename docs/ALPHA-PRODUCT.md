# Proof of Touch alpha: launch criteria

**Product promise:** Paste a Solana mint. See the most important thing the chain can prove, what remains unverified, and where to inspect the evidence. The public alpha is the GitHub-backed Worker at proofoftouch.com; private staging is not a separate public product.

## Build in this order

| Slice | What the user gets | Acceptance gate |
| --- | --- | --- |
| 1. Investigate | One verdict above the fold, plain-language implications, and expandable authority and holder evidence | The signed-out form returns a sourced result on ABR, JUP, and USDC. Each result has a checked time and finalized slot. Missing reads do not look like zero or safety. Test on a phone-sized viewport and desktop. |
| 2. Explain the market | One exact-mint CoinGecko market block: identifiable pool, liquidity, volume and price change, with age and source | Distinguish a missing pool from an upstream error. Do not mix pools, show old data as current, or increase paid provider usage without measuring it. Market data does not override on-chain evidence. |
| 3. Verify and share | An immutable launch receipt that answers who bought, where supply went, and which transactions support each claim | A link reopens the same dated observation without rescanning. Show observed transaction signatures, coverage, and the supply denominator. Label launch windows, later accumulation, and entity links separately. |
| 4. Discover | Daily scanner: ranked Solana opportunities to investigate, with observed evidence and direct links into the same mint card | A ranking row explains why it appears; unsupported signals stay off the list. Show tracked-wallet activity only when the wallet and trade evidence are available. |

Liquidity custody, deployer holdings and token-account owner attribution require separate evidence. Do not call a token account an owner, pool liquidity a lock, or a funding relationship common control. Do not create a green “safe” badge from missing risks.

## Review before release

- Rehearse the whole flow from an unsigned phone-sized browser: open, paste a mint, read the finding, follow evidence, reopen a receipt.
- Exercise a valid mint with active permissions, a mint with revoked permissions, a non-mint address, and a provider outage. Record observation windows and timings, not permanent assertions about changing balances.
- Keep checkout, wallet sign-in, and trading off the public demo path. Keep the repository private until the owner approves the exact public contents after the history and secrets review.
- For the hackathon package, prepare the README and a short demo that show what was built from Dec 1, how CoinGecko contributes, how claims are verified on Solana, and how a reviewer can run the project. Verify the submission rules with the organizer before relying on the handoff dates.

## Public market lookup

The market section makes no request until the user opens it. It prefers CoinGecko Pro when `POT_COINGECKO_PRO_KEY` is present as a Worker secret, then falls back to GeckoTerminal and DEX Screener. The production demo uses its own secret binding, separate from private staging. Only the fixed CoinGecko Pro origin receives the key, in an API header with redirects disabled.

The card shows one exact base-mint pool. Metrics stay on their own pool and are labeled by provider. The clock is the app's observation time, not an exchange timestamp. Results are coalesced and cached for one minute. Atomic budgets cap lookups at 300 cold loads and at most 100 Pro requests per UTC day per environment. An exhausted Pro budget falls back to public data without spending another Analyst credit.

## X mentions

The signed-out alpha reads X only when a user asks for mentions of an exact Solana mint. The Worker needs its own `POT_X_BEARER_TOKEN` secret for an X app with Recent Search access and credits. There is no ticker expansion, author lookup, post creation, AI processing, or background polling. The feature returns links and dates only, keeping those in memory for five minutes; it neither stores nor republishes the post text. The trading and on-chain conclusions never depend on those mentions.

The app reserves a global allowance before the one page request (ten searches per UTC day per Worker, up to ten posts each). A client request limit also applies. When X is unavailable, the user can still open the exact-mint search directly on X. The cap applies to this route only, not the private research tools.

## Homepage example

The public homepage uses up to three current, exact-base-mint pools from the Solana one-hour trending feed. It prefers eligible pools created in the last 72 hours. Each card identifies a pool, and the board labels the source and observation time. A card opens the mint check without making the visitor copy an address. A trending pool is a lead to investigate, not a safety finding. No frozen receipt is substituted if the observation expires or the feed fails. The existing dated ABR report still reopens by its original URL, but is not featured.

The shared Worker cache expires after 15 minutes, with at most 96 refreshes per UTC day. It uses the existing Analyst secret when present and does not run a background job. A featured mint opens the mint check and automatically runs its bounded launch receipt after the check succeeds. Manually entered mints can opt in to the receipt.

## Launch evidence in the public alpha

A single read uses Helius's finalized, oldest-first index for the exact mint, capped at 24 successful transactions, including the parsed SPL mint creation instruction when present. It reuses the Solana decoder to count only observed buys in the first 25 slots and distinguish a later decoded sale from a balance decrease. The panel links to the mint creation, buys and later movements. It never asserts the total supply bought, custody, common funding or current holdings. Missing launch anchors and unsupported or older mints receive an explicit message, not an empty verdict. This is a bounded sample, not a complete reconstruction. The public budget is 24 cold launch reads per UTC day.

## Direct funding receipt

A buyer row can ask for its largest verified inbound native SOL payment, limited to 16 finalized transactions from earlier slots in the 24 hours before its observed opening buy. The app only accepts wallets already included in a recent server-generated launch receipt. It verifies the System Program instruction, sender signature, destination, units and order, then links the payment and buy separately. An empty result is not proof of no funding. This is one observed payment, not a common-ownership claim or a multi-hop trace. Per-visitor limits and a separate 24-read UTC daily cap apply.

## Sampled token flow

The launch receipt reports exact raw-unit net changes on opening buyer wallets: inbound in decoded opening buys, outbound in later decoded sales, and other decreases. Buckets show measured versus decoded event counts. Missing owner or amount information is not filled with zero. Later activity is not attributed to a particular lot, and the receipt does not calculate a circulating-supply share or claim current holdings.

## Shareable evidence

A completed launch read is archived by SHA-256 of its versioned canonical JSON. Saved pages and JSON re-check the digest and never re-run data providers. The archive includes the finalized launch sample and integer-flow coverage only. Market observations, X posts and separately requested funding lookups remain live and are not part of this receipt. The public agent guide is served at `/llms.txt`.

## Evidence-ready discovery

The past-hour market list and launch evidence are separate. The homepage marks a pick's launch receipt ready only if its exact mint has a saved, nonempty opening-buy sample. A shared refresh can try up to two recent-pool candidates, with no more than two new indexed reads per UTC hour when no fresh saved receipt is available. If no candidate qualifies, the homepage still shows the trending market observations, without promising a launch receipt.
