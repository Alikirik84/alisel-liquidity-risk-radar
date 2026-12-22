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

## Withdrawal evidence (optional)

In the local/live dashboard, the Evidence column explains the USD/volume rule and the two observation times. For live alerts, opt in with `RADAR_SOLANA_EVIDENCE=1` and click **Check Solana (Orca)**. This sends a read-only request to Solana's public mainnet RPC. No account, wallet or extra CoinGecko calls are needed. The check reads at most six recent signatures for the pool and looks for a finalized, successful top-level Orca Whirlpool LiquidityDecreased event with a positive token outflow and a matching pool and time window. Supported events link to Solana Explorer.

This is not a full transaction history, a guarantee that no withdrawal occurred, or proof that an observed withdrawal caused the USD change. Other protocols, inner Orca invocations, unavailable records and missed events stay unconfirmed. The check is rate-limited and off by default. Sample data never calls RPC or shows a transaction link. The public historical preview does not run the live check.

Run the offline checks with `node --test test-evidence.mjs`.

## Offline replay and audit trail

Run `node replay.mjs --published index.html > replay-report.json` to reapply the alert rule to the public preview's archived deltas without API calls. This verifies rule application, not the raw historical feed. For chronological, separately captured input use `node replay.mjs --archive capture.json`. The JSON shape is `{snapshots:[{source,time,pools:[{address,name,reserve,volume}]}],transactions:[...optional getTransaction results]}`: time is Unix milliseconds, reserve and volume are USD; sources are `coingecko` or `sample` and cannot be mixed. Transaction records matched offline are explicitly archival, not independently verified by the command. The report keeps window, pool, trigger, missing baselines, and matching transaction provenance separate. Run `node --test test-evidence.mjs test-replay.mjs` for offline checks.

See [Radar readiness and release gates](RADAR-AUDIT.md) before treating the preview or PR as live evidence.

## Public demo and screenshots

- [Interactive demo](https://alikirik84.github.io/alisel-liquidity-risk-radar/). The hosted preview uses two timestamped CoinGecko Analyst observations, collected five minutes apart on 1 December 2026. 20 pool addresses matched; 17 had a usable comparison and 3 had a zero-volume baseline. None of the 17 crossed both thresholds.
- [Screenshot: verified Solana observations](https://alikirik84.github.io/alisel-liquidity-risk-radar/screenshots.html#verified-pools).
- [Screenshot: clearly labeled synthetic alert](https://alikirik84.github.io/alisel-liquidity-risk-radar/screenshots.html#sample-alert).
