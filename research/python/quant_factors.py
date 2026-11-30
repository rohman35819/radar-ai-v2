"""Deterministic, dependency-free quantitative research factors.

These are research features only: they do not submit orders or assert that a
pair is cointegrated. Callers must lag features before trading and validate
all parameters out-of-sample with realistic fees, spread, slippage and funding.
"""
from __future__ import annotations

import math
from typing import Sequence


def _validate_prices(prices: Sequence[float], minimum: int = 1) -> None:
    if len(prices) < minimum:
        raise ValueError(f"minimal {minimum} observasi diperlukan")
    if any(not math.isfinite(float(value)) or float(value) <= 0 for value in prices):
        raise ValueError("harga wajib finite dan lebih besar dari nol")


def periods_per_year(interval_seconds: int, *, crypto_24_7: bool = True) -> float:
    """Annualization periods for the selected market calendar."""
    if isinstance(interval_seconds, bool) or not isinstance(interval_seconds, int) or interval_seconds <= 0:
        raise ValueError("interval_seconds wajib integer positif")
    seconds = 365 * 24 * 60 * 60 if crypto_24_7 else 252 * 6.5 * 60 * 60
    return seconds / interval_seconds


def realised_volatility(
    prices: Sequence[float],
    window: int,
    *,
    interval_seconds: int = 300,
    annualize: bool = True,
    crypto_24_7: bool = True,
) -> list[float | None]:
    """Rolling sample std-dev of log returns; output is aligned to price index.

    A value at i uses returns ending at i only. A trading signal for bar i
    must therefore consume the prior value (i-1), not this bar's close.
    """
    _validate_prices(prices, window + 1)
    if isinstance(window, bool) or not isinstance(window, int) or window < 2:
        raise ValueError("window wajib integer >= 2")
    returns = [math.log(float(prices[i]) / float(prices[i - 1])) for i in range(1, len(prices))]
    scale = math.sqrt(periods_per_year(interval_seconds, crypto_24_7=crypto_24_7)) if annualize else 1.0
    output: list[float | None] = [None] * len(prices)
    for end in range(window, len(prices)):
        sample = returns[end - window:end]
        mean = math.fsum(sample) / window
        variance = math.fsum((value - mean) ** 2 for value in sample) / (window - 1)
        output[end] = math.sqrt(max(0.0, variance)) * scale
    return output


def rolling_zscore(values: Sequence[float], window: int) -> list[float | None]:
    """Rolling population z-score; constant windows return None, never infinity."""
    if isinstance(window, bool) or not isinstance(window, int) or window < 2:
        raise ValueError("window wajib integer >= 2")
    if len(values) < window:
        raise ValueError("observasi kurang dari window")
    if any(not math.isfinite(float(value)) for value in values):
        raise ValueError("values wajib finite")
    output: list[float | None] = [None] * len(values)
    for end in range(window - 1, len(values)):
        sample = [float(value) for value in values[end - window + 1:end + 1]]
        mean = math.fsum(sample) / window
        variance = math.fsum((value - mean) ** 2 for value in sample) / window
        if variance > 0:
            output[end] = (sample[-1] - mean) / math.sqrt(variance)
    return output


def momentum_return(prices: Sequence[float], lookback: int) -> list[float | None]:
    """Time-series price momentum (simple return), aligned to current index."""
    _validate_prices(prices, lookback + 1)
    if isinstance(lookback, bool) or not isinstance(lookback, int) or lookback < 1:
        raise ValueError("lookback wajib integer positif")
    output: list[float | None] = [None] * len(prices)
    for index in range(lookback, len(prices)):
        output[index] = float(prices[index]) / float(prices[index - lookback]) - 1.0
    return output


def ols_spread(
    dependent: Sequence[float],
    independent: Sequence[float],
) -> dict[str, object]:
    """Fit OLS y = alpha + beta*x and return residual spread.

    This estimates a hedge ratio only. It does NOT test stationarity or
    cointegration; callers must run an appropriate Engle-Granger/ADF test,
    account for multiple testing, and re-estimate beta on training data only.
    """
    if len(dependent) != len(independent) or len(dependent) < 3:
        raise ValueError("dua seri harus sama panjang dan minimal 3 observasi")
    _validate_prices(dependent, 3)
    _validate_prices(independent, 3)
    y = [float(value) for value in dependent]
    x = [float(value) for value in independent]
    x_mean = math.fsum(x) / len(x)
    y_mean = math.fsum(y) / len(y)
    variance = math.fsum((value - x_mean) ** 2 for value in x)
    if variance <= 0:
        raise ValueError("seri independent konstan; beta tidak terdefinisi")
    beta = math.fsum((xv - x_mean) * (yv - y_mean) for xv, yv in zip(x, y)) / variance
    alpha = y_mean - beta * x_mean
    spread = [yv - (alpha + beta * xv) for xv, yv in zip(x, y)]
    return {
        "alpha": alpha,
        "beta": beta,
        "spread": spread,
        "cointegration_tested": False,
        "status": "HEDGE_RATIO_ESTIMATE_ONLY",
    }
