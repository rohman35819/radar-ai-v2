# Pre-registration — Delisted-aware Quant strategy validation — 22 December 2026

Status: **PRE-REGISTERED BEFORE EXPERIMENTS**. No result has been produced under this protocol yet. Production threshold 0.65/0.60, active strategy, Kill Switch, Autonomy Stage and risk parameters are unchanged.

## Hypothesis (H1/H0)
- **H1:** a directional aggregation calibrated on a universe that includes delisted symbols produces a measurable, out-of-sample net expectancy > 0 with profit factor > 1.2 and max drawdown < 10% after fee/slippage/funding, and a confidence calibration error lower than the current composite.
- **H0:** no candidate meets those thresholds; the absence of a genuine signal is a strategy-design property, not a survivorship artifact.

## Dataset and period
- Source of identity: public Binance USD-M monthly kline archive (`data.binance.vision`) prefix listing, cross-checked against current `/fapi/v1/exchangeInfo` via the allowlisted proxy. The 418 archive symbols absent from the current 517-symbol eligible set are the delisted/removed cohort.
- Period: calendar 2025 monthly 1h closed candles, with early/late-month availability recorded per symbol. Any symbol without verifiable file + checksum is marked `DATA_UNAVAILABLE` and excluded — never treated as a valid result and never synthesized.
- Survivors: BTCUSDT, ETHUSDT, SOLUSDT as control. Delisted sample: drawn deterministically from the 418 cohort by ascending symbol name, first 12 symbols with verified data. Selection rule is fixed here before evaluation.

## Selection and method
- Fixed candidate set: `current`, `category_balanced`, `median_direction`, `momentum_regime`, `vol_scaled`, `risk_percentile` (definitions unchanged from PR #479). No parameter is fitted on validation or OOS.
- Listing/delisting risk: a symbol contributes only bars from months with verified archive data; a fixed 2% adverse return is charged on the last bar of a symbol's final available month to approximate abrupt delisting liquidity loss.

## Train / validation / OOS
- 4 walk-forward folds identical to PR #479: train Jan–Feb → Mar, Apr–May → Jun, Jul–Aug → Sep, Oct–Nov → Dec. 120 closed bars per month, 140-bar warmup from preceding data only, 12-bar forward horizon.
- OOS folds are never used to choose parameters. If a candidate is changed after seeing OOS, it is marked post-hoc and ineligible for promotion.

## Metrics and success criteria
Per method per split: signals, trades, net expectancy, profit factor, win rate, max drawdown, folds with signals. Calibration: reliability curve by |score| decile, Brier score, expected calibration error (ECE) using forward directional hit as binary outcome. Success requires **all**: OOS expectancy > 0, PF > 1.2, DD < 10%, ≥ 3 folds with signals, ECE lower than current, and no post-hoc parameter change.

## Stopping rules
- Stop a symbol after 3 failed data checks; record `DATA_UNAVAILABLE` with reason.
- Stop the experiment after the 4 pre-registered folds; no peeking-driven extension.
- Abort and report if any checksum mismatch, data synthesis, threshold change, production flag change, order path, withdrawal path or paid service is detected.

## Provenance
All results and the pre-registration hash are written to `nexus.quant_research_evaluations` with provenance refs prefixed `quant-prereg:` and `ON CONFLICT DO NOTHING`. The protocol document commit SHA is recorded in the evidence JSON.

## Safety
No live trading, order, testnet order, withdrawal, private-account access, threshold/strategy/control change, paid service. Worker remains simulation-only. Rp0.
