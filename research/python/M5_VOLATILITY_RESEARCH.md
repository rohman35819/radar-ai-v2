# M5 Volatility & Market-Regime Research

## Status

Experimental research module. It is not wired into live signal generation,
paper execution, exchange account access, or order execution.

## Features

`volatility_regime.py` computes causal rolling features from validated OHLCV:

- Log returns and rolling sample standard deviation (realized volatility).
- Annualized realized volatility using the configured number of periods per year.
- Downside semideviation relative to a zero-return target: sqrt(mean(min(r, 0)^2)).
- ATR as a percentage of close.
- Parkinson and Garman–Klass range-based volatility estimators.\n- Yang–Zhang OHLC volatility estimator, combining overnight, open-to-close, and Rogers–Satchell components.
- Historical volatility percentile and low/normal/high volatility regimes.

## Causality and interpretation

Every row's features use only that candle and earlier candles. Regime thresholds
are calculated from prior realized-volatility observations and exclude the
current observation. A strategy must consume a completed candle's features no
earlier than the next candle. Warm-up and insufficient history are explicit.

The default annualization factor of 105120 means 288 five-minute periods per
24-hour day multiplied by 365 days (continuous crypto market). It is a scaling
convention, not evidence of predictive power. The regime labels are descriptive classifications, not buy/sell signals.

## Reproducible local test

From `research/python`:

```bash
python -m unittest test_volatility_regime.py
```

No network access, paid data, exchange credentials, order permissions, or
withdrawal permissions are used by this module.

## Promotion gate

Do not connect these features to the M5 strategy until they pass:
1. Unit tests and prefix/future-data invariance.
2. Real public M5 OHLCV quality/provenance checks.
3. Pre-registered hypothesis and fixed train/validation/OOS windows.
4. Walk-forward comparison against a no-trade and buy-and-hold baseline.
5. Cost-aware evaluation including fees, slippage, and funding where applicable.

A feature is not accepted merely because it improves in-sample results.
