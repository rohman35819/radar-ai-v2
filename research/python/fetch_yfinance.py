#!/usr/bin/env python3
"""Optional supplementary Yahoo Finance downloader; never the canonical crypto feed."""
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import yfinance as yf

from quant_data import REQUIRED_COLUMNS, load_ohlcv


def download(symbol: str, period: str, interval: str, output: Path) -> dict:
    frame = yf.download(symbol, period=period, interval=interval, auto_adjust=False,
                        actions=False, progress=False, threads=False)
    if frame.empty:
        raise ValueError("Yahoo Finance returned no rows")
    if hasattr(frame.columns, "nlevels") and frame.columns.nlevels > 1:
        frame.columns = frame.columns.get_level_values(0)
    frame.columns = [str(c[0] if isinstance(c, tuple) else c).lower() for c in frame.columns]
    required = {"open", "high", "low", "close", "volume"}
    if not required.issubset(set(frame.columns)):
        raise ValueError(f"Missing Yahoo OHLCV columns: {sorted(required - set(frame.columns))}")
    frame = frame.reset_index()
    time_col = "datetime" if "Datetime" in frame.columns else "date" if "Date" in frame.columns else frame.columns[0]
    frame = frame.rename(columns={time_col: "timestamp"})
    timestamps = []
    for value in frame["timestamp"]:
        stamp = value.to_pydatetime() if hasattr(value, "to_pydatetime") else value
        if stamp.tzinfo is None:
            stamp = stamp.replace(tzinfo=timezone.utc)
        timestamps.append(stamp.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"))
    frame["timestamp"] = timestamps
    frame = frame[["timestamp", "open", "high", "low", "close", "volume"]]
    output.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(output, index=False)
    # The shared loader applies the same strict UTC/OHLCV/gap checks used by Binance.
    dataset = load_ohlcv(output, source="Yahoo Finance via yfinance", symbol=symbol,
                         interval=interval, retrieved_at=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                         data_kind="supplementary_external")
    raw_hash = hashlib.sha256(output.read_bytes()).hexdigest()
    provenance = {"provider": "Yahoo Finance", "symbol": symbol, "period": period, "interval": interval,
                  "retrieved_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                  "rows": len(dataset.candles), "checksum_sha256": raw_hash,
                  "warning": "Supplementary/unofficial feed; do not silently merge with Binance candles."}
    output.with_suffix(".provenance.json").write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")
    return provenance


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", required=True)
    parser.add_argument("--period", default="1y")
    parser.add_argument("--interval", default="1d")
    parser.add_argument("--output", default="research/python/output/yfinance_supplementary.csv")
    args = parser.parse_args()
    print(json.dumps(download(args.symbol, args.period, args.interval, Path(args.output)), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
