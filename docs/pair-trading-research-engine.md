# Pair Trading Research Engine

**Status:** exploratory, research-only; not strategy validation or execution authorization.  
**Runtime:** Python standard library only. **Default timeframe:** M5; half-life is in bars.

## Included
- Strict timestamp alignment; duplicates or missing candles fail closed.
- Pearson correlation on synchronized log returns.
- One-direction Engle-Granger on log prices, including intercept and hedge ratio.
- ADF regression with BIC lag selection and explicit deterministic terms.
- Exact discrete AR(1) half-life, OU approximation, and rolling spread z-score.
- Pair qualification output with WATCH / REJECT / QUALIFIED statuses.
- Deterministic synthetic tests for cointegrated and independent random walks, alignment and edge cases.

## Statistical limitations — important
ADF and Engle-Granger currently return test statistics with **asymptotic critical-value approximations**, not finite-sample MacKinnon response surfaces. p-values are intentionally null; the engine does not invent them. This is an engineering prototype, not a production-grade inference gate. Before using qualification results in a strategy, replace or cross-check critical values against a vetted, version-pinned MacKinnon implementation and calibrate across sample sizes and lag specifications.

Engle-Granger is direction-dependent; freeze the dependent/independent order in the formation window. Both price series should generally be I(1) and residual I(0). The preliminary ADF I(1) screen is approximate, not proof. Multiple-pair testing correction, hedge-ratio stability, structural-break checks, walk-forward validation and OOS tests remain mandatory.

## Formula conventions
For x=ln(PX), y=ln(PY): OLS x=a+h*y+e; spread S=x-a-h*y. ADF tests H0 of unit root. Half-life regression is Delta S=c+beta*S(-1)+error, phi=1+beta. Exact discrete half-life is ln(0.5)/ln(phi), valid only for 0<phi<1. OU approximation is -ln(2)/beta for beta<0 under its discretization. Spread z-score is (S-mu)/sigma.

## M5 leakage and risk controls
- Fit hedge ratio only on formation data and freeze it for validation/test.
- Compute features at completed candle close; decisions execute no earlier than next eligible bar.
- Never refit means, scales, PCA or thresholds on holdout.
- Include both-leg execution risk, unhedged exposure, fees, bid/ask, book-walk slippage, funding, latency and partial fills in net expectancy.
- QUALIFIED means eligible for further research only, never order authorization.
- No private exchange access, live orders, paper ledger, worker, scheduler, paid provider or production deployment is enabled.

## Test
Run: python3 -m unittest research.python.test_pair_trading -v  
The existing npm run test:python discovers this test automatically.
