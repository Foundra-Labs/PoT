# Proof of Touch

Product decision, 5 November 2026. Where this earlier alpha outline lists a future mechanism, use the source code for its current implementation.

## The product

A launch dossier that links specific roles, funds, and historical evidence to the transactions supporting them. Start with Solana / Pump.fun. The name describes an observable interaction, not a blanket claim of ownership or wrongdoing.

The target distinction from wallet-map products is a role-centered, readable investigation: launch transaction signers and fee payer, declared creator, fee beneficiaries, attributable funding paths, earlier launches, and verifiable public identity claims. Each connection opens an evidence receipt with a source, timestamp, status, and limitation. Validate this advantage with users; it is not a claim that competing products lack these capabilities.

## Implemented alpha

- Live mint / exact creation-transaction lookup, using public Solana RPC and DEX Screener.
- Distinct signer, fee-payer, and declared-creator roles for supported Pump creation instructions found in the scan.
- Mint authority state and up to ten largest token accounts, including unresolved / custody / liquidity accounts.
- Explicit native transfers decoded from a bounded sample; no unsupported classification as creator profit.
- Evidence detail drawer, local browser watchlist snapshots, JSON exports with SHA-256 integrity hash.
- Synthetic example that demonstrates the intended funding, actor, and history experience without accusing real addresses.
- Evidence exports with a SHA-256 integrity hash.

This alpha scans up to 100 recent signatures referencing a mint and up to five sampled transactions, so it often cannot find an older creation. Providing an exact successful Pump creation signature enables supported direct role decoding. A market-only result is explicitly partial. Failed lookups never become fictional live results.

## Next production work

1. Dedicated RPC / indexer and historical launch ingestion with coverage checkpoints and reorg / finality handling.
2. Classify creator-fee configuration and payouts against versioned program definitions.
3. Exact-wallet cross-launch history, then calibrated and independently validated relationship inference.
4. Public wallet-signed identity claims, signed report issuer attestations, immutable evidence references, and append-only corrections.
5. Streaming alerts, saved investigations across devices, API access, extension integration, rate limits, and operating monitoring.

## Evidence policy

Observed facts, inferred relationships, and unknown findings are separate. Transfers do not establish common control. Shared exchange withdrawals, unsolicited transfers, common relayers, and correlated selling are not sufficient to accuse a recipient or prove intent. Record a public identity only when the public link is verifiable. No payments, holdings, or creator relationships can purchase a better label or erase evidence. Correct false assessments with visible versioned updates.

## Operating costs

The scanner does not take a fee from the tokens it reads. Network costs and provider quotas are operating costs. Do not claim revenue from platform protocol fees or from liquidity the product does not hold.

The product's success metrics are evidence accuracy, role-attribution coverage, time to produce a supported report, repeat use, and published operating costs. Price and trading volume of an investigated token are not consumer-protection outcomes.

No user wallet key is accessed, no user transaction is signed, and no funds are moved by a reading.

## Sources

- https://pump.fun/docs/fees — standard curve creator fee 0.30%; later phases vary.
- https://github.com/pump-fun/pump-public-docs/blob/main/docs/instructions/COIN_CREATION.md
- https://github.com/pump-fun/pump-public-docs/blob/main/docs/instructions/CREATOR_FEE_SHARING.md
- https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump.json
- https://solana.com/docs/rpc/http
- https://docs.dexscreener.com/api/reference
- https://wiki.bubblemaps.io/bubblemaps-v2/magic-nodes
- https://www.sec.gov/newsroom/speeches-statements/staff-statement-meme-coins — staff statement about meme coins generally.

## Developer and deployer privacy

Attribute launch activity to a public wallet and its on-chain role. Keep physical location, geographic guesses, IP-derived information and personal contact details out of deployer profiles, rankings, alerts and receipts. Apply the same rule to the Proof of Touch team in release notes, downloadable source and media metadata. Use UTC for release timestamps and the company name for developer credit.
