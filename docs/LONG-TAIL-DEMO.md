# Long Tail reviewer walkthrough

[Consumer Apps](https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data) · [Open Proof of Touch](https://proofoftouch.com/?api=1) · [Run the public source](../README.md#run-locally)

**What can I verify about a trending Solana token before I trade?** The December feature follows a single mint from live discovery to a source-linked verdict and a dated receipt. Stay signed out. The walkthrough requires no payment or wallet interaction.

## Try it in under three minutes

| Time | Action | Evidence to check |
| --- | --- | --- |
| 0:00–0:25 | Pick a current entry under **Trending on Solana**. | Read the provider and observation time. CoinGecko can supply discovery and market data. If another provider served the data, name that provider. |
| 0:25–1:05 | Open the token check and follow a linked Solana account or transaction. | Compare the full mint address. Check a specific finding, such as whether a mint authority is set. A ticker alone cannot identify the token. |
| 1:05–1:35 | Review market context and a limit on the evidence. | Check which pool supplied the observation. State exactly what remains unknown if LP ownership or launch coverage is incomplete. |
| 1:35–2:15 | Open the verdict receipt and select **Save dated receipt**. | Reopen the full link, including `?snapshot=`, in a fresh signed-out tab. Match the mint, timestamp, verdict and one evidence link. The link without the snapshot can change. |
| 2:15–2:45 | Show the public [quickstart](../README.md#run-locally) and a limit on the result. | A clean result applies only to the checks completed at that time. It cannot predict a future price or guarantee safety. |

If no live discovery result is available, say so. Pasting a mint demonstrates the token check only. A previously saved result should be labeled with its original time.

## Check which pool the verdict uses

The trending row leads to a mint. Several pools may trade that mint. Compare the two responses from the same session before using any pool figures in a recording.

1. In `/api/trending-example`, find the selected item in `picks`. Record its `mint`, `pool`, and the response’s `source` and `observedAt`.
2. In `/api/mint-market-snapshot?mint=<mint>`, look for `kind` equal to `market`. Match the mint and record the response’s `pool`, `source` and `checkedAt`. If the response lacks a market, report that limitation.
3. If the addresses differ, identify the pool that brought the token to your attention and the pool evaluated for the liquidity-provider check. Keep their figures separate. If the mint differs, stop the comparison.

The [selection logic](../lib/proof/mint-market-snapshot.mjs) and [two-pool regression test](../tests/verdict-liquidity-parity.test.mjs) explain why the addresses can differ.

## Optional launch evidence

When the same mint has a launch receipt, follow one sampled buy to its transaction and check its status, signature and mint. State the sample size. A missing launch anchor cannot establish that no buys occurred.

Open `/launch-receipt?report=<id>` via the launch receipt link. Choose **Download receipt JSON** and follow the [offline verification steps](../README.md#receipts). Compare the digest with the original report ID. This archive covers sampled launch activity. Market data, X posts and separately requested funding lookups are outside it.

## Before sharing a recording

- Record the public commit, the hosted build identifier when available and the time checked. Explain any difference between the source and the recorded experience.
- Repeat the signed-out path at phone width and on desktop. Include one well-supported finding and one incomplete observation. Verify all shared links in a fresh tab.
- Match the screenshots to the recorded experience. Keep the public video under three minutes and confirm it plays while signed out.
