# Pre-registration — CS-RV-1: Cross-Sectional Relative Value Screening (31 December 2026)

**Status: PRE-REGISTERED BEFORE ANY NEW DATA FETCH OR TEST EXECUTION.** Offline isolated research only, Rp0. Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, active strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged. No Hostless deploy, migration, order, testnet order or withdrawal. Divisi 04 lead; Divisi 05 independent QA required (self-review excluded). **No promotion without explicit BOS approval.**

## Tahap 1 — Permanent baseline & BOS authorization
- BOS approved continuing the strategy redesign path with **pre-registration on the unchanged 0.65/0.60 gates** (31 Dec 2026).
- `docs/quant/strategy-redesign-baseline-20261226.md` + `docs/quant/quant-free-alpha-closure-and-automation-audit-20261226.md`: 9 free-public-data tracks + RCC-1 all NO-GO; 0 real `ACCEPTED` production decisions, 0 real paper fills; baseline A0 OOS AUC ≈0.503–0.507 on full 3-symbol 2024–2026 daily H1 decisions; conservative screening floor AUC 0.50.

## Tahap 2 — Evidence-based weakness map & novel hypothesis
All prior tracks were **absolute directional** per symbol (composite alpha vs ±0.65), where 65,8–100% opposing-formula sign conflict cancelled signal and raw |A| never reached 0.65. **No prior track tested cross-sectional relative value / rank rotation** across the three liquid symbols. Cross-sectional momentum and relative-value literature (Asness et al.) provides a genuinely different, testable mechanism that does not depend on absolute market direction.

**Hypothesis (CS-RV-1):** on daily last-closed H1 bars where cross-sectional 24h return dispersion is at/above its trailing 140-day median and a symbol's relative 24h return z-score agrees in sign with its relative 24h spot taker-flow z-score (both |z|≥0.5), a fixed conjunction score on the production [-1,1] scale can exceed the unchanged 0.65 gate with statistically positive net expectancy after costs, while an independent adverse-tail risk model clears the unchanged 0.60 gate.

This is a **new architectural family**, not a threshold reduction and not a repeat of Cal v2, H1/H4, H1b, H2/H3, structural ablations, horizon/label, S1–S4 new alpha, DPFA-1 or RCC-1.

## Tahap 3 — Fixed formulas, parameters, dataset, splits, costs, metrics

**Data (free, official `data.binance.vision`, checksum-verified):** USD-M monthly 1h klines (`futures/um/monthly/klines/{SYMBOL}/1h/*.zip`) and spot monthly 1h klines (`spot/monthly/klines/{SYMBOL}/1h/*.zip`, carrying `takerBuyBaseVolume`) for BTCUSDT/ETHUSDT/SOLUSDT. Survivorship disclosed (3 liquid symbols only, same as prior tracks).

**Decision i:** last closed H1 bar of UTC day (`closeTime<now`), entry `open(i+1)`, primary horizon H12 (`close(i+12)`), robustness H6/H24, 140 past-only closed H1 warmup bars. Duplicate/overlapping days deduplicated by `(symbol, day, openTime)`.

**Past-only features:**
- `r24_s = log(close_i^s / close_{i-24}^s)`; cross-sectional mean `m24` and sample stdev `σ24` over the 3 symbols on bar i.
- `z_rel_s = (r24_s - m24) / max(σ24, 1e-6)`.
- `flow24_s = mean_{t=i-23..i}(spot.takerBuyBaseVolume_t / spot.volume_t - 0.5)`; cross-sectional z `z_flow_s` over the 3 symbols.
- Dispersion regime: `σ24 >= median(σ24 of trailing 140 daily decisions)`.

**Conjunction & score (fixed a priori, k=4):**
`agree = sign(z_rel_s) == sign(z_flow_s) AND min(|z_rel_s|,|z_flow_s|) >= 0.5`;
`S_raw = sign(z_rel_s) * tanh(sqrt(z_rel_s^2 + z_flow_s^2)/4)` if `dispersion_regime AND agree`, else `0`.

**Independent adverse-tail risk:** train-fitted logistic on `raw12 < 0` using 3 past-only risk features per symbol (`vol140`, `max_drawdown_140`, `vol_shock_ratio`), none reused from alpha; `risk = 1 - P(adverse)` ∈ [0,1]; gate ≥0.60 unchanged.

**Payoff:** `ATR14` = mean true range of trailing 14 closed H1 bars; `TP = entry + d*2*ATR14`, `SL = entry - d*1*ATR14`; scan bars i+1..i+12, pessimistic SL-first when both touched in one bar, else `close(i+12)`.

**Splits:** train 2024 · validation 2025 H1 · **OOS 2025 H2–2026 H1 (untouched until freeze)** · holdout 2026 H2. Two-phase freeze on train+validation only; train-fitted Platt calibration on `|S_raw|` for Brier/ECE; single final OOS evaluation. **No variant selection or OOS reselection.**

**Screening phase (bounded Rp0):** fixed sampled months `2024-03, 2024-09, 2025-03, 2025-09, 2026-03, 2026-09` (6 months × 3 symbols × 2 markets = 36 zips + `.CHECKSUM`, all checksum-verified). If screening produces **0 gate signals on train+validation+OOS**, stop with **NO-GO** without full 105-month fetch. If ≥1 gate signal appears, run the already-defined 105-month confirmation using identical frozen formulas. Screening results are never used to tune parameters.

**Costs:** pre-registered fee+slippage 0,0006 round-trip + funding 0,0001/3×H; report production paper parity 0,0010 + 0,0004. Metrics: AUC, directional/balanced accuracy, gate-passing signals, net expectancy, t-stat, TP/SL path win rate, profit factor, max drawdown, outlier-excluded mean, Brier/ECE, per-symbol/regime/horizon.

**Success criteria (unchanged from RCC-1):** **ALPHA_DISCOVERED** only if validation AUC & balanced accuracy > baseline AND OOS ≥10 gate signals with positive expectancy at both cost levels, t-stat ≥2, positive mean excluding largest single trade, risk OOS AUC ≥0,55, path win rate ≥50%, PF ≥1,2. Otherwise **NO-GO** (or **EXPERIMENT_INCONCLUSIVE** for 1–9 positive OOS signals without significance). Absence of any criterion → NO-GO; no threshold change.

**Persistence & abort:** evidence `docs/quant/quant-cs-rv-1-evidence-20261231.json`; no production DB mutation in this session; if promising, later idempotent Supabase persistence requires separate approval. Abort on checksum/leakage/OOS-peeking/control change or any order path.

**Registration hash (SHA256 of this file before this line):** `ab5f4b368fdae3e5c3ee79824340a3ca4b54cf1f22d639a330c959daf9907777`
