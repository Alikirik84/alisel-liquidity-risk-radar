# ALISEL Liquidity Risk Radar

An English-language, read-only dashboard that flags concurrent changes in Solana DEX pool liquidity and volume. This demonstration was started on 1 December 2026 for the Long Tail Analytics, Data & Media track. It is a standalone demonstration of a liquidity monitoring concept and includes no private ALISEL trading-system source.

## Quick start

Requires Node.js 22 or later. Run `RADAR_SAMPLE=1 node app.mjs`, then open http://127.0.0.1:8080. The fixture is synthetic and clearly labeled. For live data, copy `.env.example` to `.env`, supply your private key, set the plan to `pro` (including Analyst) or `demo`, then run `node --env-file=.env app.mjs`. Live data is required to demonstrate the submission's actual integration.

## How CoinGecko API is used

The server requests `/api/v3/onchain/networks/solana/pools`, at most once every five minutes, and keeps the most recent two successful observations on disk. The key is used only server-side. The UI attributes data to CoinGecko and never substitutes synthetic data on a live API failure.

## How Solana is used

The data is specific to Solana DEX pools. Comparisons join snapshots by pool address. A newly appearing pool has no baseline, and a disappearing pool does not imply a liquidity collapse.

## Interpretation

An alert requires at least 20% lower USD-valued reserves and 30% higher trailing five-minute volume versus the previous observation. A stale comparison window longer than 30 minutes is excluded. Reserve values change when token prices change, even without withdrawals. The thresholds are illustrative, and results are not trading signals.

## Public demo and screenshots

- [Interactive demo](https://alikirik84.github.io/alisel-liquidity-risk-radar/). The hosted preview uses two timestamped CoinGecko Analyst observations, collected five minutes apart on 1 December 2026. All 20 matching pools were comparable; none crossed both alert thresholds during that interval.
- [Screenshot: verified Solana observations](https://alikirik84.github.io/alisel-liquidity-risk-radar/screenshots.html#verified-pools).
- [Screenshot: clearly labeled synthetic alert](https://alikirik84.github.io/alisel-liquidity-risk-radar/screenshots.html#sample-alert).
