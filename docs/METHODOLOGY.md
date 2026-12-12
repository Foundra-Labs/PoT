# How this reading is made

The token page has one reading. It is a summary of checked evidence, not a safety score and not a finding that a token is safe.

## Verdict thresholds

Facts come from a finalized Solana read. A fact is a concern when it is marked alert and it is not an expected issuer power. A fact is a watch when its level is watch. Expected issuer powers, such as Circle's mint and freeze authority on USDC, stay on the page and do not raise the reading.

| Reading | Rule |
| --- | --- |
| Not enough evidence | No dated fact was returned. |
| High concern | Two or more concern facts. |
| Some concerns | One concern fact, or any watch. |
| Issuer-controlled token: expected issuer powers shown | Only expected issuer powers, with no concern and no watch. |
| No major flags found in checked evidence | Checked facts include neither a concern nor a watch. |

The page shows at most three reasons. Each reason links its receipt, or says source unavailable when the link is missing.

## Launch window

Early-block buyer signals count only when the mint's recorded launch time is within the last 7 days. A signal from that window does not produce "Some concerns" on an older token. For an older token the launch panel is one line with the launch date.

An early-block signal is two or more wallets, other than the creation fee payer, buying in the creation slot or the next 3 slots. The sample is bounded. It is not a count of every buyer.

## What a cell is

The safety grid reports a value only when that value was read. A missing read is one plain reason. Mint authority, freeze authority, and Token-2022 flags come from the mint account at a finalized slot. Top 10 is the share of mint supply in token accounts from the same slot, which can include pools and vaults. Holder count, when shown, is CoinGecko's count with its update time. LP status is decoded from the pool account for Raydium AMM v4, Raydium CPMM, and PumpSwap. Concentrated-liquidity positions are reported as not checked.

## Words this page does not use as a conclusion

The reading does not call a token a scam, a rug, or fraud. It does not claim who owns a wallet or that two wallets are the same person. A transfer line says observed transfer and links the transaction.
