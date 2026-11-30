# RADAR AI Quant Research — Scientific Python Stack

**Scope:** optional dependencies for `research/python/` only. They are not required by the Node.js dashboard/server and must not be installed into the production app image by default.

## Install

From the repository root, in a dedicated Python virtual environment:

```sh
python3 -m venv .venv-quant
# Linux / macOS
. .venv-quant/bin/activate
# Windows PowerShell: .venv-quant\\Scripts\\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r research/python/requirements.txt
python research/python/check_scientific_stack.py
```

The dependency ranges are bounded to avoid unreviewed major-version upgrades. For reproducible research runs, capture the resolved environment with `python -m pip freeze > research/python/output/environment-freeze.txt` outside Git unless the run is intentionally registered as an experiment artifact.

## Library responsibilities

| Library | RADAR AI research use |
|---|---|
| NumPy (`numpy`) | Vectorized numerical arrays, matrix operations, random generators and Monte Carlo primitives |
| pandas | OHLCV DataFrames, aligned multi-asset returns, resampling, rolling windows and joins |
| Matplotlib | Price/feature plots, equity curves, drawdown and return-distribution figures |
| SciPy | Numerical optimization, statistical distributions/tests, signal processing and linear algebra |
| statsmodels | OLS diagnostics, ADF/stationarity tests, ARIMA/VAR and econometric summaries |
| yfinance | Supplementary Yahoo Finance historical data for cross-checks/research; not the canonical crypto feed |

## Data and research guardrails

1. Binance public OHLCV remains the primary crypto market-data source in the current quant runbook. Yahoo Finance is supplementary and may have delayed, adjusted, missing, revised or interval-limited data; its unofficial `yfinance` interface and availability can change.
2. Do not silently mix Yahoo and Binance candles. Record provider, symbol mapping, interval, retrieval timestamp, timezone, adjustment settings, row count and raw-file SHA-256 in the experiment provenance.
3. Route downloaded data through the existing `quant_data.py` quality/provenance checks before factor calculation or backtesting. Do not bypass duplicate/gap/OHLC/freshness validation.
4. Use pandas/NumPy as analysis conveniences; keep canonical timestamps UTC and preserve the existing causal signal rule (features computed through bar i are not available for an execution decision before the next eligible bar).
5. Use statsmodels ADF as a diagnostic, not proof of tradable cointegration. Pair selection, multiple-testing correction, rolling stability, walk-forward and untouched out-of-sample validation remain mandatory.
6. SciPy optimizers must be bounded and run only on training/validation data. Never optimize parameters against the final holdout.
7. Matplotlib is for offline artifacts. Never make a chart a substitute for machine-readable reports, provenance, or independent QA.
8. NumPy random simulations must use an explicit recorded seed and assumptions. Monte Carlo output is a distribution under model assumptions, not a point forecast or guarantee.
9. No library in this set submits exchange orders. Research dependencies do not activate workers, paper ledger, shadow execution, live trading, transfer or withdrawal.

## Existing engine compatibility

The current standard-library research engine and its offline tests remain the baseline and continue to run without these optional packages. This dependency set adds scientific tooling for separate research adapters and notebooks; it does not replace the deterministic validation, provenance, backtest, or report contracts.

Run the existing offline tests independently:

```sh
python3 -m unittest discover -s research/python -p 'test_*.py' -v
npm run test:python
```

The scientific-stack check verifies imports and installed package versions only. It does not certify data quality, strategy performance, or production readiness.


## Executable research path

The repository now includes a real-data research entry point:

```sh
python research/python/run_quant_pipeline.py --symbol BTCUSDT --interval 5m --limit 1000
```

The command downloads completed candles from Binance's public market-data endpoint (no API key), passes the CSV through `quant_data.py` quality/provenance validation, then calculates a causal 20-bar breakout diagnostic with next-bar returns, fee/slippage deductions, exposure, drawdown, annualized Sharpe, SciPy distribution diagnostics and a statsmodels ADF return diagnostic. It writes `report.json`, `signals_and_returns.csv` and `equity_curve.png` under `research/python/output/scientific-run/`.

This is a functioning market-data-to-research pipeline, not a synthetic demonstration. It is still a single-window research diagnostic: it does not perform walk-forward/OOS acceptance, certify profitability, connect the dashboard, or submit orders. Do not promote its signal to an execution service without independent validation and risk/execution integration.

### GitHub Actions

- `Quant Scientific CI` installs the bounded dependencies and runs offline Python tests on pushes/PRs to this branch.
- `Quant Scientific Research (manual)` is manually dispatched with symbol/interval/limit inputs. It fetches current public Binance candles and stores the report/CSV/chart as a 14-day Actions artifact.
- The live-data workflow is manual-only for now. No recurring schedule, worker, or production automation is enabled. A scheduled research cadence can be added after artifact review, cost/quota checks and data-quality monitoring.

The yfinance adapter (`fetch_yfinance.py`) is a separate supplementary downloader. Its output must not be mixed with Binance data; it remains subject to source-specific calendar/interval validation before strategy use.

### Verification record — 30 November 2026

At commit 90eeea9eb794c0b9c73eaf51ed2efb70b8be93ae, GitHub Actions installed all declared dependencies, passed the import/version checker and ran 46/46 Python tests. The repository's main test workflow, branch-source policy, Trivy and Gitleaks jobs also passed. Non-fatal Pandas 4 deprecation warnings were emitted by statsmodels. The manual live-Binance workflow has not yet been run; real-market artifact generation therefore remains pending.


### Execution timing correction — 30 November 2026
The M5 research pipeline aligns a signal observed after candle close `i` with entry at the next candle open and exit at the following candle open (`signal_after_close__entry_next_open__exit_following_open`). The final candle is excluded from return calculations because its next-open exit price is not yet available. Close-to-close returns remain a volatility/ADF diagnostic only; they are not used as the strategy fill return. This avoids assuming a fill at the just-closed candle price after the signal is known. Fees and slippage are charged on position turnover. The result remains a single-window diagnostic and is not walk-forward/OOS accepted.


The annualized-return denominator is the actual number of retained forward open-to-open return observations (the final candle is excluded), not the number of gaps between rows. This convention is covered by a deterministic regression test.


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


### Release branch note — 30 November 2026
Selected research files are being released through the policy-compliant hotfix/quant-season1-research-20261130 branch. This does not activate scheduled jobs or execution.
