# Repository guide

The public app is the Solana investigation terminal at [proofoftouch.com](https://proofoftouch.com/). GitHub is the source of truth; an isolated Cloudflare Worker serves the public build.

## Where the code belongs

| Area | Main files | Boundary |
| --- | --- | --- |
| Public experience | `app/public-alpha/`, `app/launch-receipt/`, `components/public-proof-shell.tsx`, `components/mint-quick-check.tsx` | Use the official fingerprint mark. Signed-out discovery, investigation, receipt reopening. |
| Public reads | `app/api/trending-example/`, `app/api/mint-quick-check/`, `app/api/mint-market-snapshot/`, `app/api/live-launch-receipt/`, `app/api/launch-funding/`, `app/api/mint-x-mentions/`, `app/api/launch-receipt/` | Read-only product routes. Each route validates inputs, limits upstream work, and keeps failures distinguishable from empty observations. |
| Evidence and providers | `lib/proof/` | Provider transport, exact-mint parsing, finalized slots, integer token flows, and content-hash receipts. Consent and operational policy are distinct from observation. |
| Isolation | `worker/`, `lib/proof/public-alpha.mjs` | Narrow public route allowlist, separate D1, no public account or payment routes. Only the approved Worker gets public traffic. |
| Tests | `tests/` | Evidence fixtures, cache and budget tests, and a signed-out rehearsal of the built Worker. Start with the exact edge case, then run the full suite. |
| Account and admin | Private account and admin routes | Signed-in account tools. Do not expose session routes or replace owner decisions by moving code around. |

## Brand

`public/foundra-mark.png` is the approved brand mark. Use it for the share card and the README. The public shell may also show the fingerprint at `public/proof-mark.png`. Do not draw a new mark. foundra is the developer credit. Preserve plain claims: no safety guarantee, evidence where available, no unlabeled historical values.

## Review standard

Every change to a public claim should include a source, a coverage limit, and a regression test. Preserve exact mint, pool, and slot identities. Reopening a saved result must not initiate provider work or silently substitute a fresh observation. Keep generated output, local environments, and API keys out of commits.
