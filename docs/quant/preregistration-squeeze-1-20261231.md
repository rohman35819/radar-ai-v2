# Pre-registration — SQUEEZE-1: Volatility-Compression Breakout (31 December 2026)

**Status: PRE-REGISTERED BEFORE ANY NEW DATA FETCH OR TEST EXECUTION.** Offline isolated research only, Rp0. Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, active strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged. No Hostless deploy, migration, order, testnet order or withdrawal. Divisi 04 lead; Divisi 05 independent QA required (self-review excluded). **No promotion without explicit BOS approval.**

## Tahap 1 — Evidence basis & BOS authorization
- BOS approved continuing strategy redesign with pre-registration on unchanged 0.65/0.60 gates (31 Dec 2026).
- 12 prior NO-GO tracks: 9 free-public alpha tracks + RCC-1 (slope/taker/basis Fisher with ER/volPct regime) + CS-RV-1 (cross-sectional relative value) + BOOK-1 (static bookDepth imbalance). 0 real `ACCEPTED` production decisions, 0 real paper fills.
- **Untested mechanism:** pure price-structure volatility compression followed by directional breakout (Donchian/ATR squeeze literature), with **no** volume taker-flow, futures–spot basis, funding/OI, order-book, cross-sectional rank or legacy 58-formula alpha registry.

## Tahap 2 — Hypothesis
**Hypothesis (SQUEEZE-1):** on daily last-closed H1 bars where (1) short-horizon ATR14 is compressed relative to trailing 140-bar ATR140, (2) the latest closed H1 directional move in ATR14 units is an expanding breakout, and (3) H4 6-bar closed slope confirms the same direction, a Fisher-combined **continuous** score on the production [-1,1] scale can exceed the unchanged 0,65 gate with statistically positive net expectancy in untouched OOS after fees/slippage/funding, while an independent past-only volatility/drawdown adverse-tail risk model clears the unchanged 0,60 gate.

This is an **event-structure** mechanism distinct from additive formula consensus, microstructure imbalance, derivatives positioning and cross-sectional rotation. The score stays continuous on the exact production scale; the 0,65 gate is **not** bypassed by binary saturation.

## Tahap 3 — Fixed formulas, parameters, dataset, splits, costs, metrics
**Data (free, official `data.binance.vision`, `.CHECKSUM` verified):** USD-M monthly 1h klines 2024-01..2026-11 (105 files) for BTCUSDT/ETHUSDT/SOLUSDT. Survivorship disclosed.

**Decision i:** last closed H1 bar of UTC day (`closeTime<now`), entry `open(i+1)`, primary horizon H12 (`close(i+12)`), robustness H6/H24, 140 past-only closed H1 warmup bars.

**Past-only channels (140-bar rolling z-scores):**
- `atr14_i = mean(TR of trailing 14 closed H1 bars)`, `atr140_i = mean(TR of trailing 140 closed H1 bars)`, `squeeze_i = atr14_i / atr140_i`; channel 1 `z_comp = z(-squeeze_i)` (compression → expansion potential).
- `break_i = (close_i − close_{i-1}) / max(atr14_i, 1e-9)`; channel 2 `z_break = z(break_i)` (directional ATR-unit expansion).
- H4 bars = exact 4×1h aggregation from closed bars ≤ i; `h4_slope6 = log(H4_close_last / H4_close_{last-6})`; channel 3 `z_h4 = z(h4_slope6)`.

**Conjunction & continuous score (fixed k=12, same scale as production):**
`d = sign(z_break)`; `conj = sign(z_comp)==sign(z_break)==sign(z_h4) AND min(|z_comp|,|z_break|,|z_h4|) ≥ 0.5`;
`p_j = max(2*(1−Φ(|z_j|)), 1e−12)`; `F = −2 Σ ln(p_j)`; `S_raw = d * tanh(sqrt(F)/12)` if `conj` else `0`. Gate `|S_raw| ≥ 0.65` unchanged.

**Independent adverse-tail risk:** train-fitted logistic on `raw12 < 0` using `r_vol140`, `r_dd140`, `r_volshock` (past-only, no alpha feature reused); `risk = 1 − P(adverse)` ∈ [0,1]; gate ≥0.60 unchanged.

**Payoff:** `TP = entry + d*2*atr14`, `SL = entry − d*1*atr14`; scan bars i+1..i+12, pessimistic SL-first if both touched in one bar, else `close(i+12)`.

**Splits:** train 2024 · validation 2025 H1 · **OOS 2025 H2–2026 H1 (untouched until freeze)** · holdout 2026 H2. Freeze train+validation before single OOS; no variant selection or OOS reselection.

**Costs:** fee+slippage 0,0006 round-trip + funding 0,0001/3×H; report paper parity 0,0010 + 0,0004. Metrics: AUC, directional/balanced accuracy, gate signals, net expectancy, t-stat, path win rate, profit factor, max drawdown, outlier-excluded mean, per-symbol/regime/horizon.

**Success criteria (unchanged):** **ALPHA_DISCOVERED** only if validation AUC & balanced accuracy > baseline AND OOS ≥10 gate signals with positive expectancy at both cost levels, t-stat ≥2, positive mean excluding largest single trade, risk OOS AUC ≥0.55, path win rate ≥50%, PF ≥1.2. Otherwise **NO-GO** (or **EXPERIMENT_INCONCLUSIVE** for 1–9 positive OOS signals without significance). Absence of any criterion → NO-GO; no threshold change.

**Persistence & abort:** evidence `docs/quant/quant-squeeze-1-evidence-20261231.json`; no production DB mutation in this session; later idempotent Supabase persistence requires separate approval. Abort on checksum/leakage/OOS-peeking/control change or any order path.

**Registration hash (SHA256 of this file before this line):** `2cad61d61f97d2332c74da780facb8b4bf1fe44e6dd2449691a5d8cf3f2ed107`
