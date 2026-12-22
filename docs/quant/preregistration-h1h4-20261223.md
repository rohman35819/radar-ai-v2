# Pre-registration — H1 role/category reweighting + H4 real microstructure — 23 December 2026

Status: **PRE-REGISTERED BEFORE EXPERIMENT**. Production threshold 0.65/0.60, active strategy, worker, Kill Switch, Autonomy Stage and risk parameters unchanged. Rp0.

## Basis
RCA PR #485/#486 (`docs/quant/quant-forward-gate-rca-report-20261223.md`): 720 observations, `DIRECTION_NOT_CONFIRMED` 720/720, `RISK_FILTER_REJECTED` 720/720, `ORDERBOOK_LIQUIDITY_REJECTED` 648/720 from synthetic depth, 720/720 bars with opposing directional formula signs.

## Cohort and split (fixed before run)
- Reuse `docs/quant/quant-calibration-v2-evidence-20261222.json` symbol-disjoint split (12 train / 12 validation / 12 OOS symbols, drawn deterministically from 104 FULL_12 delisted + BTC/ETH/SOL).
- 4 time windows: 2025-03, 2025-06, 2025-09, 2025-12, 24 closed 1h bars each, warmup 140 prior closed bars, forward horizon 12.
- Real public data via allowlisted proxy: `/fapi/v1/klines`, `/fapi/v1/ticker/bookTicker`, `/fapi/v1/depth?limit=100`. No synthetic depth or ticker in H4 arms.

## Factorial arms (4)
- **A = baseline:** unmodified `engine.evaluateAll` composite × riskGate, synthetic microstructure (RCA reproduction).
- **B = H1 only:** reweighted directional score `sum(w' * normalized)/sum(w')` over SIGNAL/RET where `w' = w * 0.25` if `category='simulation_greeks_risk' && role='SIGNAL'`, else `w`; agreement gate requires ≥2 of 3 `categoryScores` with |score|>0.05 sharing sign, else direction=NEUTRAL; risk strength unchanged; synthetic microstructure.
- **C = H4 only:** unmodified composite with REAL proxy bookTicker/depth (microstructure computed exactly per `src/quant/quantEngine.ts`: maxSpreadBps 10, minBookLiquidityUsd 250,000).
- **D = H1 + H4:** both corrections together.

## Metrics and success criteria
Per arm/fold/group: bars, signals passing unchanged 0.65 confidence and 0.60 risk, trade count, net expectancy, profit factor, win rate, max drawdown, liquidity rejection count, directional conflict shares (positive/negative/flat formula counts). Primary success: OOS expectancy > 0, PF > 1.2, DD < 10%, ≥2 OOS folds with signals, and liquidity rejection rate below baseline.

## Leakage controls
No parameter fitted on validation/OOS (H1 multiplier 0.25 and agreement rule fixed here). Symbol sets disjoint; time windows non-overlapping; horizon uses only future closed bars after signal.

## Checkpoint and provenance
4 parallel workers over disjoint (symbol, window) tasks; atomic checkpoint per task; resumable. Results to `docs/quant/quant-h1h4-evidence-20261223.json` and Supabase `nexus.quant_research_evaluations` with provenance `quant-h1h4:%`, `ON CONFLICT DO NOTHING`. Abort on checksum/proxy auth error, threshold/control change, or order path.
