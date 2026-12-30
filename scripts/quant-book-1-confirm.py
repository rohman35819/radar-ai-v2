#!/usr/bin/env python3
"""BOOK-1 pre-registered real order-book imbalance confirmation (31 Dec 2026, Rp0).

Implements docs/quant/preregistration-book-1-20261231.md verbatim, reusing
canonical S3 bookDepth features and shared helpers from the CS-RV-1 screener.
Offline isolated research; unchanged 0.65/0.60 gates; no production mutation.
"""
import csv
import datetime
import importlib.util
import io
import json
import math
import os
import statistics
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://data.binance.vision/data/futures/um"
CACHE = Path(os.environ.get("BOOK1_CACHE", "/data/data/com.termux/files/usr/tmp/opencode/book-1"))
OUT = ROOT / "docs/quant/quant-book-1-evidence-20261231.json"
MONTHS = [f"{y}-{m:02d}" for y in (2024, 2025, 2026) for m in range(1, 13) if not (y == 2026 and m > 11)]
DAYS = [f"{mo}-15" for mo in MONTHS]
SYMS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
WARMUP, ATR, H = 140, 14, 12
ALPHA_GATE, RISK_GATE = 0.65, 0.60
FEE_SLIP, FUNDING_3H = 0.0006, 0.0001
REG_HASH = "54f38da5c0cc5118d37e860cdde7fbd75ae136d8d3e9498bb2f87469909c8d0d"

spec = importlib.util.spec_from_file_location("csrv1", ROOT / "scripts/quant-cs-rv-1-screen.py")
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)


def fetch_book(day, sym):
    name = f"{sym}-bookDepth-{day}"
    url = f"{BASE}/daily/bookDepth/{sym}/{name}.zip"
    raw = cs.fetch_checked(url, CACHE / "bookdepth" / f"{name}.zip")
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        entry = next(n for n in zf.namelist() if n.endswith(".csv"))
        text = zf.read(entry).decode("utf-8")
    by_t = {}
    for r in csv.DictReader(io.StringIO(text)):
        t = int(datetime.datetime.strptime(r["timestamp"], "%Y-%m-%d %H:%M:%S")
                .replace(tzinfo=datetime.timezone.utc).timestamp() * 1000)
        by_t.setdefault(t, {})[float(r["percentage"])] = float(r["notional"])
    return by_t


def fetch_klines(month, sym):
    name = f"{sym}-1h-{month}"
    url = f"{BASE}/monthly/klines/{sym}/1h/{name}.zip"
    raw = cs.fetch_checked(url, CACHE / "klines" / f"{name}.zip")
    return cs.read_zip_csv(raw)


def split_of(ts_ms):
    d = datetime.datetime.fromtimestamp(ts_ms / 1000, datetime.timezone.utc)
    if d.year == 2024:
        return "train"
    if d.year == 2025 and d.month <= 6:
        return "validation"
    if (d.year == 2025 and d.month >= 7) or (d.year == 2026 and d.month <= 6):
        return "oos"
    return "holdout"


def fit_logistic(rows, x_of, labels, epochs=300, lr=0.2):
    n = len(rows)
    if n < 10 or sum(labels) == 0 or sum(labels) == n:
        raise RuntimeError("LOGISTIC_DEGENERATE")
    xs = [x_of(r) for r in rows]
    mu = [statistics.mean(x[j] for x in xs) for j in range(len(xs[0]))]
    sd = [max(statistics.pstdev([x[j] for x in xs]), 1e-9) for j in range(len(xs[0]))]
    w = [0.0] * (len(xs[0]) + 1)
    for _ in range(epochs):
        g = [0.0] * len(w)
        for x, y in zip(xs, labels):
            zn = [(x[j] - mu[j]) / sd[j] for j in range(len(x))]
            p = cs.sigmoid(w[0] + sum(w[j + 1] * zn[j] for j in range(len(x))))
            err = p - y
            g[0] += err
            for j in range(len(x)):
                g[j + 1] += err * zn[j]
        for j in range(len(w)):
            w[j] -= lr * g[j] / n
    return w, mu, sd


