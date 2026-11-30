from __future__ import annotations
import importlib.util
import math, random, unittest

AVAILABLE = all(importlib.util.find_spec(name) is not None for name in
                ("numpy", "pandas", "scipy", "statsmodels"))
if AVAILABLE:
    import pandas as pd
else:
    pd = None


def make_pair(seed, cointegrated, n=1600):
    rng=random.Random(seed); x=4.; y=3.; residual=0.
    stamps=pd.date_range("2025-01-01",periods=n,freq="5min",tz="UTC")
    a=[]; b=[]
    for _ in range(n):
        y+=rng.gauss(0,.008)
        if cointegrated:
            residual=.80*residual+rng.gauss(0,.003); x=.35+1.20*y+residual
        else: x+=rng.gauss(0,.008)
        a.append(math.exp(x)); b.append(math.exp(y))
    return pd.DataFrame({"timestamp":stamps,"close":a}),pd.DataFrame({"timestamp":stamps,"close":b})


@unittest.skipUnless(AVAILABLE, "optional scientific research dependencies are not installed")
class PairTradingResearchTests(unittest.TestCase):
    def test_alignment_rejects_missing_or_duplicate_bars(self):
        from pair_trading import align_close_series
        a,b=make_pair(4,True,100)
        x,y=align_close_series(a,b); self.assertTrue(x.index.equals(y.index))
        with self.assertRaises(ValueError): align_close_series(a,b.iloc[:-1])
        with self.assertRaises(ValueError): align_close_series(pd.concat([a,a.iloc[[-1]]]),b)

    def test_engle_granger_and_half_life_on_synthetic_cointegrated_pair(self):
        from pair_trading import analyze_pair
        a,b=make_pair(12,True); a.attrs["symbol"]="BTCUSDT"; b.attrs["symbol"]="ETHUSDT"
        r=analyze_pair(a,b,zscore_window=288,timeframe="5m")
        self.assertEqual(r["status"],"QUALIFIED",r["tests"])
        self.assertLess(r["tests"]["cointegration"]["p_value"],.05)
        self.assertTrue(r["tests"]["half_life"]["pass"])
        self.assertIsNotNone(r["latest_zscore"])
        self.assertEqual(r["authorization"],"RESEARCH_ONLY_NOT_TRADE_AUTHORIZATION")

    def test_independent_random_walks_fail_cointegration(self):
        from pair_trading import analyze_pair
        from pair_trading import analyze_pair
        a,b=make_pair(17,False); r=analyze_pair(a,b,zscore_window=288)
        self.assertFalse(r["tests"]["cointegration"]["pass"])
        self.assertNotEqual(r["status"],"QUALIFIED")

    def test_adf_spread_diagnostic_is_not_substituted_for_eg_test(self):
        from pair_trading import analyze_pair
        from pair_trading import analyze_pair
        a,b=make_pair(22,True); r=analyze_pair(a,b)
        self.assertIn("p_value",r["tests"]["adf_spread_diagnostic"])
        self.assertEqual(r["tests"]["cointegration"]["method"],"Engle-Granger / MacKinnon")

    def test_invalid_prices_and_zscore_window_fail(self):
        from pair_trading import analyze_pair
        from pair_trading import analyze_pair
        a,b=make_pair(7,True,100); a.loc[0,"close"]=0
        with self.assertRaises(ValueError): analyze_pair(a,b,zscore_window=20)
        a,b=make_pair(7,True,100)
        with self.assertRaises(ValueError): analyze_pair(a,b,zscore_window=101)

    def test_constant_return_series_fails_closed(self):
        from pair_trading import analyze_pair
        a,b=make_pair(31,True,100)
        a["close"]=100.0
        with self.assertRaisesRegex(ValueError, "seri konstan"):
            analyze_pair(a,b,zscore_window=20)


if __name__=="__main__": unittest.main()
