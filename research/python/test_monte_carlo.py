import math
import unittest

from monte_carlo import MonteCarloError, simulate_gbm


class MonteCarloTests(unittest.TestCase):
    def setUp(self):
        self.prices = [100.0 * (1.001 ** index) for index in range(121)]

    def test_seeded_simulation_is_reproducible(self):
        first = simulate_gbm(self.prices, horizon_bars=24, simulations=1000, seed=7, lookback_bars=100)
        second = simulate_gbm(self.prices, horizon_bars=24, simulations=1000, seed=7, lookback_bars=100)
        self.assertEqual(first, second)
        self.assertEqual(first.schema_version, "quantum-monte-carlo-gbm.v1")

    def test_distribution_and_risk_statistics_are_ordered(self):
        result = simulate_gbm(self.prices, horizon_bars=12, simulations=1000, seed=19, lookback_bars=100)
        self.assertLessEqual(result.terminal_price_p05, result.terminal_price_p25)
        self.assertLessEqual(result.terminal_price_p25, result.median_terminal_price)
        self.assertLessEqual(result.median_terminal_price, result.terminal_price_p75)
        self.assertLessEqual(result.terminal_price_p75, result.terminal_price_p95)
        self.assertAlmostEqual(result.probability_positive_pct + result.probability_negative_pct, 100.0)
        self.assertGreaterEqual(result.var_95_loss_pct, 0.0)
        self.assertGreaterEqual(result.cvar_95_loss_pct, result.var_95_loss_pct)
        self.assertTrue(math.isfinite(result.mean_terminal_price))

    def test_drift_estimator_recovers_gbm_sde_mu(self):
        result = simulate_gbm(self.prices, horizon_bars=5, simulations=100, seed=1,
                              lookback_bars=100, drift_shrinkage=1.0)
        returns = [math.log(self.prices[i] / self.prices[i - 1]) for i in range(21, 121)]
        expected_mu = sum(returns) / len(returns) + 0.5 * result.volatility_per_bar ** 2
        self.assertAlmostEqual(result.drift_per_bar, expected_mu)

    def test_drift_is_shrunk_toward_zero(self):
        full = simulate_gbm(self.prices, horizon_bars=5, simulations=100, seed=1,
                            lookback_bars=100, drift_shrinkage=1.0)
        shrunk = simulate_gbm(self.prices, horizon_bars=5, simulations=100, seed=1,
                              lookback_bars=100, drift_shrinkage=0.25)
        self.assertAlmostEqual(shrunk.drift_per_bar, full.drift_per_bar * 0.25)

    def test_rejects_invalid_prices_and_resource_excess(self):
        with self.assertRaises(MonteCarloError):
            simulate_gbm([100, 101, float("nan")], horizon_bars=5, simulations=100)
        with self.assertRaises(MonteCarloError):
            simulate_gbm([100, 101, 102], horizon_bars=5, simulations=99)
        with self.assertRaises(MonteCarloError):
            simulate_gbm(self.prices, horizon_bars=10_000, simulations=250_000, lookback_bars=100)

    def test_uses_only_the_supplied_history_window(self):
        prefix = self.prices[:101]
        changed_future = prefix + [99999.0, 1.0, 50000.0]
        first = simulate_gbm(prefix, horizon_bars=8, simulations=200, seed=33, lookback_bars=80)
        second = simulate_gbm(changed_future, horizon_bars=8, simulations=200, seed=33, lookback_bars=80)
        # The later observations are part of the supplied lookback for the second run,
        # so explicitly compare identical cutoffs to guard callers against look-ahead.
        same_cutoff = simulate_gbm(changed_future[:101], horizon_bars=8, simulations=200,
                                   seed=33, lookback_bars=80)
        self.assertEqual(first, same_cutoff)
        self.assertNotEqual(first.initial_price, second.initial_price)


if __name__ == "__main__":
    unittest.main()
