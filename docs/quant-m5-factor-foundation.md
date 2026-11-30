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


## Optional scientific Python stack — 30 November 2026

- Added `research/python/requirements.txt` for bounded optional dependencies: NumPy, pandas, Matplotlib, SciPy, statsmodels and yfinance.
- Added `research/python/check_scientific_stack.py` to verify importability and installed distribution versions after installation.
- Installation and data/research guardrails: `docs/quant-scientific-stack.md`.
- The standard-library quant engine remains the deterministic baseline. Scientific packages are isolated to a dedicated research virtual environment, not the Node.js application/runtime or default CI job.
- Binance public OHLCV remains the primary crypto source; yfinance is supplementary only and its output must be normalized and validated through existing quality/provenance controls.
- No package installs were run in this GitHub-only session; environment readiness remains unverified until the documented install/check runs. No strategy, worker, paper ledger, live order, transfer or withdrawal was enabled.


### Execution timing correction — 30 November 2026
The M5 research pipeline aligns a signal observed after candle close `i` with entry at the next candle open and exit at the following candle open (`signal_after_close__entry_next_open__exit_following_open`). The final candle is excluded from return calculations because its next-open exit price is not yet available. Close-to-close returns remain a volatility/ADF diagnostic only; they are not used as the strategy fill return. This avoids assuming a fill at the just-closed candle price after the signal is known. Fees and slippage are charged on position turnover. The result remains a single-window diagnostic and is not walk-forward/OOS accepted.


## Pair Trading — Engle-Granger Research Path (30 November 2026)

- Added a two-asset M5-first analysis module using the optional scientific stack: Pearson correlation on synchronized log returns, ADF level/first-difference diagnostics, statsmodels Engle-Granger cointegration with MacKinnon p-values/critical values, residual ADF diagnostics, exact discrete AR(1) half-life plus OU approximation, and rolling spread z-score.
- Strict timestamp alignment rejects duplicate/missing bars; no silent forward-fill. Formation regression direction is log(asset A) on log(asset B) and must be frozen before validation.
- Public Binance two-symbol CLI: python research/python/run_pair_research.py --symbol-a BTCUSDT --symbol-b ETHUSDT --interval 5m --limit 1000. It validates each dataset through quant_data.py and emits pair_report.json plus pair_spread_diagnostics.csv with provenance.
- The manual Quant Scientific Research workflow accepts a second symbol and runs pair diagnostics alongside the single-asset diagnostic. Manual-only; no recurring schedule or worker.
- Synthetic offline tests cover timestamp alignment, cointegrated and independent random walks, half-life and invalid inputs. Exact-head CI must verify the GitHub version.
- QUALIFIED means research eligibility only. Multiple-testing correction, rolling hedge-ratio/structural stability, walk-forward/OOS validation, realistic two-leg cost/fill modelling and independent QA remain release gates. No paper ledger, live order, private API or production execution is connected.


### Exact-head verification update — 30 November 2026
- Latest branch head after fail-closed constant-return guard and optional-dependency-safe tests: cd33730d820db4c8c905e13f8b50462f65f1a708.
- Exact-head Quant Scientific CI run 46395039341 SUCCESS; all 51 Python tests passed, including 5 pair-trading tests. RADAR AI test run 46395039146 SUCCESS (npm test, Python offline suite, strict TypeScript and disposable PostgreSQL checks; Hostless LIVE probe skipped). Security run 46395039433 SUCCESS: Gitleaks and Trivy both passed.
- Statsmodels emitted non-fatal Pandas 4 deprecation warnings. No test failure.
- Manual BTCUSDT/ETHUSDT M5 workflow is still not dispatched; current GitHub connector cannot invoke workflow_dispatch. No real-market pair report or artifact has been generated. Hostless Build/LIVE remain unverified.
- PR #206 remains Draft/unmerged pending manual market-data artifact review. No production deployment, recurring schedule, worker, paper ledger or trading execution.
