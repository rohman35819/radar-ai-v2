# Permanent Baseline — Quant Strategy Redesign Research — 26 December 2026

**Status: PERMANENT COMPARISON BASELINE (read-only; no production parameter changed).**

## Production gates (unchanged)
- `signalThreshold = 0.65` on `|compositeAlphaScore|` ∈ [-1, 1] (`src/quant/quantEngine.ts:194,1049-1054`).
- `riskFilterStrength ≥ 0.60` on [0, 1] (`src/quant/quantEngine.ts:1045-1047`).
- Direction = `LONG` if score ≥ 0.65, `SHORT` if ≤ −0.65, else `NEUTRAL`; `riskGate = 0.5 + 0.5 * riskFilterStrength`.
- Runtime controls verified READ-ONLY (`51902262536`): `worker_enabled=true`, `paused=false`, `kill_switch=false`, `autonomy_stage=1`, `daily_budget_usd=0`, `max_concurrency=1`; `paper_trade=false`, `execute_trade=false`, `withdraw=false`; live trading OFF; Paper Trading BLOCKED.

## Nine closed free-public-data research tracks (NO-GO)
| # | Track | PR | Evidence headline |
|---|---|---|---|
| 1 | Calibration v2 symbol-disjoint | #483 | 3.936 samples, 0 OOS signals, Brier 0.230327, slope −0.073212 |
| 2 | Forward gate RCA | #485 | 720/720 direction & risk reject; 720/720 formula sign conflict |
| 3 | H1+H4 factorial | #487 | 3.456 bars, 0 signals; real liquidity 228/3031 |
| 4 | H1b rolling z-score | #489 | 1 losing train signal (−0.00227711), 0 validation/OOS |
| 5 | H2+H3 multi-year | #492 | 3.045 decisions, 0 signals all arms/splits/regimes |
| 6 | Structural alpha ablation | #495/#496 | 58 alpha-only formulas, 3 stages, 0 OOS/forward signals |
| 7 | Directional horizon & label | #497/#498 | `LABEL_INTACT`; H3–H48 0.40–0.51 accuracy; 0 signals |
| 8 | New alpha sources S1–S4 | #500/#501 | OOS t=0.321, risk AUC 0.482; NO-GO |
| 9 | DPFA-1 derivatives/funding | #502/#503 | val +0.0002 over `alpha0_only`; OOS AUC 0.4839, 0 signals |

Immutable machine baseline: `docs/quant/quant-free-alpha-closure-evidence-20261226.json` (9/9 verified, 0 issues), Supabase `nexus.quant_research_evaluations` 74 rows / 74 distinct provenance (idempotent), read-only production snapshot `docs/quant/audit-readonly-prod-20261226.sql` run `51902262536`: 517 universe scan (0 PASS), 23.804 ICT results (6.688 `SIGNAL_READY` across M5/M15/H1/H4/D1/W1), **0 `quant_ict_quant_decisions`**, 4.450 succeeded `quant.analyze`, 1 paper account / 0 fills, 171.433 audit events.

## Baseline performance used for redesign comparison
- Baseline `A0` = weighted tanh composite of the 58 alpha-eligible formulas (PR #495/#497) on BTCUSDT/ETHUSDT/SOLUSDT daily last-closed H1 decisions 2024-01..2026-11 (3.075 decisions: train 1.047 / val 525 / OOS 1.059 / holdout 444), entry `open(i+1)`, target `close(i+12)`, fee+slippage 0.0006 + funding 0.0004.
- Measured OOS directional AUC ≈ 0.503–0.507, max |A0| ≈ 0.5501 (0/3.075 ≥ 0.65), 0 gate-passing signals, 0 trades; risk gate pass rare; calibration near coin-flip.
- Any redesign must be compared against **both** `A0` raw baseline and calibrated `alpha0_only` reference on the **same splits, costs and unchanged 0.65/0.60 numeric gates**; OOS is never used to select or tune.
