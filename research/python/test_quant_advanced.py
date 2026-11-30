import math
import unittest

from quant_advanced import (
    black_scholes_greeks, black_scholes_price, engle_granger_diagnostic,
    estimate_ou, hawkes_branching_ratio, hawkes_exponential_log_likelihood,
    implied_volatility, kelly_fraction, pearson_correlation, risk_neutral_density,
)


class AdvancedQuantTests(unittest.TestCase):
    def test_pearson_correlation(self):
        self.assertAlmostEqual(pearson_correlation([1,2,3],[2,4,6]),1.0)
        self.assertAlmostEqual(pearson_correlation([1,2,3],[6,4,2]),-1.0)
        self.assertIsNone(pearson_correlation([1,1,1],[2,3,4]))

    def test_engle_granger_reports_diagnostic_not_boolean(self):
        x=[100+math.sin(i/3)*2+i*.1 for i in range(100)]
        y=[1.7*v+3+math.sin(i/3)*.001 for i,v in enumerate(x)]
        result=engle_granger_diagnostic(y,x)
        self.assertAlmostEqual(result.hedge_ratio,1.7,places=2)
        self.assertEqual(result.status,"DIAGNOSTIC_ONLY_NONSTANDARD_CRITICAL_VALUES_REQUIRED")
        self.assertEqual(len(result.residuals),100)

    def test_ou_half_life_for_mean_reverting_process(self):
        spread=[math.sin(i*.2) for i in range(100)]
        result=estimate_ou(spread)
        self.assertTrue(result.stationary_ar1)
        self.assertGreater(result.half_life_steps,0)

    def test_hawkes_likelihood_and_stability(self):
        self.assertAlmostEqual(hawkes_branching_ratio(.4,1.0),.4)
        value=hawkes_exponential_log_likelihood([.2,.7,1.4],2.0,.5,.4,1.0)
        self.assertTrue(math.isfinite(value))
        with self.assertRaises(ValueError):
            hawkes_branching_ratio(1.1,1.0)

    def test_fractional_kelly(self):
        self.assertAlmostEqual(kelly_fraction(.6,1.0,.25),.05)
        self.assertEqual(kelly_fraction(.4,1.0,.5),0.0)

    def test_black_scholes_iv_and_greeks(self):
        price=black_scholes_price(100,100,1,.05,.2,"call")
        iv=implied_volatility(price,100,100,1,.05,"call")
        self.assertAlmostEqual(iv,.2,places=5)
        greeks=black_scholes_greeks(100,100,1,.05,.2,"call")
        self.assertTrue(0<greeks["delta"]<1)
        self.assertGreater(greeks["gamma"],0)
        self.assertGreater(greeks["vega_per_1_vol_point"],0)

    def test_risk_neutral_density_finite_difference(self):
        strikes=[80,90,100,110,120]
        calls=[black_scholes_price(100,k,1,.02,.25,"call") for k in strikes]
        density=risk_neutral_density(strikes,calls,.02,1)
        self.assertEqual(len(density),3)
        self.assertTrue(all(v>0 for v in density))

    def test_input_guards(self):
        with self.assertRaises(ValueError):
            pearson_correlation([1,2],[1])
        with self.assertRaises(ValueError):
            implied_volatility(100,100,100,1,.01)
        with self.assertRaises(ValueError):
            hawkes_exponential_log_likelihood([1,1],2,.5,.2,1)


if __name__ == "__main__":
    unittest.main()
