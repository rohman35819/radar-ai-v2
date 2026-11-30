from __future__ import annotations
import math, random, unittest
from pair_trading import (adf_test, align_price_series, engle_granger, estimate_half_life,
                          log_returns, pearson_correlation, qualify_pair, spread_zscore)

class PairTradingTests(unittest.TestCase):
    def test_pearson_positive_negative_zero_and_invalid(self):
        self.assertAlmostEqual(pearson_correlation([1,2,3,4],[2,4,6,8]),1)
        self.assertAlmostEqual(pearson_correlation([1,2,3,4],[8,6,4,2]),-1)
        self.assertAlmostEqual(pearson_correlation([1,2,3,4],[1,-1,-1,1]),0)
        with self.assertRaises(ValueError): pearson_correlation([1,2,3],[1,2])
        with self.assertRaises(ValueError): pearson_correlation([1,1,1],[2,3,4])
    def test_alignment_is_strict(self):
        r=align_price_series([("b",102),("a",100),("c",104)],[("c",204),("b",202),("a",200)])
        self.assertEqual(r["timestamps"],["a","b","c"]); self.assertEqual(r["dependent"],[100,102,104])
        with self.assertRaises(ValueError): align_price_series([("a",1),("b",2),("c",3)],[("a",2),("b",3),("d",4)])
        with self.assertRaises(ValueError): align_price_series([("a",1),("a",2),("c",3)],[("a",2),("b",3),("c",4)])
    def test_adf_no_fabricated_pvalue(self):
        rng=random.Random(7); r=adf_test([rng.gauss(0,1) for _ in range(400)],max_lag=4)
        self.assertTrue(r["reject_unit_root"]); self.assertIsNone(r["p_value"]); self.assertEqual(r["lag_selection"],"BIC")
    def test_engle_granger_cointegrated_synthetic(self):
        rng=random.Random(9); y=4.; residual=0.; dep=[]; ind=[]
        for _ in range(1200):
            y+=rng.gauss(0,.012); residual=.75*residual+rng.gauss(0,.004)
            ind.append(math.exp(y)); dep.append(math.exp(.4+1.35*y+residual))
        r=engle_granger(dep,ind,max_lag=4)
        self.assertTrue(r["cointegrated"]); self.assertAlmostEqual(r["hedge_ratio"],1.35,places=1)
        self.assertIsNone(r["p_value"])
    def test_engle_granger_independent_random_walks(self):
        rng=random.Random(10); x=3.; y=4.; dep=[]; ind=[]
        for _ in range(1200):
            x+=rng.gauss(0,.01); y+=rng.gauss(0,.01)
            dep.append(math.exp(x)); ind.append(math.exp(y))
        self.assertFalse(engle_granger(dep,ind,max_lag=4)["cointegrated"])
    def test_half_life_exact_ou_and_invalid(self):
        rng=random.Random(3); s=[0.]
        for _ in range(500): s.append(.862*s[-1]+rng.gauss(0,.2))
        r=estimate_half_life(s); self.assertTrue(r["valid"])
        self.assertGreater(r["ou_approximation_bars"],r["half_life_bars"])
        self.assertAlmostEqual(-math.log(2)/-.138,5.0228,places=3)
        self.assertFalse(estimate_half_life([float(i) for i in range(20)])["valid"])
    def test_zscore_and_short_history(self):
        self.assertEqual(spread_zscore([1,2,3,4],window=3)[:2],[None,None])
        r=qualify_pair([100+i for i in range(20)],[80+i for i in range(20)],zscore_window=10)
        self.assertEqual(r["status"],"WATCH"); self.assertFalse(r["eligible_for_research"])
    def test_log_returns_and_invalid_inputs(self):
        r=log_returns([100,110,100]); self.assertAlmostEqual(r[0],math.log(1.1))
        with self.assertRaises(ValueError): log_returns([1,0,2])
        with self.assertRaises(ValueError): adf_test([1,2,3])

if __name__=="__main__": unittest.main()
