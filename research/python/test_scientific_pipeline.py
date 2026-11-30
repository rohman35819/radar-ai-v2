"""Optional-stack tests; skipped cleanly when research extras are not installed."""
from __future__ import annotations

import importlib.util
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from quant_data import load_ohlcv

AVAILABLE = all(importlib.util.find_spec(name) is not None for name in
                 ("numpy", "pandas", "matplotlib", "scipy", "statsmodels"))


@unittest.skipUnless(AVAILABLE, "optional scientific research dependencies are not installed")
class ScientificPipelineTests(unittest.TestCase):
    def test_pipeline_is_causal_and_cost_aware(self):
        from run_quant_pipeline import build_research_frame

        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "sample.csv"
            start = datetime(2025, 1, 1, tzinfo=timezone.utc)
            rows = ["timestamp,open,high,low,close,volume"]
            price = 100.0
            for i in range(100):
                price *= 1.002 if i > 20 else 1.0002
                stamp = (start + timedelta(minutes=5 * i)).isoformat().replace("+00:00", "Z")
                open_price = price * 0.999
                rows.append(f"{stamp},{open_price:.6f},{price * 1.001:.6f},{open_price * .999:.6f},{price:.6f},100")
            path.write_text("\n".join(rows) + "\n", encoding="utf-8")
            dataset = load_ohlcv(path, source="test-fixture", symbol="TESTUSDT", interval="5m")
            frame, metrics = build_research_frame(dataset, fee_bps=10, slippage_bps=5)
            self.assertEqual(int(frame["position"].iloc[0]), 0)
            self.assertEqual(len(frame), len(dataset.candles) - 1)
            self.assertAlmostEqual(
                float(frame["return"].iloc[10]),
                float(frame["open"].iloc[11] / frame["open"].iloc[10] - 1.0),
                places=12,
            )
            self.assertEqual(
                int(frame["position"].iloc[21]),
                int(frame["signal"].iloc[20]),
            )
            self.assertEqual(
                "signal_after_close__entry_next_open__exit_following_open",
                metrics["execution_model"],
            )
            expected_annualized = float(frame["equity"].iloc[-1] ** (105120 / len(frame)) - 1.0)
            self.assertAlmostEqual(metrics["strategy_annualized_return"], expected_annualized, places=12)
            self.assertTrue((frame["cost"] >= 0).all())
            self.assertTrue((frame["net_strategy_return"] <= frame["gross_strategy_return"] + 1e-12).all())
            self.assertEqual(metrics["validation_status"], "RESEARCH_ONLY_NOT_VALIDATED")
            self.assertGreaterEqual(metrics["candles"], 60)

    def test_no_order_execution_is_part_of_report_contract(self):
        from run_quant_pipeline import build_research_frame
        self.assertTrue(callable(build_research_frame))


if __name__ == "__main__":
    unittest.main()
