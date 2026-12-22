# Pre-registration — symbol-disjoint calibration design — 22 December 2026

Status: **PRE-REGISTERED BEFORE EXPERIMENT**. Production threshold 0.65/0.60, active strategy, worker and all safety flags unchanged.

## Audit basis
`docs/quant/delisted-universe-audit-20261222.json`: 418 delisted/removed symbols classified into FULL_12 = 104, PARTIAL = 44, NO_2025_DATA = 270; 44 have ambiguous identity flags (numeric scaled unit, short base, or equity-like token). Source: public Binance USD-M monthly 1h archive (`data.binance.vision`), 333,419 zip keys enumerated. No synthetic data.

## Hypothesis
- **H1:** a calibration model fitted on a symbol-disjoint, delisted-inclusive training set produces a lower out-of-sample Brier / ECE than the uncalibrated current composite, and a directional candidate achieves positive net expectancy after fee/slippage/funding/delisting risk.
- **H0:** neither holds.

## Dataset and splitting (both time AND symbol)
- Cohort: 104 FULL_12 delisted symbols + 3 survivor controls (BTC/ETH/SOL) = 107. Deterministic sha256(symbol + 'calib-v2-20261222') ordering splits **symbols** into 60% train, 20% validation, 20% OOS, disjoint.
- Time split within each symbol: train = Jun–Jul 2025, validation = Aug–Sep 2025, OOS = Oct–Dec 2025. 60 closed 1h bars/month, warmup 140 prior closed bars (same time boundary), 12-bar forward horizon.
- A symbol lacking any required month is marked `DATA_UNAVAILABLE`, never imputed.
- Costs: fee 4 bps/side + slippage 1 bps/side (0.06% round trip), funding 0.01%/8h (0.0000333/bar), delisting shock 2% on the last bar of a delisted symbol's final available month.

## Calibration design
Fit a 1D logistic model `P(hit) = sigmoid(a + b*|score|)` on **train symbols × train months** only. Select between logistic, isotonic-like binned, and constant 0.5 on **validation symbols × validation months** by Brier score. Freeze the chosen calibration, then evaluate once on **OOS symbols × OOS months**: reliability curve (10 bins), Brier score vs 0.5 baseline, expected calibration error (ECE).

## Candidates
Fixed set from PR #479/#481: `current`, `category_balanced`, `median_direction`, `momentum_regime`, `vol_scaled`, `risk_percentile`. No parameter is fitted on validation or OOS.

## Metrics and success criteria
Per method/split: signals, trades, net expectancy, profit factor, win rate, max drawdown. Success requires OOS expectancy > 0, PF > 1.2, DD < 10%, and calibrated Brier strictly better than baseline with ECE < 0.05. Any post-hoc change invalidates promotion.

## Stopping rules
Stop a symbol after 3 download/checksum failures. Stop after the pre-registered single OOS evaluation; no repeated peeking. Abort on checksum mismatch, synthesized data, threshold/control change or order path.

## Provenance
Results, metadata and protocol hash written to `nexus.quant_research_evaluations` with `quant-calib:%` provenance and `ON CONFLICT DO NOTHING`. Rp0.
