"""Tests for quantitative research factors; offline and deterministic."""
from __future__ import annotations

import math
import unittest

from quant_factors import (
    momentum_return,
    ols_spread,
    periods_per_year,
    realised_volatility,
    rolling_zscore,
)


class QuantFactorTests(unittest.TestCase):
    def test_crypto_m5_annualization_uses_24_7_calendar(self):
        self.assertEqual(periods_per_year(300), 365 * 24 * 12)
        self.assertAlmostEqual(periods_per_year(300, crypto_24_7=False), 252 * 6.5 * 12)

    def test_realised_volatility_is_aligned_and_finite(self):
        prices = [100, 101, 100, 102, 101, 103, 102]
        rv = realised_volatility(prices, 3, annualize=False)
        self.assertEqual(rv[:3], [None, None, None])
        self.assertTrue(all(value is None or (math.isfinite(value) and value >= 0) for value in rv))
        self.assertIsNotNone(rv[3])

    def test_realised_volatility_constant_prices_is_zero(self):
        rv = realised_volatility([10] * 6, 3, annualize=False)
        self.assertEqual(rv[3:], [0.0, 0.0, 0.0])

    def test_zscore_handles_constant_window_without_infinity(self):
        self.assertIsNone(rolling_zscore([5, 5, 5, 5], 3)[2])
        result = rolling_zscore([1, 2, 3, 4], 3)
        self.assertAlmostEqual(result[2], math.sqrt(1.5))

    def test_momentum_lookback(self):
        result = momentum_return([100, 110, 121, 100], 2)
        self.assertEqual(result[:2], [None, None])
        self.assertAlmostEqual(result[2], 0.21)
        self.assertAlmostEqual(result[3], 100 / 110 - 1)

    def test_ols_spread_recovers_known_hedge_ratio_without_claiming_cointegration(self):
        x = [10, 12, 14, 16, 18]
        y = [3 + 2 * value + residual for value, residual in zip(x, [1, -1, 0, 1, -1])]
        result = ols_spread(y, x)
        self.assertAlmostEqual(result["beta"], 2.0, places=8)
        self.assertFalse(result["cointegration_tested"])
        self.assertEqual(result["status"], "HEDGE_RATIO_ESTIMATE_ONLY")
        self.assertEqual(len(result["spread"]), len(x))

    def test_invalid_inputs_fail_closed(self):
        with self.assertRaises(ValueError):
            realised_volatility([1, 2, 3], 1)
        with self.assertRaises(ValueError):
            momentum_return([1, 2], 0)
        with self.assertRaises(ValueError):
            periods_per_year(0)
        with self.assertRaises(ValueError):
            ols_spread([1, 2, 3], [2, 2, 2])


if __name__ == "__main__":
    unittest.main()
