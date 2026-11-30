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
