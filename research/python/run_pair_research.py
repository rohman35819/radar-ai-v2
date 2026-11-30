#!/usr/bin/env python3
"""Fetch two public Binance candle series and produce a pair research artifact."""
from __future__ import annotations
import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd

from fetch_ohlcv import BASE_URL, build_url, default_fetch, drop_incomplete, parse_klines, write_csv
from pair_trading import analyze_pair
from quant_data import load_ohlcv


def fetch_dataset(symbol, interval, limit, output):
    url=build_url(symbol,interval,limit,base_url=BASE_URL)
    rows=drop_incomplete(parse_klines(default_fetch(url)))
    if len(rows)<60: raise ValueError(f"{symbol}: hanya {len(rows)} candle lengkap; minimal 60")
    csv_path=write_csv(rows,output)
    dataset=load_ohlcv(csv_path,source=url,symbol=symbol,interval=interval,
      retrieved_at=datetime.now(timezone.utc).isoformat().replace("+00:00","Z"),data_kind="public_api")
    frame=pd.DataFrame([{"timestamp":c.timestamp,"close":c.close} for c in dataset.candles])
    frame.attrs["symbol"]=symbol
    return frame,dataset


def run_pair_pipeline(symbol_a,symbol_b,interval,limit,output_dir,zscore_window,fee_bps,slippage_bps):
    if symbol_a.upper()==symbol_b.upper(): raise ValueError("Dua simbol harus berbeda")
    output_dir.mkdir(parents=True,exist_ok=True)
    a,da=fetch_dataset(symbol_a.upper(),interval,limit,output_dir/f"{symbol_a.lower()}_{interval}.csv")
    b,db=fetch_dataset(symbol_b.upper(),interval,limit,output_dir/f"{symbol_b.lower()}_{interval}.csv")
    result=analyze_pair(a,b,zscore_window=zscore_window,timeframe=interval)
    result["data_provenance"]={"asset_a":dict(da.provenance),"asset_b":dict(db.provenance),
      "quality_asset_a":da.quality.to_dict(),"quality_asset_b":db.quality.to_dict()}
    result["cost_assumptions"]={"fee_bps_per_leg_turnover":fee_bps,"slippage_bps_per_leg_turnover":slippage_bps,
      "note":"Indicative only, not a fill simulator. Validate both legs, spread, funding, latency and partial fills."}
    result["execution"]={"orders_submitted":False,"private_api_used":False,"funds_moved":False}
    pd.DataFrame(result.pop("series")).to_csv(output_dir/"pair_spread_diagnostics.csv",index=False)
    result["artifacts"]=["pair_report.json","pair_spread_diagnostics.csv",
      f"{symbol_a.lower()}_{interval}.csv",f"{symbol_b.lower()}_{interval}.csv"]
    result["generated_at"]=datetime.now(timezone.utc).isoformat().replace("+00:00","Z")
    (output_dir/"pair_report.json").write_text(json.dumps(result,indent=2,sort_keys=True,allow_nan=False)+"\n",encoding="utf-8")
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--symbol-a",default="BTCUSDT"); p.add_argument("--symbol-b",default="ETHUSDT")
    p.add_argument("--interval",choices=["1m","5m","15m","1h","4h","1d"],default="5m")
    p.add_argument("--limit",type=int,default=1000); p.add_argument("--output-dir",default="research/python/output/pair-research")
    p.add_argument("--zscore-window",type=int,default=288); p.add_argument("--fee-bps",type=float,default=10.)
    p.add_argument("--slippage-bps",type=float,default=5.)
    a=p.parse_args()
    if not 60<=a.limit<=1000: p.error("--limit must be 60..1000")
    if not 0<=a.fee_bps<=1000 or not 0<=a.slippage_bps<=1000: p.error("fee/slippage bps must be 0..1000")
    r=run_pair_pipeline(a.symbol_a,a.symbol_b,a.interval,a.limit,Path(a.output_dir),a.zscore_window,a.fee_bps,a.slippage_bps)
    print(json.dumps({"status":r["status"],"symbols":r["symbols"],"timeframe":r["timeframe"],
      "observations":r["observations"],"tests":r["tests"],"report":str(Path(a.output_dir)/"pair_report.json")},
      indent=2,allow_nan=False))
    return 0

if __name__=="__main__": raise SystemExit(main())
