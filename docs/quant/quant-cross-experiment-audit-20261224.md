# Cross-experiment Quant failure audit — 24 December 2026

Status: **BLOCKED**. Synthesis of four pre-registered / reproducible experiments — Calibration v2 (PR #483), H1+H4 (PR #487), H1b (PR #489), H2+H3 (PR #492) — plus the forward gate RCA (PR #485/#486). No threshold, production strategy, risk parameter, Kill Switch, Autonomy Stage, safety flag or worker mode changed. Rp0.

Evidence: `docs/quant/quant-cross-experiment-audit-evidence-20261224.json` (reproducible via `scripts/quant-cross-experiment-audit.mjs`).

## Executive result
Across **>10.000 point-in-time observations** spanning 2024–2026, multi-asset delisted cohorts, BTC/ETH/SOL multi-year, real proxy book, and 3 volatility regimes: **0 OOS signals, 1 train-only signal (net −0,00227711), 0 `ACCEPTED`, 0 production virtual positions**.

## 1. Is confidence calibrated / probabilistically meaningful? **NO**
- Calibration v2 (symbol-disjoint, 3.936 samples): train-fitted `sigmoid(a+b|score|)` had **slope −0,073212** on OOS (2.016 samples); Brier 0,230327 vs 0,25 baseline, ECE 0,0138, reliability single bucket predicted 0,3453 vs observed 0,3591. Higher |score| did **not** increase directional hit probability.
- PR #481 pre-registered calibration: slope **−0,035287**, Brier 0,246661, ECE 0,006 — same sign and same conclusion on a different cohort.
- Repeated negative slopes across independent symbol/time splits mean the composite is **not a probabilistic confidence estimate**; 0,65 has no calibrated hit-rate interpretation.

## 2. Do formulas punish / cancel each other? **YES — primary cause**
- Forward gate RCA (720 observations): **720/720 bars** contained both positive and negative directional formulas; 23.374 positive / 25.748 negative / 17.838 flat.
- H1b (3.600 observations): 67.788 positive / 70.956 negative / 196.056 flat; **2.370/3.600 bars (65,8%)** had opposing category signs simultaneously.
- H1+H4: OOS conflict 4.964 positive / 4.536 negative / 97.636 flat; H1 reweighting down-weighted `simulation_greeks_risk/SIGNAL` ×0,25 and raised category agreement 0→672/1152 (58,3%) but never crossed 0,65.
- Dominant contributors (`adx_dmi_risk_filter` ~+1,4 RISK_FILTER, `rolling_momentum` −1,126, `ppo_signal` −0,859) sit in opposing families and risk/microstructure formulas registered with `SIGNAL` role. This is **strategy design**, not a parsing bug.

## 3. Does aggregation compress confidence? **YES — quantitatively measured**
| Score distribution (abs) | n | mean | sd | p95 | max | z-score of 0,65 | ≥0,65 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Raw composite (H1b cohort) | 3600 | 0,0888 | 0,0660 | 0,2237 | 0,3296 | **8,50 σ** | 0 |
| Forward RCA composite | 720 | 0,1786 | 0,0979 | 0,3366 | 0,4050 | **4,81 σ** | 0 |
| H1b rolling-z normalized | 3600 | 0,2875 | 0,1183 | 0,4918 | 0,6522 | **3,07 σ** | 1 (train, losing) |
| Risk strength (RCA) | 720 | 0,5117 (mean) | 0,0297 | 0,5557 (p95) | 0,5705 | **2,97 σ for 0,60** | 0 |

Weighted consensus of opposing signs compresses the raw score to ~0,09 mean with sd 0,066: **0,65 is 8,5 standard deviations above the empirical mean**, never observed in 3.600 real bars. Even aggressive z-score normalization only reaches 0,6522 once in 3.600 bars, on a losing train trade. Risk aggregation is similarly compressed: 0,60 is ~3 σ above mean 0,5117 with sd 0,0297.

## 4. Historical vs real-book consistency
- Historical klines archive and live proxy klines are consistent in directional/risk conclusion (0 signals in both).
- Liquidity differs materially: H1+H4 real book (3.031 samples) passed spread ≤10 bps & depth ≥$250k only **228/3.031 (7,5%)**; H1b real liquidity selected **3/36 symbols** (BTC/ETH/SOL), 33 rejected; H2+H3 stratified `bookDepth` audit (105 dates) agreed directionally with the point-in-time liquidity proxy **77,14%**.
- H1b `bookTicker` archive covers only 2024-02…04; historical bid/ask quote for other periods is unavailable and was explicitly proxied by candle range (upper bound), not fabricated. Conclusion: **directional failure is consistent; synthetic liquidity was over-optimistic, real book is stricter**.

## 5. Regime dependence: **all regimes fail**
H2+H3 (3.045 daily decisions 2024–2026): `mid_vol` 1.539, `high_vol` 1.129, `low_vol` 377 → **0 signals in every regime** and every arm (baseline/H2/H3/H2+H3). Calibration v2 OOS Mar/Jun/Sep/Des: 0 signals; H1+H4 all 4 windows: 0; H1b all 4 OOS windows: 0. This is **not a single-regime condition**.

## 6. Is gate 0,65 statistically realistic on OOS? **Not under the active formula**
0,65 sits 4,81–8,50 σ above OOS composite distributions and coincides with zero observations across >10.000 bars; 0,60 risk sits ~2,97 σ above risk mean with zero observations in the RCA sample. Under the unchanged formula, expected OOS signal frequency is effectively zero. Lowering thresholds or changing strategy is **forbidden without BOS approval**; the audit does not recommend doing so.

## 7. Separation of causes
- **Implementation:** no parsing, freshness, coverage, history-warmup, tick-size, spread-plan or worker defect found; checksums verified; all 4 experiments passed leakage controls. Hostless proxy depth=100 and full USDT-M symbol allowlist are deployed and verified. Not the blocker.
- **Strategy design (dominant):** opposing formula families cancel (65,8%–100% conflict), risk/microstructure formulas hold SIGNAL roles, weighted aggregation compresses composite and risk distributions to ~3–8 σ below gates, and confidence has negative calibration slope. This explains 100% of the observed failure.
- **Market conditions / liquidity (secondary):** real-book liquidity rejects ~92,5% of delisted observations, narrowing viable universe to BTC/ETH/SOL; however even on those three symbols across 3 years and all volatility regimes, 0 signals occurred — so market condition is not the sole cause.
- **Survivorship:** delisted-aware cohorts (104 FULL_12) and 418-symbol audit were used; the persistent zero on both survivors and delisted confirms the design diagnosis.

## Decision & next hypothesis (no promotion)
No candidate is viable; no strategy/threshold change is proposed. The only hypothesis supported by this audit is a **structural redesign of directional aggregation and risk scoring** (explicit role separation of risk/microstructure formulas from alpha, plus probabilistic calibration fitted before OOS) — which requires explicit BOS authorization before any experiment or production change. Until a genuine signal passes unchanged 0,65/0,60 and a production virtual-position E2E is proven, Paper Trading remains **BLOCKED**.
