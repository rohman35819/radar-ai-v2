# QuantFormulaEngine — Coverage Matrix

> Scope source: `docs/quant/QUANT_FORMULA_ENGINE_43_ALGORITHMS.md`, version 1.1.
> Source artifact: https://claude.ai/artifact/K3aWPmeisaiYUznhqS7zXW
> Baseline: 43 algorithms across A–G and a stated total scope of 228 formulas.
> **Audit state at creation: NOT_AUDITED.** No formula is marked implemented, tested, calibrated, or enabled until its current code path and evidence are inspected.

## Status definitions

| Status | Meaning | Minimum evidence |
|---|---|---|
| SPECIFIED | Present in the source specification | Algorithm/formula mapped to source section |
| IMPLEMENTED | Actual production/research code exists | File, symbol, input/output contract, call path |
| TESTED | Relevant automated tests pass | Test file/case and exact-head CI or reproducible local result |
| CALIBRATED_OOS | Parameters evaluated without look-ahead | Walk-forward split, dates, metrics, costs, sample size |
| ENABLED | Included in the intended runtime pipeline | Registry/feature flag and verified runtime path |

A formula can be IMPLEMENTED but not TESTED, CALIBRATED_OOS, or ENABLED. Never infer one state from another. Missing evidence means UNKNOWN / NOT_AUDITED, not PASS.

## Algorithm-level inventory (43)

| ID | Algorithm | Specification | Implementation | Tests | OOS calibration | Runtime |
|---|---|---|---|---|---|---|
| A1 | Completeness Gate | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| A2 | Sanity & Outlier Guard | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| A3 | Staleness Decay | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| A4 | Sample Sufficiency | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| A5 | Quality Score & Fallback Ladder | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| B1 | Normalisasi & Orientasi | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| B2 | Bobot Anti-Redundansi | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| B3 | Skor Domain | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| B4 | Penyeimbang Antar-Domain | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| B5 | Pemisahan Peran | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C1 | Rezim Trend vs Mean-Reversion | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C2 | Rezim Volatilitas (direvisi) | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C3 | Likuiditas | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C4 | Drawdown Governor (direvisi) | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C5 | Tail & Jump Risk | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C6 | Korelasi & Konsentrasi | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C7 | Risiko Derivatif | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| C8 | Combiner Risiko (direvisi) | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| D1 | Skor Arah | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| D2 | Konfluensi | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| D3 | Divergensi | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| D4 | Confidence | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| D5 | Kalibrasi Probabilistik | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| D6 | Meta-Label Gate | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E1 | Vol-Target (single-asset) | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E2 | Kelly Terkoreksi | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E3 | Ukuran Gabungan | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E4 | Slippage & Market Impact | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E5 | Portofolio | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E6 | Limit Derivatif & Opsi | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E7 | Circuit Breaker | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| E8 | Kontrol Turnover | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| F1 | Update Inkremental O(1) | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| F2 | DAG Dependensi & Cache | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| F3 | Penjadwalan Bertingkat | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| F4 | State Summary & Visual Ringan | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| G1 | Konflik Sinyal Ekstrem | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| G2 | Stabilitas Temporal | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| G3 | Pembatas Noise | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| G4 | Reliabilitas & Karantina Formula | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| G5 | Anti-Overfitting Update Bobot | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| G6 | Guard Look-Ahead & Time Alignment | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |
| G7 | Output Contract & Sanity | SPECIFIED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED | NOT_AUDITED |

## Required per-formula ledger (228-formula expansion)

The algorithm table above is the 43-algorithm control view, **not** a substitute for the 228-formula ledger. During code audit, expand every formula explicitly named or counted by the source into one row with these fields:

- Stable formula ID and exact source name/category/role.
- Required input type(s): OHLCV, RET, PAIR, DERIV, OB, OPT, TRADES, EQ.
- Exact implementation file, exported symbol, call site and registry entry.
- Output units/range, warm-up/sample requirements, missing-data and fallback behavior.
- Status fields defined above, each with its own evidence.
- Test name, edge cases and exact commit/CI run.
- OOS calibration window, walk-forward folds, leakage controls, transaction-cost assumptions, metrics and reviewer.
- Runtime feature flag and whether output is SIGNAL, RISK_FILTER, or SIZING.

Do not invent formula IDs or claim a count distribution by algorithm before extracting and reconciling the complete 228-item list from the source specification and existing registry. Record unresolved count/name discrepancies explicitly.

## Mandatory audit order

1. Read the live Quant Trading page, registry, engine, Python modules, API routes, tests and current branch/PR state.
2. Extract the 228 source formula entries and map each to one or more of A1–G7 and the source's eight categories.
3. Search current code for exact symbols and call paths; distinguish a reusable library function from an actually wired runtime formula.
4. Populate the 228-row ledger with evidence; no evidence means NOT_AUDITED.
5. Implement missing formulas in bounded slices, preserving existing features and interfaces.
6. Add unit, integration, edge-case, no-look-ahead and deterministic replay tests.
7. Run walk-forward out-of-sample calibration with realistic fees, spread, slippage and funding; never tune on the final holdout.
8. Enable only after QA and risk gates; paper/research first. Live trading and withdrawals remain OFF and require separate explicit BOS authorization.

## Known source-level correction invariants

- C2 must not duplicate E1 volatility targeting.
- B4 cap must remain feasible for fewer than four active domains.
- C4 Ulcer factor must affect final drawdown reduction and be consumed by C8.
- C8 must renormalize only applicable risk components; correlation applies only in portfolio mode.
- D4/G2 must use Conf_pre to avoid circular confidence/stability dependency.
- E1 and E5 must not double-scale single-asset/portfolio exposure.
- F4 additive contribution must reference D_base; later multipliers stay separate.

## Change log

- 2026-12-02: Initial 43-algorithm coverage control created from the BOS-supplied v1.1 specification. All implementation/test/OOS/runtime states intentionally remain NOT_AUDITED pending repository code inspection.
