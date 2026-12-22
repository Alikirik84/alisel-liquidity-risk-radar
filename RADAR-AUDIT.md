# Radar readiness and release gates

Scope: standalone Solana Liquidity Risk Radar; no Spot Worker, Binance TR or live orders.

| Surface | Present | Not established |
| --- | --- | --- |
| Default branch | CoinGecko Solana pools, two saved observations at a time; join by pool address; illustrative USD-reserve and trailing-volume stress threshold | Current authenticated live feed was not run in this audit; a USD drop does not identify a withdrawal |
| Public GitHub Pages source | Two timestamped historical observations; row evidence is summary/deltas, not original provider responses | No live monitoring on that page |
| Draft PR | On-demand, bounded Orca check; matching successful top-level program event in a finalized transaction; show explorer link separately from stress | A real finalized transaction RPC payload was not obtained and passed through the implementation; no proof for other protocols or all Orca withdrawals |
| Offline replay | Same alert rule as the app; chronological comparisons; no live requests; report records gaps, alert decisions and any matching supplied transaction payload | No validated alert precision, recall, or production readiness |
| History | Replay JSON is an exportable audit trail | No persistent live review queue or notifications |

## What we took from the five projects

1. Luminol: attach direct transaction evidence to a finding rather than relying on a graph.
2. Solana Surveillance: record why a finding is absent, unconfirmed, or corroborated and preserve the interval. Keep the live review queue as a separate follow-on after validation; no regulatory reporting workflow.
3. The House: never turn missing coverage into a zero or a negative label. Future calibration must use multiple pools and time windows, not a single successful anecdote.
4. Lightout: freeze thresholds (20% USD reserve decline, 30% five-minute volume rise, 30-minute maximum gap) before replaying evaluation windows. A detected withdrawal alone does not prove the market-stress rule should have fired.
5. MEV Atlas: distinguish replay from live with dated inputs and a machine-readable output; do not depend on the competitor's private dataset.

## Readback and release blockers

- Public archived deltas: 20 matched addresses; 17 usable, 3 zero-volume baselines; 0 stress alerts. This is a rule replay, not an independent measurement of false alarms or a source-data recheck.
- The offline suite covers synthetic positives, wrong-pool/program negatives, failed/truncated transactions, stale windows and data gaps. It does not simulate a trade or certify detection in production.
- Positive example candidate: [Orca decrease-liquidity transaction](https://explorer.solana.com/tx/V6iVuEcUGSpkN3dxm3kfpgHjfrtennXv6sdW4h6BoaRe9nJ9Ud6gzmPuJ1cUSSoBewjaup22cnnV4ML5FnhFgZ3). A public index labels the instruction; obtain the finalized RPC result and before/after observations for the same pool before accepting it as an end-to-end case.
- Negative evaluation case still needed: dated before/after observations for a falling USD pool price, plus adequate same-window records to establish no supported withdrawal. A single swap, no RPC answer, or a bounded scan that finds nothing is not a negative label.
- No merge or deployment until the release checks above are complete.
