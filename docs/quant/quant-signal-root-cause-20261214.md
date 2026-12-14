# Quant signal root-cause audit and self-benchmark fix — 14 December 2026

Scope: `feat/quant-signal-root-cause-20261214` from `develop` `8d1ec62c` (post PR #415).
Read-only public market data and checksum-verified local fixtures only. No
threshold, Kill Switch, autonomy stage, capability, production migration, Edge
deploy, order, testnet order or withdrawal was changed. Rp0 unchanged.

## 1. Where NO_SIGNAL actually comes from

Runtime reproduction on fresh public Binance klines (`data-api.binance.vision`,
300 closed bars, BTCUSDT/ETHUSDT × M5/H1/H4/D1) with the real
`src/quant/quantEngine.ts` and `supabase/functions/nexus-quant-agent/signal.js`:

| Quantity | Observed | Gate |
|---|---|---|
| `compositeAlphaScore` | −0.2978 … +0.3126 | `abs >= 0.65` required |
| `riskFilterStrength` | 0.417 … 0.584 | `>= 0.6` required |
| evaluated formulas | 147–154 of 200 | coverage passes |
| active directional formulas | 74–77 | roughly balanced sign counts |
| signal state | `NO_SIGNAL` in every observed combo | blockers `DIRECTION_NOT_CONFIRMED`, `RISK_FILTER_REJECTED` |

The engine averages ~74 heterogeneous directional formulas (momentum vs mean
reversion vs stat-arb) with `tanh(zScore)` normalization; they cancel, so the
composite is a consensus/breadth statistic whose practical range is far below
the unchanged 0.65 threshold. `riskFilterStrength` is the weighted mean of 61
in-contract `[0,1]` risk-safety scores centred near 0.5; requiring >= 0.6 is a
second independent above-average condition. This is a strategy-design result,
not a parsing bug. No threshold was lowered to manufacture a transaction.

ICT is **not** the failing stage. The same fresh data produced
`SIGNAL_READY` for BTCUSDT M5/M15/W1, ETHUSDT M5/M15, SOLUSDT M5/M15/H1/W1
with scores 65–75. The earlier `NO_SIGNAL` observations came from specific
fixtures/timeframes with incomplete confluence, not from a broken detector.

## 2. Concrete bug fixed: self-referential benchmark/peer

`nexus-quant-agent/index.ts` supplied BTCUSDT's own candles as
`benchmarkCandles` and included the target in `peerCandles`. For a self-series
`correlation = 1`, so `rolling_correlation_risk_filter`,
`spearman_rank_correlation_risk_filter`, `kendall_tau_correlation_risk_filter`,
`distance_correlation_risk_filter`, `mutual_information_risk_filter` and
`lead_lag_correlation_risk_filter` were structurally pinned to ~0 and counted as
risk evidence. `scripts/paper-mvp.mjs` had the same defect for ETHUSDT, and
`scripts/ict-quant-paper-cycle.mjs` fetched only 250 candles while the engine
registers two Batch42 SIZING formulas requiring 257 (the Edge runtime already
uses `CANDLE_FETCH_LIMIT = 300`).

Fix (additive, fail-closed):
- `src/quant/benchmark-input.mts` + Edge mirror
  `supabase/functions/nexus-quant-agent/quant/benchmark-input.mts`:
  `selectExternalBenchmark()` excludes the target from benchmark/peers, prefers
  BTC for non-BTC targets and ETH for BTCUSDT, and returns `null` when no
  external series exists so callers fail closed.
- All three Quant consumers use it; unavailable external benchmark →
  `QUANT_EXTERNAL_BENCHMARK_UNAVAILABLE` (503) with no analysis.
- The cycle driver now shares the 300-candle cap with the Edge runtime.
- Each response/evidence record reports `benchmark.symbol`, `source` and
  `self_excluded`.

## 3. Before/after evidence (reproducible)

`node scripts/quant-signal-evidence.mjs` replays the sha256/provenance-checked
public 5m fixtures with the real engine and unchanged gates:

| Symbol | before: zero-pinned correlation filters | after | before/after composite | before/after risk |
|---|---|---|---|---|
| BTCUSDT | 6 | 0 | 0.107923 / 0.101903 | 0.525746 / 0.524861 |
| ETHUSDT | 6 | 0 | 0.076977 / 0.083762 | 0.523073 / 0.517776 |

Output: `docs/quant/benchmark-signal-evidence.json`. The degenerate inputs are
gone, but the unchanged direction/risk gates still reject both fixtures; no
signal was fabricated and no paper entry was opened.

Fresh-data ICT scan and paper drills (separate runtime checks):
- ICT SIGNAL_READY on BTCUSDT/ETHUSDT/SOLUSDT M5/M15 (see section 1).
- `paper-mvp --mode=drill --variant=tp`: equity 10041.974304287913,
  realised +41.974304287914116, 3 staged legs, 0 stale open positions.
- `paper-mvp --mode=drill --variant=sl`: equity 9979.01209798804,
  realised −20.98790201195984, 1 SL leg.
- Both drills: `execute_trade=false`, `withdraw=false`, `live_trading=false`,
  `autonomy_stage=1`, `daily_budget_usd=0`, 0 exchange/testnet orders.
  These are explicitly labelled `TECHNICAL_DRILL_FIXTURE`, not real signals.

## 4. Validation status and blockers

- Strategy metrics on checksum-verified public OHLCV (2000 bars, BTC/ETH M5):
  0 signals, 0 closed trades → win rate / profit factor / expectancy /
  max drawdown are **undefined**, not "profitable". Fees 4 bps and slippage
  1 bps per side are modelled in the drill accounting only.
- W1 is supported by the ICT scanner but is **not** a Quant `TimeframeId`
  (`M5/M15/M30/H1/H4/D1`); W1 cannot be evaluated by the Quant engine.
- The full DB chain still requires a fresh queued ICT bridge task and an
  allowlisted futures proxy; `fapi.binance.com` is unreachable from this
  environment, so no new ACCEPTED decision could be produced here.
- No Rust toolchain/Cargo lane exists in the repository; the Rust Quant
  migration remains a BOS architecture decision. New helper parity is asserted
  between the browser and Edge selectors instead of silently deleting old code.

## 5. CI evidence

Exact-head CI at commit `a5f144387f6443e130a692cc628d19be238f55f7`: RADAR AI tests run [49251627749](https://github.com/rohman35819/radar-ai-v2/actions/runs/49251627749) SUCCESS, security scans [49251627859](https://github.com/rohman35819/radar-ai-v2/actions/runs/49251627859) SUCCESS, browser bundle [49251628103](https://github.com/rohman35819/radar-ai-v2/actions/runs/49251628103) SUCCESS, branch-source policy SUCCESS. Local `npm test` 798/798, strict TypeScript 5.9.3 clean. PR #416 is MERGED to `develop` as merge commit `ab50e87b11ef6e6f46dbf19504ac45ffcb7c4555`; post-merge develop runs 49252413743 (tests) and 49252413895 (security) are SUCCESS. No production deploy, migration apply, scheduler/worker flag, order or withdrawal followed from this merge. A documentation-only head change must be rechecked on its own exact SHA.

## 6. Next actionable task

With BOS approval, deploy the corrected Quant Agent + an approved migration
0021/Edge worker and let a fresh ICT SIGNAL_READY produce a genuinely ACCEPTED
decision, then run the disposable-DB paper entry and staged exits. Without such
a decision, continue reporting NO_VALIDATED_PROPOSAL rather than weakening
gates.
