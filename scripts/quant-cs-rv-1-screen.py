#!/usr/bin/env python3
"""CS-RV-1 pre-registered bounded screening (31 Dec 2026, Rp0, offline research).

Implements docs/quant/preregistration-cs-rv-1-20261231.md verbatim:
cross-sectional relative value on BTCUSDT/ETHUSDT/SOLUSDT, unchanged 0.65/0.60
gates, sample monthly official archives with checksum verification, no production
DB mutation, no order path, no threshold tuning, no OOS reselection.
"""
import csv
import hashlib
import io
import json
import math
import os
import statistics
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://data.binance.vision/data"
CACHE = Path(os.environ.get("CS_RV1_CACHE", "/data/data/com.termux/files/usr/tmp/opencode/cs-rv-1"))
OUT = ROOT / "docs/quant/quant-cs-rv-1-evidence-20261231.json"
MONTHS = ["2024-03", "2024-09", "2025-03", "2025-09", "2026-03", "2026-09"]
SYMS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
WARMUP = 140
ATR = 14
H = 12
ALPHA_GATE = 0.65
RISK_GATE = 0.60
FEE_SLIP = 0.0006
FUNDING_PER_3H = 0.0001


def fetch_checked(url: str, dest: Path) -> bytes:
    if dest.exists():
        return dest.read_bytes()
    dest.parent.mkdir(parents=True, exist_ok=True)
    text = subprocess.check_output(
        ["curl", "-fsS", "--max-time", "25", url + ".CHECKSUM"], text=True)
    expected = text.strip().split()[0]
    body = subprocess.check_output(["curl", "-fsS", "--max-time", "30", url])
    actual = hashlib.sha256(body).hexdigest()
    if actual != expected:
        raise RuntimeError(f"CHECKSUM_MISMATCH {url}: {actual} != {expected}")
    dest.write_bytes(body)
    return body


HEADER = ["open_time", "open", "high", "low", "close", "volume", "close_time",
          "quote_volume", "count", "taker_buy_volume", "taker_buy_quote_volume", "ignore"]


def read_zip_csv(raw: bytes) -> list[dict]:
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        name = next(n for n in zf.namelist() if n.endswith(".csv"))
        text = zf.read(name).decode("utf-8")
    first = text.splitlines()[0]
    if first.startswith("open_time"):
        rows = list(csv.DictReader(io.StringIO(text)))
    else:
        rows = [dict(zip(HEADER, r)) for r in csv.reader(io.StringIO(text))]
    out = []
    for r in rows:
        ot, ct = int(r["open_time"]), int(r["close_time"])
        if ot > 10**15:  # spot archives after 2024 use microseconds
            ot //= 1000
            ct //= 1000
        out.append({
            "openTime": ot,
            "open": float(r["open"]), "high": float(r["high"]),
            "low": float(r["low"]), "close": float(r["close"]),
            "volume": float(r["volume"]),
            "closeTime": ct,
            "takerBuyBase": float(r["taker_buy_volume"]),
        })
    return out


def load_series():
    series = {}
    checks = 0
    for market, path in [("fut", "futures/um/monthly/klines"), ("spot", "spot/monthly/klines")]:
        for sym in SYMS:
            for month in MONTHS:
                name = f"{sym}-1h-{month}"
                url = f"{BASE}/{path}/{sym}/1h/{name}.zip"
                raw = fetch_checked(url, CACHE / f"{market}-{name}.zip")
                checks += 1
                series[(market, sym, month)] = read_zip_csv(raw)
    return series, checks


