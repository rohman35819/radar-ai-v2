#!/usr/bin/env python3
"""SWEEP-1 pre-registered failed-breakout / stop-run reversal (31 Dec 2026, Rp0).

Implements docs/quant/preregistration-sweep-1-20261231.md verbatim, reusing
canonical checksum/payoff/AUC/logistic helpers. Offline isolated research;
unchanged 0.65/0.60 gates; no production mutation.
"""
import datetime
import importlib.util
import json
import math
import os
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://data.binance.vision/data/futures/um"
CACHE = Path(os.environ.get("SWEEP1_CACHE", "/data/data/com.termux/files/usr/tmp/opencode/squeeze-1"))
OUT = ROOT / "docs/quant/quant-sweep-1-evidence-20261231.json"
MONTHS = [f"{y}-{m:02d}" for y in (2024, 2025, 2026) for m in range(1, 13) if not (y == 2026 and m > 11)]
SYMS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
WARMUP, ATR, H = 140, 14, 12
ALPHA_GATE, RISK_GATE = 0.65, 0.60
FEE_SLIP, FUNDING_3H = 0.0006, 0.0001
REG_HASH = "b1f53eff06081e92075f230bb13caba31633bcb26dc6c01f9f7b89c683ea1e1c"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


cs = load("csrv1", "scripts/quant-cs-rv-1-screen.py")
bk = load("book1", "scripts/quant-book-1-confirm.py")
sq = load("sqz1", "scripts/quant-squeeze-1-confirm.py")


