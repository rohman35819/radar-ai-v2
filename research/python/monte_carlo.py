"""Seeded Monte Carlo GBM scenario engine for offline quant research.

This module is deliberately dependency-free (Python standard library only).
It estimates per-bar log-return drift and volatility from a historical price
window, then simulates terminal prices. It is research output, never an order
instruction or a standalone BUY/SELL signal.
"""
from __future__ import annotations

import math
import random
import statistics
from dataclasses import asdict, dataclass
from typing import Sequence

MAX_SIMULATIONS = 250_000
MAX_HORIZON_BARS = 10_000
MAX_RANDOM_DRAWS = 20_000_000


class MonteCarloError(ValueError):
    """Invalid Monte Carlo input or resource request."""


@dataclass(frozen=True)
class MonteCarloResult:
    schema_version: str
    initial_price: float
    simulations: int
    horizon_bars: int
    lookback_bars: int
    seed: int
    drift_per_bar: float
    volatility_per_bar: float
    drift_shrinkage: float
    mean_terminal_price: float
    median_terminal_price: float
    terminal_price_p05: float
    terminal_price_p25: float
    terminal_price_p75: float
    terminal_price_p95: float
    probability_positive_pct: float
    probability_negative_pct: float
    var_95_loss_pct: float
    cvar_95_loss_pct: float

    def to_dict(self) -> dict[str, float | int | str]:
        return asdict(self)


def _quantile(values: Sequence[float], probability: float) -> float:
    ordered = sorted(values)
    position = (len(ordered) - 1) * probability
    lower = int(math.floor(position))
    upper = int(math.ceil(position))
    if lower == upper:
        return ordered[lower]
    weight = position - lower
    return ordered[lower] * (1.0 - weight) + ordered[upper] * weight


def simulate_gbm(
    prices: Sequence[float],
    *,
    horizon_bars: int,
    simulations: int = 10_000,
    seed: int = 42,
    lookback_bars: int = 100,
    drift_shrinkage: float = 0.25,
) -> MonteCarloResult:
    """Simulate GBM terminal prices from a causal historical price window.

    Drift and volatility are estimated from the final lookback_bars observed
    log returns. Drift is shrunk toward zero by default because short-horizon
    historical drift estimates are noisy. One time unit equals one input bar.
    """
    if len(prices) < 3:
        raise MonteCarloError("prices_requires_at_least_3_observations")
    if not isinstance(horizon_bars, int) or isinstance(horizon_bars, bool) or not 1 <= horizon_bars <= MAX_HORIZON_BARS:
        raise MonteCarloError("horizon_bars_out_of_range")
    if not isinstance(simulations, int) or isinstance(simulations, bool) or not 100 <= simulations <= MAX_SIMULATIONS:
        raise MonteCarloError("simulations_out_of_range")
    if not isinstance(seed, int) or isinstance(seed, bool):
        raise MonteCarloError("seed_must_be_integer")
    if not isinstance(lookback_bars, int) or isinstance(lookback_bars, bool) or lookback_bars < 2:
        raise MonteCarloError("lookback_bars_out_of_range")
    if lookback_bars > len(prices) - 1:
        raise MonteCarloError("lookback_exceeds_available_history")
    if not isinstance(drift_shrinkage, (int, float)) or not math.isfinite(drift_shrinkage) or not 0.0 <= drift_shrinkage <= 1.0:
        raise MonteCarloError("drift_shrinkage_out_of_range")
    if simulations * horizon_bars > MAX_RANDOM_DRAWS:
        raise MonteCarloError("simulation_work_limit_exceeded")

    clean_prices: list[float] = []
    for price in prices:
        if isinstance(price, bool):
            raise MonteCarloError("prices_must_be_finite_positive_numbers")
        try:
            value = float(price)
        except (TypeError, ValueError):
            raise MonteCarloError("prices_must_be_finite_positive_numbers") from None
        if not math.isfinite(value) or value <= 0:
            raise MonteCarloError("prices_must_be_finite_positive_numbers")
        clean_prices.append(value)

    window = clean_prices[-(lookback_bars + 1):]
    log_returns = [math.log(window[i] / window[i - 1]) for i in range(1, len(window))]
    if len(log_returns) < 2:
        raise MonteCarloError("insufficient_returns")
    # For GBM, E[log return] = (mu - 0.5 * sigma^2) * dt.
    # Recover the SDE drift mu before applying the GBM solution.
    volatility = statistics.stdev(log_returns)
    raw_drift = statistics.fmean(log_returns) + 0.5 * volatility * volatility
    drift = raw_drift * float(drift_shrinkage)
    initial = clean_prices[-1]

    rng = random.Random(seed)
    diffusion = volatility
    deterministic = drift - 0.5 * volatility * volatility
    terminal_prices: list[float] = []
    for _ in range(simulations):
        log_price = math.log(initial)
        for _ in range(horizon_bars):
            log_price += deterministic + diffusion * rng.gauss(0.0, 1.0)
        terminal_prices.append(math.exp(log_price))

    returns_pct = [(value / initial - 1.0) * 100.0 for value in terminal_prices]
    q05 = _quantile(returns_pct, 0.05)
    tail_losses = [-value for value in returns_pct if value <= q05]
    var_loss = max(0.0, -q05)
    cvar_loss = max(0.0, statistics.fmean(tail_losses)) if tail_losses else 0.0
    up_count = sum(value > initial for value in terminal_prices)

    return MonteCarloResult(
        schema_version="quantum-monte-carlo-gbm.v1",
        initial_price=initial,
        simulations=simulations,
        horizon_bars=horizon_bars,
        lookback_bars=lookback_bars,
        seed=seed,
        drift_per_bar=drift,
        volatility_per_bar=volatility,
        drift_shrinkage=float(drift_shrinkage),
        mean_terminal_price=statistics.fmean(terminal_prices),
        median_terminal_price=_quantile(terminal_prices, 0.50),
        terminal_price_p05=_quantile(terminal_prices, 0.05),
        terminal_price_p25=_quantile(terminal_prices, 0.25),
        terminal_price_p75=_quantile(terminal_prices, 0.75),
        terminal_price_p95=_quantile(terminal_prices, 0.95),
        probability_positive_pct=up_count / simulations * 100.0,
        probability_negative_pct=(simulations - up_count) / simulations * 100.0,
        var_95_loss_pct=var_loss,
        cvar_95_loss_pct=cvar_loss,
    )