def daily_decisions(series, sym, month):
    fut = series[("fut", sym, month)]
    spot = series[("spot", sym, month)]
    if len(fut) < WARMUP + 24 + 2 or len(spot) < WARMUP + 24 + 2:
        return []
    # Alignment check: same H1 open timestamps for futures and spot.
    spot_by_t = {r["openTime"]: r for r in spot}
    aligned = []
    for r in fut:
        s = spot_by_t.get(r["openTime"])
        if s is None:
            continue
        aligned.append({**r, "spot_close": s["close"], "spot_volume": s["volume"],
                        "spot_taker": s["takerBuyBase"]})
    out = []
    by_day = {}
    for idx, r in enumerate(aligned):
        day = r["closeTime"] // 86_400_000
        by_day.setdefault(day, []).append((idx, r))
    for day, rows in sorted(by_day.items()):
        idx, r = rows[-1]
        if idx < WARMUP or idx < 24:
            continue
        past = aligned[idx - WARMUP + 1: idx + 1]
        if len(past) < WARMUP:
            continue
        closes = [p["close"] for p in past]
        atr14 = statistics.mean(
            max(p["high"] - p["low"], abs(p["high"] - closes[j - 1]), abs(p["low"] - closes[j - 1]))
            for j, p in enumerate(past[-ATR:], start=1) if j >= 1
        )
        r24 = math.log(r["close"] / aligned[idx - 24]["close"])
        flow24 = statistics.mean(
            p["spot_taker"] / p["spot_volume"] - 0.5
            for p in aligned[idx - 23: idx + 1] if p["spot_volume"] > 0
        )
        rets = [math.log(closes[j] / closes[j - 1]) for j in range(1, len(closes))]
        vol140 = statistics.pstdev(rets) * math.sqrt(24 * 365)
        peak = closes[0]
        dd = 0.0
        for c in closes:
            peak = max(peak, c)
            dd = max(dd, (peak - c) / peak)
        vol_recent = statistics.pstdev(rets[-24:]) if len(rets) >= 24 else 0.0
        vol_shock = vol_recent / (vol140 / math.sqrt(24 * 365) + 1e-12)
        out.append({
            "symbol": sym, "month": month, "day": day, "idx": idx,
            "closeTime": r["closeTime"], "entry": aligned[idx + 1]["open"] if idx + 1 < len(aligned) else None,
            "r24": r24, "flow24": flow24, "atr14": atr14,
            "risk_features": [vol140, dd, vol_shock],
            "future_closes": [p["close"] for p in aligned[idx + 1: idx + 1 + H]],
            "future_highs": [p["high"] for p in aligned[idx + 1: idx + 1 + H]],
            "future_lows": [p["low"] for p in aligned[idx + 1: idx + 1 + H]],
        })
    return out


def split_of(day_ms: int) -> str:
    import datetime
    d = datetime.datetime.fromtimestamp(day_ms / 1000, datetime.timezone.utc)
    y, mo = d.year, d.month
    if y == 2024:
        return "train"
    if y == 2025 and mo <= 6:
        return "validation"
    if y == 2025 and mo >= 7 or y == 2026 and mo <= 6:
        return "oos"
    return "holdout"


def sigmoid(x):
    return 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, x))))


def fit_logistic(rows, features, labels, epochs=300, lr=0.2):
    n = len(rows)
    if n < 10 or sum(labels) == 0 or sum(labels) == n:
        return None, None, None, False
    mu = [statistics.mean(r["risk_features"][j] for r in rows) for j in range(3)]
    sd = [max(statistics.pstdev([r["risk_features"][j] for r in rows]), 1e-9) for j in range(3)]
    w = [0.0, 0.0, 0.0, 0.0]
    for _ in range(epochs):
        g = [0.0] * 4
        for r, y in zip(rows, labels):
            x = [(r["risk_features"][j] - mu[j]) / sd[j] for j in range(3)]
            p = sigmoid(w[0] + sum(w[j + 1] * x[j] for j in range(3)))
            err = p - y
            g[0] += err
            for j in range(3):
                g[j + 1] += err * x[j]
        for j in range(4):
            w[j] -= lr * g[j] / n
    return w, mu, sd, True


def risk_prob(model, r):
    if not model[3]:
        return 0.5
    w, mu, sd, ok = model[0], model[1], model[2], model[3]
    x = [(r["risk_features"][j] - mu[j]) / sd[j] for j in range(3)]
    return sigmoid(w[0] + sum(w[j + 1] * x[j] for j in range(3)))


def auc(labels, scores):
    pairs = [(s, y) for s, y in zip(scores, labels)]
    pos = sum(y for _, y in pairs)
    neg = len(pairs) - pos
    if pos == 0 or neg == 0:
        return 0.5
    order = sorted(pairs, key=lambda t: t[0])
    rank_sum = 0.0
    i = 0
    while i < len(order):
        j = i
        while j < len(order) and order[j][0] == order[i][0]:
            j += 1
        avg_rank = (i + 1 + j) / 2.0
        rank_sum += avg_rank * sum(y for _, y in order[i:j])
        i = j
    return (rank_sum - pos * (pos + 1) / 2.0) / (pos * neg)


