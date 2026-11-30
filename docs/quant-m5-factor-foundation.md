# Quant M5 Factor Foundation

**Status:** research-only implementation on `feat/quant-m5-factor-foundation-20261130`  
**Date:** 30 November 2026  
**Runtime:** Python standard library only; no paid data, provider, database or execution dependency.

## Scope delivered

- Rolling realised volatility from log returns with sample standard deviation.
- Explicit crypto 24/7 annualization: `365 * 24 * 3600 / interval_seconds`; M5 therefore uses 105,120 bars/year. A non-crypto 252-session calendar is an explicit alternative, not a default.
- Rolling z-score for mean-reversion research; constant windows return `None`.
- Time-series momentum return for configurable lookback.
- OLS hedge-ratio and residual-spread estimation for pairs research.

## Important limitations

- These are feature primitives, not profitable strategies or trade recommendations.
- Features at index i include data through i. A strategy deciding at bar i must consume the prior completed value (i-1), consistent with the existing causal signal convention.
- OLS residuals do not establish cointegration. Engle-Granger/ADF stationarity testing, multiple-pair selection correction, rolling parameter stability, and out-of-sample confirmation remain required before a pair can be considered.
- No short order, exchange adapter, paper ledger, live order, transfer or withdrawal path is connected.
- RV is sensitive to sampling frequency, bid/ask bounce and microstructure noise. Compare M1/M5/M15 only with consistent data quality and realistic execution costs.
- Kelly sizing, options pricing, implied volatility, risk-neutral density and Hawkes models are deferred until input data provenance and validation are established.

## Acceptance / next work

1. Run `npm run test:python` and the full repository test/security workflows on the exact PR head.
2. Add a public-source M5 fixture with provenance/checksum and verify interval continuity before strategy experiments.
3. Integrate RV into risk/regime reporting; compare mean-reversion and momentum as independent candidates with walk-forward/OOS and cost stress tests.
4. Add a vetted cointegration test implementation or dependency only after license, reproducibility and statistical calibration review.

No live trading or autonomous execution is enabled by this change.

## PCA Market Factor Engine (30 November 2026)

- Added research-only, dependency-free PCA for T-by-N asset returns: sample covariance PCA and optional correlation PCA, symmetric Jacobi eigen decomposition, descending eigenvalues, deterministic eigenvector signs, explained-variance ratios, and factor scores Z = XQ.
- Added offline tests for eigenvalue ordering, orthonormal eigenvectors, projection dimensions, component reduction, correlation mode, and invalid/degenerate inputs.
- Data convention: rows are timestamped observations and columns are assets in a fixed caller-supplied order. The module does not fetch data, infer missing bars, trade, or make forecasts. Fit on training windows only; apply fitted means/scales/eigenvectors to later observations without refitting to avoid look-ahead leakage.
- PCA is a feature/research layer for market-factor and cross-asset risk analysis. PC1 is not assumed to be the market factor without inspecting loadings and breadth; components are not automatically sector labels or trade signals.
- Integrate with M5 only after validated candle-return inputs, timestamp alignment, missing-data policy, rolling fit cadence, and walk-forward/OOS tests. Keep all execution disabled.
