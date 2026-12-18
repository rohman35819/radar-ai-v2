# Quant strategy validation — 18 December 2026 (research only)

Status: Paper Trading remains **BLOCKED**. No production threshold, strategy, control, flag, migration or deploy was changed. No fixture is treated as a real signal.

## Dataset and method

- Official Binance USD-M monthly 1h klines, checksum-verified: BTCUSDT/ETHUSDT/SOLUSDT, 2025-01, 744 closed bars each (`.zip` SHA-256 verified against `.CHECKSUM`).
- Real `QuantFormulaEngine` and unchanged `buildQuantSignal` gates: composite `0.65`, risk `0.60`.
- Engine warmed on 140 closed bars; microstructure deterministically derived from closed candles and explicitly labelled research-only; fee 4 bps/side, slippage 1 bps/side, $1,000 notional, 12-bar horizon, staged TP30/30/40 + SL.
- Reproducible script: `scripts/quant-strategy-validation.mjs`; full evidence: `docs/quant/quant-strategy-validation-evidence.json`.

## Formula audit by group (200 formulas, identical registration in all three symbols)

| Category / role | Count | Mean normalized (BTC) | Positive share | Interpretation |
|---|---:|---:|---:|---|
| `return_momentum_volatility/SIGNAL` | 38 | +0.0346 | 0.522 | mildly bullish, near-balanced |
| `return_momentum_volatility/RET` | 2 | −0.0341 | 0.474 | small counterweight |
| `mean_reversion_statarb/SIGNAL` | 18 | +0.0411 | 0.411 | opposing sign share 0.365 — cancels momentum |
| `mean_reversion_statarb/RISK_FILTER` | 6 | +0.3455 | 0.789 | central ~0.35, far below 0.60 |
| `mean_reversion_statarb/SIZING` | 4 | +0.0180 | 0.046 | mostly null |
| `simulation_greeks_risk/SIGNAL` | 35 | +0.0037 | 0.262 | mostly null/near-zero |
| `simulation_greeks_risk/RISK_FILTER` | 80 | +0.3899 | 0.718 | central ~0.39, far below 0.60 |
| `simulation_greeks_risk/SIZING` | 17 | +0.2634 | 0.562 | sizing only, never directional |

The 80-formula `simulation_greeks_risk/RISK_FILTER` block dominates risk weighting; its mean (~0.35–0.39) pulls aggregate risk strength below the unchanged 0.60 gate. Momentum and mean-reversion SIGNAL groups have opposite sign distributions of similar magnitude, so the weighted directional mean cancels. This is the concrete reason consensus direction fails — not a parsing or data bug.

## Gate failure counts (1,776 evaluated bars; unchanged gates)

| Method | Direction pass | Risk pass | Both pass | Direction-only fail | Risk-only fail | Both fail |
|---|---:|---:|---:|---:|---:|---:|
| current composite | 0 | 30 | 0 | 0 | 30 | 1,746 |
| median of directional | 3 | 30 | 0 | 30 | 3 | 1,743 |
| category-balanced | 0 | 30 | 0 | 30 | 0 | 1,746 |
| category-majority | 0 | 30 | 0 | 30 | 0 | 1,746 |

All non-direction/risk gates (freshness, coverage, history, tick size, spread, liquidity, trade-plan inputs) pass on every evaluated bar.

## Backtest comparison (fees, slippage, drawdown included)

| Method | Real signals (with 0.60 risk gate) | Trades | Win rate | Profit factor | Expectancy | Max DD |
|---|---:|---:|---:|---:|---:|---:|
| current | 0 | 0 | undefined | undefined | undefined | $0 |
| median | 0 | 0 | undefined | undefined | undefined | $0 |
| category-balanced | 0 | 0 | undefined | undefined | undefined | $0 |
| category-majority | 0 | 0 | undefined | undefined | undefined | $0 |

Hypothetical **risk-gate-off** research only: median produced 3 trades (3 wins, expectancy +$25.80, profit factor undefined, max DD $0), but all three occurred on bars where risk strength was **below** 0.60. With only 3 samples and a failed risk gate, this is not evidence of an acceptable strategy; it shows direction-only tuning would sacrifice risk control.

## Conclusion and recommendation

No tested composite method improves signal quality while preserving the unchanged 0.60 risk gate. All direction/risk failures are consistent with strategy design: heterogeneous directional formulas cancel, and the risk-filter population is centred near 0.35–0.39. Improving either would require an approved strategy change (e.g., redefining risk aggregation or directional grouping after out-of-sample validation), not a runtime bug fix.

**Proposal for BOS (not activated):** authorize a separate, bounded research track to evaluate alternative risk aggregation and category-consensus methods on multi-month out-of-sample data, with multiple-testing control and fixed fees/slippage. Do not change production thresholds, strategy or controls until that track passes and BOS approves.

## Safety

Rp0. No production migration/deploy, Hostless redeploy, ledger bridge activation, threshold, Kill Switch, Autonomy Stage, `paper_trade`/`execute_trade`/`withdraw`, order, testnet order or withdrawal change.
