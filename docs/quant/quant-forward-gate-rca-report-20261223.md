# Root-cause analysis — 4 methods, 0 signals on 10 symbols × M30/H1/H4 — 23 December 2026

Real public USD-M data via allowlisted proxy. Threshold unchanged 0.65/0.60. No fabricated signal, no strategy/threshold change. Evidence: `docs/quant/quant-forward-gate-rca-20261223.json` (30 combinations × 24 closed bars = **720 bar observations**).

## 1. Gate failure counts and reasons (per observation)

| Gate / blocker | Failures / 720 | Classification |
|---|---:|---|
| `DIRECTION_NOT_CONFIRMED` | **720 (100%)** | strategy / consensus |
| `RISK_FILTER_REJECTED` | **720 (100%)** | strategy / risk aggregation |
| `ORDERBOOK_LIQUIDITY_REJECTED` | **648 (90%)** | research microstructure artifact (synthetic depth in diagnostic, not live book) |
| `MARKET_DATA_STALE`, `FORMULA_COVERAGE_INSUFFICIENT`, `FORMULA_HISTORY_WARMUP_REQUIRED`, `SPREAD_FILTER_REJECTED`, `TRADE_PLAN_INPUTS_UNAVAILABLE`, `TICK_SIZE_UNAVAILABLE` | **0** | all passed |

Per-timeframe identical pattern: M30, H1, H4 each 240 bars, all 240 fail direction and risk, 216 fail synthetic liquidity. Full per-symbol/timeframe/method/gate matrix is in evidence JSON `failure_matrix`.

## 2. Separating causes

- **Data quality:** passed. Real klines/ticker; freshness, coverage, history, spread, plan inputs and tick-size gates failed 0/720. Spread filter passed on every bar.
- **Trend direction:** 720/720 `NEUTRAL`. Composite range **−0,3883 … +0,4050**; 0 bars with `|composite| >= 0,65`.
- **Indicator confirmation / confidence:** directional formulas split across 720 bars: 23.374 positive, 25.748 negative, 17.838 flat (≈32,4% / 35,8% / 24,8% per bar). **720/720 bars have both positive and negative directional formulas** — direct evidence of mutual cancellation.
- **Risk score:** 0,4276 … 0,5705; **0/720** reached 0,60. Risk aggregation is a second independent blocker.
- **Strategy:** root cause. Current max |score| 0,2975; category_balanced 0,3407; median_direction 0,6419 (0 passing); momentum_regime 0,6963 with **43/720 passing direction but 0/720 passing risk** → all four methods yield 0 signal-ready.

## 3. Warm-up and 24-bar lookback adequacy
- Minimum closed bars available per evaluation: **276** (> 140 warmup + 24 lookback = 164).
- Average evaluated formulas: **147,66 / 200 (73,8%)**, above the 55% coverage gate; `FORMULA_HISTORY_WARMUP_REQUIRED` failed **0/720** because engine `config.warmupBars = 20`.
- A stricter custom 140-sample readiness count was 0/720; that is a diagnostic threshold, not an engine gate and not evidence of insufficient warm-up.
- Conclusion: **24 bars are sufficient for warm-up/coverage**; the failure is not lookback starvation. (24 bars is short for regime inference, which is a separate calibration limitation, not a gate failure.)

## 4. Method-by-method failure
| Method | Direction pass | Risk pass | Signal-ready | Max abs score |
|---|---:|---:|---:|---:|
| current | 0/720 | 0/720 | 0 | 0,2975 |
| category_balanced | 0/720 | 0/720 | 0 | 0,3407 |
| median_direction | 0/720 | 0/720 | 0 | 0,6419 |
| momentum_regime | 43/720 | 0/720 | 0 | 0,6963 |

All four are jointly nullified by risk gating, while three also fail direction outright.

## 5. Testable hypotheses (isolated, no production change)
- **H1 (roles/weights):** down-weight or separate `simulation_greeks_risk` formulas registered with `SIGNAL` role; require ≥2 of 3 category scores to agree in sign before computing composite.
- **H2 (risk aggregation):** replace weighted mean of [0,1] risk-safety scores with a calibrated percentile/max aggregation fitted on train symbols only.
- **H3 (regime conditioning):** gate direction by volatility/trend regime estimated on ≥140 bars, not 24.
- **H4 (real microstructure):** rerun with live proxy depth/bookTicker to remove the 90% synthetic liquidity artifact before judging data quality.

## 6. Single highest-value next experiment
**Pre-register H1 + H4 on symbol-disjoint 104-full-delisted + 3 survivors, with real proxy depth/bookTicker.** It attacks both the 100% directional cancellation and the 90% synthetic-liquidity artifact in one controlled run, keeping the unchanged 0,65/0,60 gates as evaluation criteria. Estimated cost: ~250 public proxy requests, 36–60 symbols × 4 folds × 120 bars × 200 formulas on 4 parallel workers ≈ **25–40 minutes compute, Rp0**. No production deployment or threshold change.

## 7. Safety & status
Worker simulation active; Kill Switch false, paused false, Autonomy Stage 1, `execute_trade=false`, `withdraw=false`. No order/Testnet/withdrawal/private account/paid service. Paper Trading remains **BLOCKED** until a genuine `ACCEPTED` signal and production virtual-position E2E are proven.
