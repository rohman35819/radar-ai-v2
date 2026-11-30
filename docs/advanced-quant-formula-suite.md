# Advanced Quant Formula Suite — 30 November 2026

Status: implemented as a research-only, dependency-free Python module on a feature branch.
No exchange connectivity, data download, signal generation, order placement, paper ledger, or worker activation.

## Included formula families

| Area | Implementation | Important interpretation |
|---|---|---|
| Correlation | Pearson r | Linear association, not causation; constant series returns null |
| Pairs / cointegration | OLS hedge ratio + residual ADF lag-0 t-statistic | Diagnostic only; no p-value or cointegration pass because Engle–Granger critical values are non-standard |
| Mean reversion | AR(1)/OU estimate, kappa and half-life | Half-life is emitted only when 0 < phi < 1 |
| Hawkes | Exponential-kernel intensity, log-likelihood, branching ratio | Requires alpha < beta for stationary process; parameter fitting is not included |
| Kelly | Binary-outcome full Kelly then fractional cap | Requires empirical out-of-sample win probability and payoff ratio; default fraction should remain conservative |
| Options | Black–Scholes call/put, bisection implied volatility, Delta/Gamma/Vega/Theta/Rho | European options, continuous rates/dividend yield; theta is per year |
| Risk-neutral density | Breeden–Litzenberger second finite difference | Raw, unsmoothed density; negative values indicate noisy/inconsistent quotes |
| Monte Carlo / GBM | Existing `monte_carlo.py` extension | Separate module; seeded scenarios, not a price prediction |
| PCA / covariance | Existing `pca_factors.py` | Descriptive factors only; fit training-only and freeze transforms OOS |
| Volatility | Existing `volatility_regime.py` | Prefer this richer causal M5 module over duplicate estimators |

## M5 application gates

1. Source data must have timestamp, OHLCV, symbol, interval, retrieval time, source, checksum and quality report.
2. 5-minute crypto annualization uses 365 × 24 × 12 = 105,120 bars/year. This annualizes metrics; it does not assert iid returns.
3. Correlation is not cointegration. Do not trade a pair on Pearson r or OLS residuals alone.
4. Cointegration acceptance requires a documented Engle–Granger specification, suitable non-standard critical values or bootstrap, multiple-testing correction, and stability across walk-forward windows.
5. Hawkes parameters must be estimated on training data only; report residual diagnostics and branching ratio < 1. Do not infer predictive edge from clustering alone.
6. Options IV/Greeks/RND require a consistent options chain, contract metadata, synchronized underlying/quote timestamps, bid-ask filters, rates, dividends/funding and expiry conventions. Crypto option contracts may be European and quote conventions differ.
7. Kelly is a sizing bound, not an alpha generator. Do not use until robust OOS estimates exist; cap fractional Kelly and enforce independent portfolio/drawdown limits.
8. Every strategy must include fees, spread, slippage, funding, turnover, latency assumptions, no-trade baseline and buy-and-hold comparison.
9. Use pre-registered hypotheses, train/validation/OOS separation, walk-forward evaluation, sensitivity and regime tests. Do not repeatedly mine parameters after failed OOS.

## Current scope boundary

This module is formula infrastructure only. It is not integrated into the production signal path, dashboard, exchange adapter, paper trading, or live trading. No external or paid data dependency is introduced. Strategy promotion requires independent QA, reproducible real-market M5 fixtures, and explicit approval.
