# CS-RV-1 — Cross-Sectional Relative Value Screening: NO-GO (31 December 2026)

> Pre-registered before execution: `docs/quant/preregistration-cs-rv-1-20261231.md`
> (registration SHA256 `ab5f4b368fdae3e5c3ee79824340a3ca4b54cf1f22d639a330c959daf9907777`).
> Evidence: `docs/quant/quant-cs-rv-1-evidence-20261231.json`.
> Offline isolated research, Rp0. No production DB mutation, deploy, migration,
> order, testnet order, withdrawal, threshold/strategy/control/RLS/permission change.

## 1. Hypothesis & distinctness

All prior NO-GO tracks tested **absolute directional** alpha per symbol. CS-RV-1 is
the first **cross-sectional relative-value / rank rotation** test on the three
liquid USDT perps (BTCUSDT/ETHUSDT/SOLUSDT): 24h relative return z-score and
relative spot taker-flow z-score must agree in sign (|z|≥0.5) under a
past-only dispersion regime, with unchanged gates `|S|≥0.65` and `risk≥0.60`.

## 2. Data & execution (bounded screening)

- 36 official `data.binance.vision` archives (6 months × 3 symbols × futures/spot),
  **36/36 `.CHECKSUM` verified**; 459 aligned daily H1 decisions
  (train 153 / validation 78 / OOS 153 / holdout 75), `alignment_fail=0`,
  `no_leak_fail=0`. Timestamp-unit normalization (ms vs µs spot archives) applied
  in the screening script only.
- Identical pre-registered formulas, splits, ATR14 TP=2R/SL=1R pessimistic
  SL-first payoff, and costs (fee+slippage 0,0006 + funding 0,0001/3×H; paper
  parity 0,0010 + 0,0004). Independent train-fitted 3-feature adverse-tail risk.

## 3. Results

| Split | n | Direction AUC | Risk AUC | Gate signals (`|S|≥0.65 ∧ risk≥0.60`) | Trades |
|---|---:|---:|---:|---:|---:|
| train | 153 | 0.431373 | 0.637377 | 0 | 0 |
| validation | 78 | 0.472633 | 0.534954 | 0 | 0 |
| OOS | 153 | 0.500000 | 0.508515 | 0 | 0 |
| holdout | 75 | 0.456800 | 0.497678 | 0 | 0 |

- `max |S_raw| = 0.385560` across all 459 decisions — nowhere near the unchanged
  0,65 gate; 0 gate signals on train+validation+OOS+holdout; 0 expectancy/PF/t-stat
  (undefined, not fabricated).
- Risk model OOS AUC 0.5085 < 0.55 required; directional AUC ≤0.50 in every
  out-of-sample split.

## 4. Decision

**NO-GO**, per the pre-registered screening abort rule (0 gate signals on
train+validation+OOS → stop without the 105-month full fetch). No parameter
tuning, no OOS reselection, no threshold reduction. Consistent with the
§§310–313 cross-experiment conclusion: absence of intrinsic predictive edge,
not an implementation or data-parsing defect.

## 5. Safety & next

Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, Kill Switch,
Autonomy Stage, RLS/permissions, `paper_trade=false`, `execute_trade=false`,
`withdraw=false` unchanged. 0 real `ACCEPTED` signals, 0 real paper plans/fills.
Paper trading automation remains **BLOCKED**. Next research path requires a new
pre-registration with a genuinely different, evidence-backed mechanism; or BOS
may maintain fail-closed proposal-only.