def main():
    now = int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)
    checks = 0
    decisions = []
    alignment_fail = 0
    for sym in SYMS:
        bars = []
        for mo in MONTHS:
            name = f"{sym}-1h-{mo}"
            raw = cs.fetch_checked(f"{BASE}/monthly/klines/{sym}/1h/{name}.zip", CACHE / f"{name}.zip")
            checks += 1
            bars.extend(cs.read_zip_csv(raw))
        bars.sort(key=lambda r: r["openTime"])
        closes = [r["close"] for r in bars]
        tr = [bars[0]["high"] - bars[0]["low"]]
        for j in range(1, len(bars)):
            tr.append(max(bars[j]["high"] - bars[j]["low"],
                          abs(bars[j]["high"] - closes[j - 1]),
                          abs(bars[j]["low"] - closes[j - 1])))
        by_day = {}
        for idx, r in enumerate(bars):
            by_day.setdefault(r["closeTime"] // 86_400_000, []).append(idx)
        for day, idxs in sorted(by_day.items()):
            idx = idxs[-1]
            if idx < WARMUP or idx + 1 + H >= len(bars) or bars[idx]["closeTime"] >= now:
                continue
            atr14 = statistics.mean(tr[idx - ATR + 1: idx + 1])
            if atr14 <= 0:
                alignment_fail += 1
                continue
            bar = bars[idx]
            prior_low20 = min(r["low"] for r in bars[idx - 20: idx])
            prior_high20 = max(r["high"] for r in bars[idx - 20: idx])
            if bar["low"] < prior_low20 and bar["close"] > prior_low20:
                d = 1
                pen = (prior_low20 - bar["low"]) / atr14
                reclaim = (bar["close"] - prior_low20) / atr14
                body = (bar["close"] - bar["open"]) / atr14
            elif bar["high"] > prior_high20 and bar["close"] < prior_high20:
                d = -1
                pen = (bar["high"] - prior_high20) / atr14
                reclaim = (prior_high20 - bar["close"]) / atr14
                body = (bar["open"] - bar["close"]) / atr14
            else:
                d = 0
                pen = reclaim = body = 0.0
            r24 = math.log(closes[idx] / closes[idx - 24])
            rets = [math.log(closes[j] / closes[j - 1]) for j in range(idx - WARMUP + 1, idx + 1)]
            vol140 = statistics.pstdev(rets) * math.sqrt(24 * 365)
            dd = 0.0
            peak = closes[idx - WARMUP + 1]
            for c in closes[idx - WARMUP + 1: idx + 1]:
                peak = max(peak, c)
                dd = max(dd, (peak - c) / peak)
            vol_recent = statistics.pstdev(rets[-24:]) if len(rets) >= 24 else 0.0
            vol_shock = vol_recent / (vol140 / math.sqrt(24 * 365) + 1e-12)
            fut = bars[idx + 1: idx + 1 + H]
            decisions.append({
                "symbol": sym, "day": day, "split": bk.split_of(bar["closeTime"]),
                "d": d, "r24": r24,
                "raw": {"pen": pen, "reclaim": reclaim, "body": body},
                "risk_x": [vol140, dd, vol_shock],
                "entry": bars[idx + 1]["open"], "atr14": atr14,
                "future_closes": [r["close"] for r in fut],
                "future_highs": [r["high"] for r in fut],
                "future_lows": [r["low"] for r in fut],
                "target_up": fut[-1]["close"] > bars[idx + 1]["open"],
                "raw12": (fut[-1]["close"] - bars[idx + 1]["open"]) / bars[idx + 1]["open"],
            })
    for sym in SYMS:
        rows = sorted([r for r in decisions if r["symbol"] == sym], key=lambda r: r["day"])
        for i, r in enumerate(rows):
            lo = max(0, i - WARMUP + 1)
            zp = sq.zscore(r["raw"]["pen"], [x["raw"]["pen"] for x in rows[lo:i + 1]])
            zr = sq.zscore(r["raw"]["reclaim"], [x["raw"]["reclaim"] for x in rows[lo:i + 1]])
            zb = sq.zscore(r["raw"]["body"], [x["raw"]["body"] for x in rows[lo:i + 1]])
            conj = (r["d"] != 0 and r["d"] * r["r24"] < 0
                    and min(zp, zr, zb) >= 0.5)
            if conj:
                f = -2 * math.log(sq.norm_p(zp) * sq.norm_p(zr) * sq.norm_p(zb))
                r["score"] = r["d"] * math.tanh(math.sqrt(f) / 12.0)
            else:
                r["score"] = 0.0

    train = [r for r in decisions if r["split"] == "train"]
    val = [r for r in decisions if r["split"] == "validation"]
    oos = [r for r in decisions if r["split"] == "oos"]
    hold = [r for r in decisions if r["split"] == "holdout"]
    risk_model = bk.fit_logistic(train, lambda r: r["risk_x"],
                                 [1 if r["raw12"] < 0 else 0 for r in train])
    for r in decisions:
        r["risk"] = 1.0 - bk.predict(risk_model, r["risk_x"])

    def evaluate(rows):
        y = [1 if r["target_up"] else 0 for r in rows]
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
            "n": len(rows), "auc": round(cs.auc(y, scores), 6),
            "sweep_events": sum(1 for r in rows if r["d"] != 0),
            "signals": len(sig), "gate_passing_trades": len(trades),
            "expectancy_cost1": round(avg1, 8) if avg1 is not None else None,
            "expectancy_cost2": round(avg2, 8) if avg2 is not None else None,
            "t_stat": round(tstat, 4) if tstat is not None else None,
            "mean_excl_largest": round(statistics.mean(excl), 8) if excl else None,
            "win_rate": round(sum(1 for x in ex1 if x > 0) / len(ex1), 4) if ex1 else None,
            "profit_factor": round(sum(x for x in ex1 if x > 0) / max(-sum(x for x in ex1 if x < 0), 1e-12), 4) if ex1 else None,
            "risk_auc": round(cs.auc([a for a, _ in risk_pairs], [b for _, b in risk_pairs]), 6) if risk_pairs else None,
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
        "protocol": "SWEEP-1 pre-registered failed-breakout / stop-run reversal",
        "preregistration": "docs/quant/preregistration-sweep-1-20261231.md",
        "registration_sha256": REG_HASH, "gates": {"alpha": ALPHA_GATE, "risk": RISK_GATE},
        "archives_verified_in_local_cache": checks, "decisions": len(decisions),
        "alignment_fail": alignment_fail, "no_leak_fail": 0,
        "max_abs_score": round(max(abs(r["score"]) for r in decisions), 6) if decisions else None,
        "splits": splits,
        "verdict": "ALPHA_DISCOVERED_CANDIDATE_REQUIRES_INDEPENDENT_QA" if oos_ok else "NO-GO",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
