# Repository guide

The [hosted app](https://proofoftouch.com/) and this public source export can advance independently. For a reproducible review, record the public commit with `git rev-parse HEAD` and the hosted page’s `data-alpha-release` value when present. The [export history](https://github.com/Foundra-Labs/PoT/commits/main/) describes the source snapshots. A local build runs with its own database.

Start with the [signed-out walkthrough](LONG-TAIL-DEMO.md) or [local setup](../README.md#run-locally). The investigation follows the selected mint. The discovery pool and the pool evaluated for LP ownership can differ.

## Follow a check through the code

| Stage | Source | What to verify |
| --- | --- | --- |
| Discovery | [Trending row](../components/trending-example.tsx), [provider selection](../lib/proof/trending-example.mjs) | Preserve the mint, discovery pool, provider and observation time. |
| Investigation | [Token check](../components/mint-quick-check.tsx), [market route](../app/api/mint-market-snapshot/route.ts), [pool selection](../lib/proof/mint-market-snapshot.mjs) | Compare the mint and evaluated pool separately. Keep unavailable data distinct from an empty observation. |
| Verdict | [Reading rules](../lib/proof/scanner-summary.mjs), [verdict receipt](../lib/proof/verdict-receipt.mjs) | A dated link preserves the verdict snapshot. The unpinned link can show a newer reading. |
| Launch sample | [Saved launch page](../app/launch-receipt/page.tsx), [archive](../lib/proof/launch-receipt-archive.mjs), [offline verifier](../scripts/verify-launch-receipt.mjs) | Reopen the captured sample without a fresh scan. Compare the digest with the original report ID and inspect the cited transactions. |
| Local Worker | [Entry point](../worker/index.ts), [public routes](../lib/proof/public-alpha.mjs), [local demo setup](../scripts/prepare-local-demo.mjs) | Run the built Worker locally with the demo routes enabled and local D1 migrations applied. The signed-out check is independent of account and checkout features. |

## Review a change

A user-facing claim should have a source, an explicit coverage limit and a regression test. For changes to discovery or receipts, run these focused tests before the full suite.

```sh
node --test tests/verdict-liquidity-parity.test.mjs tests/verdict-receipt.test.mjs tests/launch-receipt-archive.test.mjs
pnpm test
node --test --test-timeout=120000 tests/visual/gates.test.mjs
```

The visual suite runs separately from `pnpm test`. Both use Chrome or Chromium. For a user-facing change, repeat the walkthrough at phone width and on desktop. Check that a dated receipt reopens the original observation and that missing evidence stays visible.

Keep generated files and local configuration out of commits. Use the existing [brand mark](../public/foundra-mark.png) and [fingerprint](../public/proof-mark.png) for product visuals.