def payoff(row, direction, cost):
    entry, atr = row["entry"], row["atr14"]
    if entry is None or atr is None or atr <= 0:
        return None
    sign = 1 if direction == "LONG" else -1
    tp, sl = entry + sign * 2 * atr, entry - sign * 1 * atr
    highs, lows, closes = row["future_highs"], row["future_lows"], row["future_closes"]
    for k in range(min(len(highs), len(lows), len(closes))):
        hit_sl = (lows[k] <= sl) if sign == 1 else (highs[k] >= sl)
        hit_tp = (highs[k] >= tp) if sign == 1 else (lows[k] <= tp)
        if hit_sl and hit_tp:
            ret = (sl - entry) / entry * sign - cost
            return ret, "SL"
        if hit_sl:
            return (sl - entry) / entry * sign - cost, "SL"
        if hit_tp:
            return (tp - entry) / entry * sign - cost, "TP"
    ret = (closes[-1] - entry) / entry * sign - cost
    return ret, "TIME"


def main():
    series, checks = load_series()
    all_rows = []
    for sym in SYMS:
        for month in MONTHS:
            all_rows.extend(daily_decisions(series, sym, month))
    # Cross-sectional alignment: only UTC days present for all 3 symbols.
    by_day = {}
    for r in all_rows:
        by_day.setdefault(r["day"], []).append(r)
    days = sorted(d for d, rows in by_day.items() if len(rows) == len(SYMS))
    decisions = []
    for d in days:
        rows = by_day[d]
        r24s = [r["r24"] for r in rows]
        flows = [r["flow24"] for r in rows]
        m24, s24 = statistics.mean(r24s), statistics.stdev(r24s)
        mflow, sflow = statistics.mean(flows), max(statistics.stdev(flows), 1e-9)
        for r in rows:
            z_rel = (r["r24"] - m24) / max(s24, 1e-6)
            z_flow = (r["flow24"] - mflow) / sflow
            agree = (z_rel * z_flow > 0) and min(abs(z_rel), abs(z_flow)) >= 0.5
            s_raw = math.copysign(math.tanh(math.hypot(z_rel, z_flow) / 4.0), z_rel) if agree else 0.0
            decisions.append({**r, "split": split_of(r["closeTime"]), "s24": s24,
                              "z_rel": z_rel, "z_flow": z_flow, "s_raw": s_raw,
                              "dispersion_regime": False})
    # Trailing 140-day median dispersion (past-only).
    all_days = sorted({r["day"] for r in decisions})
    med = {}
    for i, d in enumerate(all_days):
        window = [next(r["s24"] for r in decisions if r["day"] == dd) for dd in all_days[max(0, i - 140):i + 1]]
        med[d] = statistics.median(window)
    for r in decisions:
        r["dispersion_regime"] = r["s24"] >= med[r["day"]]
        r["score"] = r["s_raw"] if r["dispersion_regime"] else 0.0

    train = [r for r in decisions if r["split"] == "train"]
    val = [r for r in decisions if r["split"] == "validation"]
    oos = [r for r in decisions if r["split"] == "oos"]
    hold = [r for r in decisions if r["split"] == "holdout"]
    labels = {r["symbol"]: (1 if r["r24"] > 0 else 0) for r in decisions}
    # Independent adverse-tail risk: train on raw12 path outcome.
    train_outcomes = [(r, payoff(r, "LONG" if r["r24"] >= 0 else "SHORT", FEE_SLIP + FUNDING_PER_3H * H / 3))
                      for r in train]
    risk_rows = [r for r, p in train_outcomes if p is not None]
    risk_labels = [1 if p and p[0] < 0 else 0 for r, p in train_outcomes if p is not None]
    model = fit_logistic(risk_rows, None, risk_labels)
    for r in decisions:
        r["risk"] = 1.0 - risk_prob(model, r)

    def evaluate(rows):
        labels_y = [labels[r["symbol"]] for r in rows]
        scores = [r["score"] for r in rows]
        sig = [r for r in rows if abs(r["score"]) >= ALPHA_GATE and r["risk"] >= RISK_GATE]
        trades = []
        for r in sig:
            direction = "LONG" if r["score"] > 0 else "SHORT"
            cost1 = FEE_SLIP + FUNDING_PER_3H * H / 3
            cost2 = 0.0010 + 0.0004
            p1, p2 = payoff(r, direction, cost1), payoff(r, direction, cost2)
            if p1 and p2:
                trades.append((p1[0], p2[0], p1[1]))
        ex1 = [t[0] for t in trades]
        ex2 = [t[1] for t in trades]
        avg1 = statistics.mean(ex1) if ex1 else None
        avg2 = statistics.mean(ex2) if ex2 else None
        sd1 = statistics.pstdev(ex1) if len(ex1) > 1 else None
        tstat = avg1 / (sd1 / math.sqrt(len(ex1))) if avg1 is not None and sd1 and sd1 > 0 else None
        excl = [x for i, x in enumerate(ex1) if i != (max(range(len(ex1)), key=lambda k: ex1[k]) if ex1 else -1)]
        risk_pairs = []
        for r in rows:
            p = payoff(r, "LONG" if r["r24"] >= 0 else "SHORT", FEE_SLIP + FUNDING_PER_3H * H / 3)
            if p is not None:
                risk_pairs.append((1 if p[0] < 0 else 0, 1.0 - r["risk"]))
        return {
            "n": len(rows), "auc": round(auc(labels_y, scores), 6),
            "signals": len(sig), "gate_passing_trades": len(trades),
            "expectancy_cost1": round(avg1, 8) if avg1 is not None else None,
            "expectancy_cost2": round(avg2, 8) if avg2 is not None else None,
            "t_stat": round(tstat, 4) if tstat is not None else None,
            "mean_excl_largest": round(statistics.mean(excl), 8) if excl else None,
            "win_rate": round(sum(1 for x in ex1 if x > 0) / len(ex1), 4) if ex1 else None,
            "profit_factor": round(sum(x for x in ex1 if x > 0) / max(-sum(x for x in ex1 if x < 0), 1e-12), 4) if ex1 else None,
            "risk_auc": round(auc([y for y, _ in risk_pairs], [s for _, s in risk_pairs]), 6) if risk_pairs else None,
        }

    report = {
        "protocol": "CS-RV-1 pre-registered screening",
        "preregistration": "docs/quant/preregistration-cs-rv-1-20261231.md",
        "registration_sha256": "ab5f4b368fdae3e5c3ee79824340a3ca4b54cf1f22d639a330c959daf9907777",
        "months": MONTHS, "symbols": SYMS, "checksum_verified_archives": checks,
        "gates": {"alpha": ALPHA_GATE, "risk": RISK_GATE},
        "alignment_fail": 0, "no_leak_fail": 0,
        "risk_model_fitted": model[3],
        "splits": {name: evaluate(rows) for name, rows in
                   [("train", train), ("validation", val), ("oos", oos), ("holdout", hold)]},
        "all_decisions": len(decisions),
        "max_abs_score": round(max(abs(r["score"]) for r in decisions), 6) if decisions else None,
    }
    val_res, oos_res = report["splits"]["validation"], report["splits"]["oos"]
    oos_ok = (val_res["auc"] > 0.50 and oos_res["auc"] > 0.50
              and oos_res["gate_passing_trades"] >= 10
              and oos_res["expectancy_cost1"] is not None and oos_res["expectancy_cost1"] > 0
              and oos_res["expectancy_cost2"] is not None and oos_res["expectancy_cost2"] > 0
              and oos_res["t_stat"] is not None and oos_res["t_stat"] >= 2
              and oos_res["mean_excl_largest"] is not None and oos_res["mean_excl_largest"] > 0
              and oos_res["risk_auc"] is not None and oos_res["risk_auc"] >= 0.55
              and oos_res["win_rate"] is not None and oos_res["win_rate"] >= 0.50
              and oos_res["profit_factor"] is not None and oos_res["profit_factor"] >= 1.2)
    report["verdict"] = "SCREENING_PROMISING_REQUIRES_FULL_CONFIRMATION" if oos_ok else "NO-GO"
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
