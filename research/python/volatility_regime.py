"""Causal volatility and market-regime features for M5 quant research.

Features at index i use candle i and earlier candles only. A strategy may act
no earlier than the next candle. This module is research-only: it emits no
orders and makes no profitability claims.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from typing import Sequence

from quant_data import Candle


@dataclass(frozen=True)
class VolatilityConfig:
    window: int = 20
    annualization_periods: int = 105120  # 288 five-minute bars/day * 365 days
    min_regime_history: int = 60

    def validate(self) -> None:
        if not isinstance(self.window, int) or isinstance(self.window, bool) or self.window < 2:
            raise ValueError("window wajib integer >= 2")
        if (not isinstance(self.annualization_periods, int)
                or isinstance(self.annualization_periods, bool)
                or self.annualization_periods < 1):
            raise ValueError("annualization_periods wajib integer positif")
        if (not isinstance(self.min_regime_history, int)
                or isinstance(self.min_regime_history, bool)
                or self.min_regime_history < 10):
            raise ValueError("min_regime_history wajib integer >= 10")


@dataclass(frozen=True)
class VolatilityFeature:
    timestamp: str
    log_return: float | None
    realized_volatility: float | None
    annualized_realized_volatility: float | None
    downside_volatility: float | None
    atr_pct: float | None
    parkinson_volatility: float | None
    garman_klass_volatility: float | None
    yang_zhang_volatility: float | None
    volatility_percentile: float | None
    regime: str

    def to_dict(self) -> dict:
        return asdict(self)


def _std(values: Sequence[float]) -> float:
    if len(values) < 2:
        raise ValueError("Minimal dua observasi untuk standar deviasi")
    mean = math.fsum(values) / len(values)
    variance = math.fsum((value - mean) ** 2 for value in values) / (len(values) - 1)
    return math.sqrt(max(0.0, variance))


def _percentile_rank(history: Sequence[float], value: float) -> float:
    if not history:
        raise ValueError("history tidak boleh kosong")
    return sum(item <= value for item in history) / len(history)


def _quantile(values: Sequence[float], fraction: float) -> float:
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return ordered[lower]
    weight = position - lower
    return ordered[lower] * (1.0 - weight) + ordered[upper] * weight


def compute_volatility_features(
    candles: Sequence[Candle],
    config: VolatilityConfig = VolatilityConfig(),
) -> list[VolatilityFeature]:
    """Compute rolling features; regime thresholds exclude the current value."""
    config.validate()
    if not candles:
        return []

    closes = [float(c.close) for c in candles]
    returns: list[float | None] = [None]
    for index in range(1, len(candles)):
        if closes[index - 1] <= 0 or closes[index] <= 0:
            raise ValueError("close harus positif")
        returns.append(math.log(closes[index] / closes[index - 1]))

    result: list[VolatilityFeature] = []
    past_volatility: list[float] = []
    window = config.window

    for index, candle in enumerate(candles):
        start = max(1, index - window + 1)
        window_returns = [value for value in returns[start:index + 1] if value is not None]
        rv = _std(window_returns) if len(window_returns) >= 2 else None
        downside = (
            _std([value for value in window_returns if value < 0])
            if sum(value < 0 for value in window_returns) >= 2 else None
        )

        ranges: list[float] = []
        gk_values: list[float] = []
        true_ranges: list[float] = []\n        overnight_returns: list[float] = []\n        open_close_returns: list[float] = []\n        rogers_satchell: list[float] = []
        for offset in range(start, index + 1):
            row = candles[offset]
            high, low = float(row.high), float(row.low)
            open_price, close = float(row.open), float(row.close)
            if min(high, low, open_price, close) <= 0 or high < low:
                raise ValueError("OHLC harus positif dan high >= low")
            log_hl = math.log(high / low)
            ranges.append(log_hl * log_hl)
            log_co = math.log(close / open_price)
            log_ho = math.log(high / open_price)
            log_lo = math.log(low / open_price)
            gk = 0.5 * log_hl * log_hl - (2.0 * math.log(2.0) - 1.0) * log_co * log_co
            gk_values.append(max(0.0, gk))
            previous_close = closes[offset - 1] if offset > 0 else close
            true_ranges.append(max(high - low, abs(high - previous_close), abs(low - previous_close)))

        atr_pct = (
            (math.fsum(true_ranges) / len(true_ranges)) / closes[index] * 100.0
            if true_ranges else None
        )
        parkinson = (
            math.sqrt(math.fsum(ranges) / (4.0 * math.log(2.0)))
            if len(ranges) >= 2 else None
        )
        garman_klass = (
            math.sqrt(math.fsum(gk_values) / len(gk_values))
            if len(gk_values) >= 2 else None
        )
        yang_zhang = None\n        if len(open_close_returns) >= 2:\n            n = len(open_close_returns)\n            k = 0.34 / (1.34 + (n + 1.0) / (n - 1.0))\n            overnight_variance = _std(overnight_returns) ** 2\n            open_close_variance = _std(open_close_returns) ** 2\n            rs_variance = math.fsum(rogers_satchell) / n\n            yang_zhang = math.sqrt(max(0.0, overnight_variance + k * open_close_variance + (1.0 - k) * rs_variance))\n\n        percentile = None
        regime = "insufficient_history"
        if rv is not None:
            if len(past_volatility) >= config.min_regime_history:
                low_threshold = _quantile(past_volatility, 1.0 / 3.0)
                high_threshold = _quantile(past_volatility, 2.0 / 3.0)
                percentile = _percentile_rank(past_volatility, rv)
                if rv <= low_threshold:
                    regime = "low_volatility"
                elif rv >= high_threshold:
                    regime = "high_volatility"
                else:
                    regime = "normal_volatility"
            past_volatility.append(rv)

        result.append(VolatilityFeature(
            timestamp=candle.timestamp,
            log_return=returns[index],
            realized_volatility=rv,
            annualized_realized_volatility=(
                rv * math.sqrt(config.annualization_periods) if rv is not None else None
            ),
            downside_volatility=downside,
            atr_pct=atr_pct,
            parkinson_volatility=parkinson,
            garman_klass_volatility=garman_klass,
            volatility_percentile=percentile,
            regime=regime,
        ))
    return result