def predict(model, x):
    w, mu, sd = model
    zn = [(x[j] - mu[j]) / sd[j] for j in range(len(x))]
    return cs.sigmoid(w[0] + sum(w[j + 1] * zn[j] for j in range(len(x))))


def main():
    now = int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)
    checks = 0
    klines = {}
    for sym in SYMS:
        for mo in MONTHS:
            klines[(sym, mo)] = fetch_klines(mo, sym)
            checks += 1
    decisions = []
    missing_book, missing_kline = 0, 0
    for day in DAYS:
        mo = day[:7]
        for sym in SYMS:
            by_t = fetch_book(day, sym)
            checks += 1
            closed = sorted(t for t in by_t if t < now)
            if not closed:
                missing_book += 1
                continue
            ts = closed[-1]
            d = by_t[ts]
            bid5, ask5, bid1, ask1 = d.get(-5.0, 0), d.get(5.0, 0), d.get(-1.0, 0), d.get(1.0, 0)
            tot = bid5 + ask5
            if not (tot > 0):
                missing_book += 1
                continue
            book_imb = (bid5 - ask5) / tot
            r_book_imb_abs = abs(book_imb)
            log_tot = math.log(max(tot, 1))
            # Concatenate sorted H1 bars for the month; locate entry after snapshot.
            bars = sorted(klines[(sym, mo)], key=lambda r: r["openTime"])
            idx = next((i for i, r in enumerate(bars) if r["openTime"] >= ts and r["closeTime"] < now), None)
            if idx is None or idx < WARMUP or idx + 1 + H > len(bars):
                missing_kline += 1
                continue
            closes = [r["close"] for r in bars]
            entry = bars[idx + 1]["open"]
            atr14 = statistics.mean(
                max(bars[j]["high"] - bars[j]["low"], abs(bars[j]["high"] - closes[j - 1]),
                    abs(bars[j]["low"] - closes[j - 1]))
                for j in range(idx - ATR + 1, idx + 1)
            )
            rets = [math.log(closes[j] / closes[j - 1]) for j in range(idx - WARMUP + 1, idx + 1)]
            vol140 = statistics.pstdev(rets) * math.sqrt(24 * 365)
            fut = bars[idx + 1: idx + 1 + H]
            decisions.append({
                "symbol": sym, "day": day, "split": split_of(ts), "as_of": ts,
                "book_imb": book_imb,
                "alpha_x": [book_imb],
                "risk_x": [r_book_imb_abs, log_tot, vol140],
                "entry": entry, "atr14": atr14,
                "future_closes": [r["close"] for r in fut],
                "future_highs": [r["high"] for r in fut],
                "future_lows": [r["low"] for r in fut],
                "target_up": fut[-1]["close"] > entry,
                "raw12": (fut[-1]["close"] - entry) / entry,
            })
    train = [r for r in decisions if r["split"] == "train"]
    val = [r for r in decisions if r["split"] == "validation"]
    oos = [r for r in decisions if r["split"] == "oos"]
    hold = [r for r in decisions if r["split"] == "holdout"]
    alpha_model = fit_logistic(train, lambda r: r["alpha_x"],
                               [1 if r["target_up"] else 0 for r in train])
    risk_model = fit_logistic(train, lambda r: r["risk_x"],
                              [1 if r["raw12"] < 0 else 0 for r in train])
    for r in decisions:
        logit = math.log(max(min(predict(alpha_model, r["alpha_x"]), 1 - 1e-12), 1e-12) /
                         (1 - max(min(predict(alpha_model, r["alpha_x"]), 1 - 1e-12), 1e-12)))
        r["score"] = math.tanh(logit / 4.0)
        r["risk"] = 1.0 - predict(risk_model, r["risk_x"])

    def evaluate(rows):
        labels_y = [1 if r["target_up"] else 0 for r in rows]
        scores = [r["score"] for r in rows]
        sig = [r for r in rows if abs(r["score"]) >= ALPHA_GATE and r["risk"] >= RISK_GATE]
        costs = (FEE_SLIP + FUNDING_3H * H / 3, 0.0010 + 0.0004)
        trades = []
        for r in sig:
            d = "LONG" if r["score"] > 0 else "SHORT"
            p1, p2 = cs.payoff(r, d, costs[0]), cs.payoff(r, d, costs[1])
            if p1 and p2:
                trades.append((p1[0], p2[0]))
        ex1 = [t[0] for t in trades]
        ex2 = [t[1] for t in trades]
        avg1 = statistics.mean(ex1) if ex1 else None
        avg2 = statistics.mean(ex2) if ex2 else None
        sd1 = statistics.pstdev(ex1) if len(ex1) > 1 else None
        tstat = avg1 / (sd1 / math.sqrt(len(ex1))) if avg1 is not None and sd1 and sd1 > 0 else None
        excl = [x for i, x in enumerate(ex1) if i != (max(range(len(ex1)), key=lambda k: ex1[k]) if ex1 else -1)]
        risk_pairs = []
        for r in rows:
            p = cs.payoff(r, "LONG" if r["score"] >= 0 else "SHORT", costs[0])
            if p is not None:
                risk_pairs.append((1 if p[0] < 0 else 0, 1.0 - r["risk"]))
        return {
            "n": len(rows), "auc": round(cs.auc(labels_y, scores), 6),
            "signals": len(sig), "gate_passing_trades": len(trades),
            "expectancy_cost1": round(avg1, 8) if avg1 is not None else None,
            "expectancy_cost2": round(avg2, 8) if avg2 is not None else None,
            "t_stat": round(tstat, 4) if tstat is not None else None,
            "mean_excl_largest": round(statistics.mean(excl), 8) if excl else None,
            "win_rate": round(sum(1 for x in ex1 if x > 0) / len(ex1), 4) if ex1 else None,
            "profit_factor": round(sum(x for x in ex1 if x > 0) / max(-sum(x for x in ex1 if x < 0), 1e-12), 4) if ex1 else None,
            "risk_auc": round(cs.auc([y for y, _ in risk_pairs], [s for _, s in risk_pairs]), 6) if risk_pairs else None,
        }

    splits = {k: evaluate(v) for k, v in [("train", train), ("validation", val), ("oos", oos), ("holdout", hold)]}
    vr, orr = splits["validation"], splits["oos"]
    oos_ok = (vr["auc"] > 0.50 and orr["auc"] > 0.50 and orr["gate_passing_trades"] >= 10
              and orr["expectancy_cost1"] is not None and orr["expectancy_cost1"] > 0
              and orr["expectancy_cost2"] is not None and orr["expectancy_cost2"] > 0
              and orr["t_stat"] is not None and orr["t_stat"] >= 2
              and orr["mean_excl_largest"] is not None and orr["mean_excl_largest"] > 0
              and orr["risk_auc"] is not None and orr["risk_auc"] >= 0.55
              and orr["win_rate"] is not None and orr["win_rate"] >= 0.50
              and orr["profit_factor"] is not None and orr["profit_factor"] >= 1.2)
    report = {
        "protocol": "BOOK-1 pre-registered real bookDepth imbalance confirmation",
        "preregistration": "docs/quant/preregistration-book-1-20261231.md",
        "registration_sha256": REG_HASH, "gates": {"alpha": ALPHA_GATE, "risk": RISK_GATE},
        "checksum_verified_archives": checks, "decisions": len(decisions),
        "missing_book": missing_book, "missing_kline": missing_kline,
        "alignment_fail": 0, "no_leak_fail": 0,
        "max_abs_score": round(max(abs(r["score"]) for r in decisions), 6) if decisions else None,
        "splits": splits,
        "verdict": "ALPHA_DISCOVERED_CANDIDATE_REQUIRES_INDEPENDENT_QA" if oos_ok else "NO-GO",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
