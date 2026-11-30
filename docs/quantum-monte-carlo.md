# Quantum Trading — Monte Carlo GBM Research Module

## Purpose

Add a seeded Monte Carlo scenario engine to the existing Python quantitative-research pipeline. It estimates a distribution of possible terminal prices over a specified number of bars. It does not produce a trade signal, place orders, or claim a forecast is certain.

## Model

For each bar, the engine uses the GBM log-price step:

`log(S[t+1]/S[t]) = (mu - 0.5 * sigma^2) + sigma * Z[t]`

where `Z[t]` is standard normal, and one time unit is one input candle. The implementation estimates sample volatility from historical log returns and recovers the GBM SDE drift as `mu_hat = mean(log_return) + 0.5 * sigma_hat^2`. The estimated SDE drift is shrunk toward zero (default 25%) to reduce overconfidence in noisy short-horizon drift estimates.

## Output

- Mean, median and P05/P25/P75/P95 terminal prices.
- Probability of ending above/below the initial price.
- 95% VaR and CVaR of terminal percentage loss.
- Model parameters, seed, lookback, horizon and simulation count for reproducibility.

## Engineering decision

The module uses only the Python standard library, not NumPy. The repository's Python research path is currently dependency-light and CI runs offline. This avoids adding a dependency or paid compute requirement. A NumPy/vectorized backend can be considered later only if benchmarks show a material need and CI/runtime availability is established.

## Usage

```python
from monte_carlo import simulate_gbm

result = simulate_gbm(
    close_prices,
    horizon_bars=12,       # e.g. 12 x M5 bars = 60 minutes
    simulations=10_000,
    seed=42,
    lookback_bars=100,
)
report = result.to_dict()
```

## Validation and promotion gates

1. Use only closed candles available at the decision timestamp; never fit on future bars.
2. Freeze the lookback, horizon, seed policy and drift shrinkage before OOS evaluation.
3. Compare Monte Carlo quantiles/probabilities against realized outcomes across fixed walk-forward folds.
4. Calibrate interval coverage and probability reliability; compare with simple historical/zero-drift baselines.
5. Include fees, slippage, funding and regime shifts in strategy-level evaluation.
6. Promote a probability feature into signal scoring only if it adds incremental out-of-sample value after costs and passes Divisi 05 QA and Divisi 01 review.

## Safety

Research-only. No live signal wiring, paper ledger integration, exchange access, worker activation, live orders, transfers or withdrawals. Monte Carlo probability is conditional on model assumptions and can be badly miscalibrated during jumps, fat tails, volatility clustering and structural breaks.
