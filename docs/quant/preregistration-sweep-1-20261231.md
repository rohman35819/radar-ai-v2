# Pre-registration — SWEEP-1: Failed-Breakout / Stop-Run Reversal (31 December 2026)

**Status: PRE-REGISTERED BEFORE ANY NEW DATA FETCH OR TEST EXECUTION.** Offline isolated research only, Rp0. Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, active strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged. No Hostless deploy, migration, order, testnet order or withdrawal. Divisi 04 lead; Divisi 05 independent QA required (self-review excluded). **No promotion without explicit BOS approval.**

## Tahap 1 — Evidence basis & BOS authorization
- BOS approved continuing strategy redesign with pre-registration on unchanged 0.65/0.60 gates (31 Dec 2026).
- 14 prior NO-GO tracks: 9 free-public alpha tracks, RCC-1 (slope/taker/basis conjunction), CS-RV-1 (cross-sectional relative value), BOOK-1 (static bookDepth imbalance), SQUEEZE-1 (compression → directional breakout). 0 real `ACCEPTED` production decisions, 0 real paper fills.

## Tahap 2 — Hypothesis (distinct from all prior tracks)
No prior track tested **failed-breakout / stop-run reversal** (liquidity sweep beyond prior 20-bar extreme followed by same-bar reclaim) as a directional candidate under frozen OOS, path-aware payoff and production gates. Unlike SQUEEZE-1 (compression → breakout *continuation*), SWEEP-1 predicts **reversal against the sweep**; unlike ICT heuristic confluence (FVG/OB/CHOCH), it uses only raw OHLC extremes/reclaim magnitudes.

**Hypothesis (SWEEP-1):** on the last closed H1 bar of a UTC day where price penetrates the prior 20-bar low (or high) and reclaims back inside that range while the 24h return is opposite to the reversal direction, a Fisher combination of 3 past-only ATR-normalized magnitudes (penetration depth, reclaim strength, reversal body) on the **continuous** production [-1,1] scale can exceed the unchanged 0,65 gate with positive net expectancy in untouched OOS after costs, while an independent volatility/drawdown adverse-tail risk model clears the unchanged 0,60 gate. No binary saturation of the gate.

## Tahap 3 — Fixed formulas, parameters, dataset, splits, costs, metrics
**Data (free, official `data.binance.vision`, `.CHECKSUM` verified):** USD-M monthly 1h klines 2024-01..2026-11 (105 files) for BTCUSDT/ETHUSDT/SOLUSDT. Survivorship disclosed.

**Decision i:** last closed H1 bar of UTC day (`closeTime<now`), entry `open(i+1)`, primary H12 (`close(i+12)`), robustness H6/H24, 140 past-only closed H1 warmup bars. `atr14_i` = mean true range of trailing 14 closed H1 bars.

**Event & channels (past-only):**
- `prior_low20 = min(low_{i-20..i-1})`, `prior_high20 = max(high_{i-20..i-1})`.
- Bearish sweep-reclaim → `d=+1` (LONG reversal) iff `low_i < prior_low20 AND close_i > prior_low20`; bullish sweep-reclaim → `d=-1` (SHORT reversal) iff `high_i > prior_high20 AND close_i < prior_high20`; else `d=0`.
- Three ATR14-normalized magnitudes (140-day past-only rolling z-scores):
  - `z_pen = z((d==+1 ? prior_low20 − low_i : high_i − prior_high20)/atr14_i)`
  - `z_reclaim = z((d==+1 ? close_i − prior_low20 : prior_high20 − close_i)/atr14_i)`
  - `z_body = z((d==+1 ? close_i − open_i : open_i − close_i)/atr14_i)`
- Context: `r24 = log(close_i / close_{i-24})` must oppose `d` (`d*r24 < 0`).
- Conjunction: `d != 0 AND d*r24 < 0 AND min(z_pen,z_reclaim,z_body) ≥ 0.5`; `p_j = max(erfc(|z_j|/√2), 1e−12)`; `F = −2Σ ln(p_j)`; `S_raw = d·tanh(√F/12)` else `0`. Gate `|S_raw| ≥ 0.65` unchanged.

**Independent adverse-tail risk:** train-fitted logistic on `raw12 < 0` using `r_vol140`, `r_dd140`, `r_volshock` (past-only, no alpha feature reused); `risk = 1 − P(adverse)` ∈ [0,1]; gate ≥0.60 unchanged.

**Payoff:** `TP = entry + d*2*atr14`, `SL = entry − d*1*atr14`; scan bars i+1..i+12, pessimistic SL-first if both touched in one bar, else `close(i+12)`.

**Splits:** train 2024 · validation 2025 H1 · **OOS 2025 H2–2026 H1 (untouched until freeze)** · holdout 2026 H2. Freeze train+validation before single OOS; no variant selection or OOS reselection.

**Costs:** fee+slippage 0,0006 round-trip + funding 0,0001/3×H; report paper parity 0,0010 + 0,0004. Metrics: AUC, directional/balanced accuracy, gate signals, net expectancy, t-stat, path win rate, profit factor, max drawdown, outlier-excluded mean, per-symbol/regime/horizon.

**Success criteria (unchanged):** **ALPHA_DISCOVERED** only if validation AUC & balanced accuracy > baseline AND OOS ≥10 gate signals with positive expectancy at both cost levels, t-stat ≥2, positive mean excluding largest single trade, risk OOS AUC ≥0.55, path win rate ≥50%, PF ≥1.2. Otherwise **NO-GO** (or **EXPERIMENT_INCONCLUSIVE** for 1–9 positive OOS signals without significance). Absence of any criterion → NO-GO; no threshold change.

**Persistence & abort:** evidence `docs/quant/quant-sweep-1-evidence-20261231.json`; no production DB mutation in this session; later idempotent Supabase persistence requires separate approval. Abort on checksum/leakage/OOS-peeking/control change or any order path.

**Registration hash (SHA256 of this file before this line):** `b1f53eff06081e92075f230bb13caba31633bcb26dc6c01f9f7b89c683ea1e1c`
