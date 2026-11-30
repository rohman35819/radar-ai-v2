#!/usr/bin/env python3
"""Fetch public Binance candles and run a causal, cost-aware research pipeline.

This is a research/signal-generation workflow only. It never submits exchange
orders, accesses private account data, or moves funds.
"""
from __future__ import annotations

import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from scipy.stats import kurtosis, skew
from statsmodels.tsa.stattools import adfuller

from fetch_ohlcv import BASE_URL, default_fetch, build_url, drop_incomplete, parse_klines, write_csv
from quant_data import load_ohlcv

PERIODS_PER_YEAR = {"1m": 525600, "5m": 105120, "15m": 35040, "1h": 8760, "4h": 2190, "1d": 365}


def build_research_frame(dataset: Any, *, fee_bps: float, slippage_bps: float) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Build causal breakout signals; execute at the next candle close-to-close return."""
    rows = [{
        "timestamp": c.timestamp, "open": c.open, "high": c.high,
        "low": c.low, "close": c.close, "volume": c.volume,
    } for c in dataset.candles]
    frame = pd.DataFrame(rows)
    frame["close_return"] = frame["close"].pct_change().fillna(0.0)
    frame["sma20"] = frame["close"].rolling(20, min_periods=20).mean()
    frame["prior_high20"] = frame["high"].rolling(20, min_periods=20).max().shift(1)
    frame["volatility20"] = frame["close_return"].rolling(20, min_periods=20).std(ddof=1) * math.sqrt(PERIODS_PER_YEAR[dataset.quality.interval])
    frame["signal"] = ((frame["close"] > frame["prior_high20"]) & (frame["close"] > frame["sma20"])).astype(int)
    # Signal is known only after close[i]. Enter at open[i+1] and mark PnL
    # to open[i+2]; align that executable open-to-open return on row i+1.
    frame["position"] = frame["signal"].shift(1).fillna(0).astype(int)
    frame["return"] = frame["open"].shift(-1) / frame["open"] - 1.0
    frame = frame.iloc[:-1].copy()  # final candle has no next-open exit price
    frame["turnover"] = frame["position"].diff().abs().fillna(frame["position"].abs())
    cost_rate = (fee_bps + slippage_bps) / 10000.0
    frame["gross_strategy_return"] = frame["position"] * frame["return"]
    frame["cost"] = frame["turnover"] * cost_rate
    frame["net_strategy_return"] = frame["gross_strategy_return"] - frame["cost"]
    frame["equity"] = (1.0 + frame["net_strategy_return"]).cumprod()
    frame["buy_hold_equity"] = (1.0 + frame["return"]).cumprod()

    returns = frame["net_strategy_return"].to_numpy(dtype=float)
    active = returns[frame["position"].to_numpy(dtype=int) != 0]
    std = float(np.std(returns, ddof=1)) if len(returns) > 1 else 0.0
    sharpe = float(np.mean(returns) / std * math.sqrt(PERIODS_PER_YEAR[dataset.quality.interval])) if std > 0 else None
    peak = frame["equity"].cummax()
    drawdown = frame["equity"] / peak - 1.0
    total_return = float(frame["equity"].iloc[-1] - 1.0)
    periods = max(len(frame), 1)  # one forward open-to-open return per retained row
    annualized = float(frame["equity"].iloc[-1] ** (PERIODS_PER_YEAR[dataset.quality.interval] / periods) - 1.0) if frame["equity"].iloc[-1] > 0 else None
    adf = None
    if len(frame) >= 50 and np.isfinite(frame["close_return"]).all():
        try:
            adf_result = adfuller(frame["close_return"].iloc[1:].to_numpy(), autolag="AIC")
            adf = {"statistic": float(adf_result[0]), "pvalue": float(adf_result[1])}
        except (ValueError, np.linalg.LinAlgError):
            adf = {"status": "insufficient_variation"}
    return_skew = float(skew(returns, bias=False)) if len(returns) > 2 else None
    return_kurtosis = float(kurtosis(returns, fisher=True, bias=False)) if len(returns) > 3 else None
    if return_skew is not None and not math.isfinite(return_skew):
        return_skew = None
    if return_kurtosis is not None and not math.isfinite(return_kurtosis):
        return_kurtosis = None
    metrics = {
        "candles": int(len(frame)),
        "strategy_total_return": total_return,
        "strategy_annualized_return": annualized,
        "buy_hold_total_return": float(frame["buy_hold_equity"].iloc[-1] - 1.0),
        "max_drawdown": float(drawdown.min()),
        "sharpe_annualized": sharpe,
        "exposure_pct": float((frame["position"] != 0).mean() * 100.0),
        "position_changes": int((frame["turnover"] > 0).sum()),
        "mean_active_return_per_bar": float(np.mean(active)) if len(active) else None,
        "return_skew": return_skew,
        "return_excess_kurtosis": return_kurtosis,
        "adf_return_diagnostic": adf,
        "fee_bps_per_turnover": fee_bps,
        "slippage_bps_per_turnover": slippage_bps,
        "validation_status": "RESEARCH_ONLY_NOT_VALIDATED",
        "execution_model": "signal_after_close__entry_next_open__exit_following_open",
        "warning": "Single-window diagnostic only; no walk-forward/OOS certification and no order execution.",
    }
    return frame, metrics


def run_pipeline(symbol: str, interval: str, limit: int, output_dir: Path, fee_bps: float, slippage_bps: float) -> dict[str, Any]:
    if interval not in PERIODS_PER_YEAR:
        raise ValueError(f"Unsupported interval: {interval}")
    url = build_url(symbol, interval, limit, base_url=BASE_URL)
    payload = default_fetch(url)
    rows = drop_incomplete(parse_klines(payload))
    if len(rows) < 60:
        raise ValueError(f"Only {len(rows)} complete candles; at least 60 are required")
    output_dir.mkdir(parents=True, exist_ok=True)
    csv_path = write_csv(rows, output_dir / f"{symbol.lower()}_{interval}.csv")
    dataset = load_ohlcv(csv_path, source=url, symbol=symbol.upper(), interval=interval,
                         retrieved_at=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                         data_kind="public_api")
    frame, metrics = build_research_frame(dataset, fee_bps=fee_bps, slippage_bps=slippage_bps)
    frame.to_csv(output_dir / "signals_and_returns.csv", index=False)
    fig, ax = plt.subplots(figsize=(11, 5))
    ax.plot(pd.to_datetime(frame["timestamp"], utc=True), frame["equity"], label="Strategy (net costs)")
    ax.plot(pd.to_datetime(frame["timestamp"], utc=True), frame["buy_hold_equity"], label="Buy & hold")
    ax.set_title(f"{symbol.upper()} {interval} — research diagnostic")
    ax.set_ylabel("Growth of 1.0")
    ax.legend()
    fig.tight_layout()
    fig.savefig(output_dir / "equity_curve.png", dpi=130)
    plt.close(fig)
    report = {
        "schema_version": "1.0.0",
        "generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": "Binance public market data",
        "symbol": symbol.upper(),
        "interval": interval,
        "data_quality": dataset.quality.to_dict(),
        "data_provenance": dict(dataset.provenance),
        "metrics": metrics,
        "artifacts": ["signals_and_returns.csv", "equity_curve.png"],
        "execution": {"orders_submitted": False, "private_api_used": False, "funds_moved": False},
    }
    (output_dir / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", default="BTCUSDT")
    parser.add_argument("--interval", choices=sorted(PERIODS_PER_YEAR), default="5m")
    parser.add_argument("--limit", type=int, default=1000)
    parser.add_argument("--output-dir", default="research/python/output/scientific-run")
    parser.add_argument("--fee-bps", type=float, default=10.0)
    parser.add_argument("--slippage-bps", type=float, default=5.0)
    args = parser.parse_args()
    if not 60 <= args.limit <= 1000:
        parser.error("--limit must be 60..1000")
    if not 0 <= args.fee_bps <= 1000 or not 0 <= args.slippage_bps <= 1000:
        parser.error("fee/slippage bps must be 0..1000")
    report = run_pipeline(args.symbol, args.interval, args.limit, Path(args.output_dir), args.fee_bps, args.slippage_bps)
    print(json.dumps({"symbol": report["symbol"], "interval": report["interval"], "metrics": report["metrics"],
                      "report": str(Path(args.output_dir) / "report.json")}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
