"""Tests for causal volatility/regime features."""
import math
import unittest

from quant_data import Candle
from volatility_regime import VolatilityConfig, compute_volatility_features


def candles_from_closes(closes):
    rows = []
    for index, close in enumerate(closes):
        previous = closes[index - 1] if index else close
        open_price = previous
        high = max(open_price, close) * 1.002
        low = min(open_price, close) * 0.998
        rows.append(Candle(
            timestamp=f"2026-01-{1 + index // 288:02d}T{(index % 288) // 12:02d}:{(index % 12) * 5:02d}:00Z",
            open=open_price, high=high, low=low, close=close, volume=100.0,
        ))
    return rows


class VolatilityRegimeTests(unittest.TestCase):
    def test_empty_and_warmup_are_explicit(self):
        self.assertEqual(compute_volatility_features([]), [])
        rows = candles_from_closes([100, 101, 99, 102, 100])
        features = compute_volatility_features(rows, VolatilityConfig(window=3, min_regime_history=10))
        self.assertEqual(len(features), len(rows))
        self.assertIsNone(features[0].log_return)
        self.assertEqual(features[-1].regime, "insufficient_history")

    def test_feature_values_are_finite_and_nonnegative(self):
        closes = [100.0]
        for index in range(1, 100):
            closes.append(closes[-1] * (1.001 if index % 3 else 0.997))
        features = compute_volatility_features(
            candles_from_closes(closes),
            VolatilityConfig(window=10, annualization_periods=105120, min_regime_history=15),
        )
        for feature in features:
            for value in (
                feature.realized_volatility, feature.annualized_realized_volatility,
                feature.downside_volatility, feature.atr_pct,
                feature.parkinson_volatility, feature.garman_klass_volatility,
                feature.volatility_percentile,
            ):
                if value is not None:
                    self.assertTrue(math.isfinite(value))
                    self.assertGreaterEqual(value, 0.0)
        self.assertTrue(any(item.regime != "insufficient_history" for item in features))

    def test_prefix_is_identical_when_future_candles_are_appended(self):
        closes = [100.0]
        for index in range(1, 180):
            change = 0.0005 if index % 2 else -0.0004
            if 90 <= index < 120:
                change = 0.012 if index % 2 else -0.011
            closes.append(closes[-1] * (1.0 + change))
        rows = candles_from_closes(closes)
        config = VolatilityConfig(window=12, min_regime_history=20)
        prefix = compute_volatility_features(rows[:130], config)
        full = compute_volatility_features(rows, config)
        self.assertEqual(prefix, full[:130])

    def test_regime_thresholds_use_prior_observations_only(self):
        closes = [100.0]
        for index in range(1, 100):
            magnitude = 0.001 if index < 70 else 0.02
            closes.append(closes[-1] * (1 + magnitude if index % 2 else 1 - magnitude))
        rows = candles_from_closes(closes)
        config = VolatilityConfig(window=8, min_regime_history=20)
        features = compute_volatility_features(rows, config)
        self.assertEqual(features[20].regime, "insufficient_history")
        self.assertIsNotNone(features[-1].volatility_percentile)
        self.assertIn(features[-1].regime, {
            "low_volatility", "normal_volatility", "high_volatility"
        })

    def test_invalid_config_rejected(self):
        with self.assertRaises(ValueError):
            compute_volatility_features(candles_from_closes([100, 101, 102]), VolatilityConfig(window=1))


if __name__ == "__main__":
    unittest.main()
