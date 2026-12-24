# Pre-registration — Directional horizon & label audit — 25 December 2026

Status: **PRE-REGISTERED BEFORE EXECUTION**. Offline research only. Production threshold confidence ≥0,65 and risk ≥0,60, active strategy, risk parameters, Kill Switch, Autonomy Stage, worker and safety flags unchanged. Rp0, no order.

## Basis
PR #495/#496 (structural alpha): 58 alpha-only formulas, 3.075 daily H1 decisions (BTC/ETH/SOL, 2024–2026), 0 OOS/forward signals, negative calibration slope. This audit tests whether the failure is caused by (a) label/alignment defect, (b) 12-bar horizon mismatch, or (c) absence of intrinsic alpha predictive power.

## 1. Label & alignment audit (fixed checks)
For every decision bar i (last closed H1 bar of each UTC calendar day, `closeTime < now`):
- Signal/alpha features use **only closed bars ≤ i** (`candles.slice(0, i+1)`), warmup 140 prior closed bars strictly before i.
- Entry reference = **open of bar i+1** (first bar after decision); target close = **close of bar i+H**; raw directional return `r_H = (close_{i+H} - open_{i+1}) / open_{i+1}`; net directional outcome `sign(A) * r_H - fee_slippage(0.0006) - funding(0.0001/3 * H)`.
- Label audits: verify `openTime(i+1) == closeTime(i)+1`, `closeTime(i+H) >= openTime(i+1)+(H-1)*3600000`, no overlap between warmup window and target bars, no future bar used in alpha or risk features, and calibration fitted only on train. Any violation aborts.

## 2. Fixed alternative horizons
`H ∈ {3, 6, 12, 24, 48}` H1 bars. Horizon selection uses **train + validation ONLY** by validation balanced accuracy and net expectancy after costs; the chosen horizon is frozen before OOS. OOS is a single final evaluation and is never used to choose or tune any horizon, formula, or calibration.

## 3. Splits & metrics
Temporal splits: train 2024, validation 2025 H1, **OOS 2025 H2–2026 H1 (untouched until freeze)**, holdout 2026 H2. Primary alpha `A` = 58-formula structural alpha (PR #495), confidence `|A|` gate ≥0,65, risk `riskFilterStrength` gate ≥0,60 (both unchanged). For each horizon and split report:
- directional accuracy (sign(A) vs sign(r_H)) on all decisions,
- balanced accuracy (mean of up-move and down-move recall),
- LONG-only and SHORT-only accuracy/net expectancy,
- per symbol (BTC/ETH/SOL), per timeframe (H1 primary; M30/H4 descriptive on last 6 months), per regime (low/mid/high vol from trailing 140),
- calibration reliability/Brier/ECE using train-fitted logistic on validation-selected setting,
- net expectancy after fee/slippage/funding, win rate, profit factor, max drawdown for gate-passing signals,
- rejection reason counts (confidence / risk / both).

## 4. Decision rule
- Label fault: timestamp/alignment or leakage audit fails.
- Horizon mismatch: validation selects a horizon ≠12 with materially higher balanced accuracy AND OOS confirms positive net expectancy at frozen horizon.
- No alpha predictive power: near-50% directional/balanced accuracy across all horizons and splits, no gate-passing OOS signals.

## 5. Provenance & safety
Data: official checksum-verified USD-M monthly 1h klines 2024-01…2026-11 (105 files), 3 parallel workers with atomic per-(symbol,month) checkpoints. Results to `docs/quant/quant-horizon-diagnosis-evidence-20261225.json` and Supabase `nexus.quant_research_evaluations` provenance `quant-horizon:%`, `ON CONFLICT DO NOTHING`. Abort on checksum/label violation, OOS peeking, threshold/control change or order path.
