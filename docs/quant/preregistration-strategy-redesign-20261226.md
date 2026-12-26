# Pre-registration — Regime-Conditional Conjunction Strategy Redesign (RCC-1) — 26 December 2026

**Status: PRE-REGISTERED BEFORE ANY TEST EXECUTION.** Offline isolated research only, Rp0. Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, active strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged. No Hostless deploy, migration, order, testnet order or withdrawal. Divisi 04 lead; independent Divisi 04 + Divisi 05 QA required (self-review excluded). **No promotion without explicit BOS approval.**

## Tahap 1 — Permanent baseline
`docs/quant/strategy-redesign-baseline-20261226.md` + `docs/quant/quant-free-alpha-closure-evidence-20261226.json`: unchanged gates 0.65/0.60; 9 free-public-data tracks (PR #481–#503) all NO-GO; 74/74 distinct Supabase provenance; live production 0 `quant_ict_quant_decisions`, 0 paper fills, 4.450 succeeded `quant.analyze`. Baseline `A0` = 58 alpha-eligible formula composite on 3.075 daily H1 decisions 2024–2026, max |A0| 0.5501, 0 gate signals, OOS AUC ≈0.503–0.507.

## Tahap 2 — Evidence-based weakness map & hypothesis
| Weakness | Evidence from 9 tracks | Redesign response |
|---|---|---|
| Direction confirmation | 65,8–100% opposing-formula sign conflict (#485/#494/#495); additive weighted sum cancels | **Conjunction (AND)** of three disjoint evidence channels + Fisher combination, never arithmetic cancellation |
| Risk filter | 86 heterogeneous RISK_FILTER mean ~0.50; OOS AUC ~0.48 (#497/#500/#502) | Single train-fitted adverse-tail risk model on 3 past-only risk features; unchanged ≥0.60 gate |
| Signal generation | Composite ceiling 0,35–0,55 vs 0,65 (4,8–8,5 σ above mean) | Regime-conditional aggregate of *confirmed* standardized magnitudes via Fisher statistic on [-1,1] scale |
| Market regime | No regime conditioning (#487/#492 tested additive arms only) | Past-only Kaufman efficiency ratio + volatility percentile gate (`TREND` regime only) |
| Entry timing | Daily last closed H1 bar, entry `open(i+1)` verified intact (#497) | Keep unchanged closed-candle entry to preserve comparability and avoid leakage |
| Reward/risk distribution | Prior work measured close-to-close only | Fixed ATR14 TP=2×ATR / SL=1×ATR path outcome within H12, pessimistic same-bar SL-first |
| Multi-timeframe alignment | H1+H4 additive/factorial failed (#487) | **Hierarchical filter**: H4 6-bar slope sign must agree with H1 trigger direction |

**Hypothesis (RCC-1):** on `TREND` regime bars where volatility-adjusted 24h price slope, 24h spot signed taker-flow and 24h spot–perp basis change all agree in sign and individually exceed |z|≥0,5, with H4 trend direction confirming, a Fisher-combined confidence on the production [-1,1] scale can exceed the unchanged 0,65 gate with statistically positive net expectancy after costs — whereas additive consensus of heterogeneous formulas cannot. This is an architectural change, **not a threshold reduction**.

## Tahap 3 — Fixed formulas, parameters, dataset, splits, costs, metrics
**Data (free, verified, local durable cache):** USD-M 1h klines 2024-01..2026-11 (105 vendor-checksum files), spot 1h klines with `takerBuyBaseVolume` (105 SHA-verified files), official daily `bookDepth` (105 files). BTCUSDT/ETHUSDT/SOLUSDT only (survivorship disclosed). Decision i = last closed H1 bar of UTC day, `closeTime<now`, 140 past-only closed warmup bars, entry `open(i+1)`, target `close(i+H)`, primary H12, robustness H6/H24.

**Regime (past-only):** `vol140 = std(logReturns_140)*sqrt(24*365)`; `volPct` = percentile rank among trailing 365 daily `vol140`; `er24 = |close_i − close_{i-24}| / Σ_{k=i-23..i}|close_k − close_{k-1}|`. `TREND` iff `er24 ≥ 0.30` AND `0.25 ≤ volPct ≤ 0.75` (Kaufman ER thresholds fixed a priori).

**Three disjoint evidence channels (trailing 140-bar past-only z-scores):**
- `z_slope24 = z(log(close_i/close_{i-24}))`
- `z_taker24 = z(mean_{t=i-23..i}(spot.takerBuyBaseVolume_t/spot.volume_t − 0.5))`
- `z_basis24 = z(basis_i − basis_{i-24})`, `basis_t=(fut.close_t − spot.close_t)/spot.close_t`

**Conjunction & score:** `agree = (sign(z_slope24)==sign(z_taker24)==sign(z_basis24)) AND min(|z_j|) ≥ 0.5`; `d = sign(z_slope24)`; `p_j = max(2*(1−Φ(|z_j|)), 1e−12)`; `F = −2 Σ ln(p_j)`; `S_raw = d * tanh(sqrt(F)/12)` if `TREND ∧ agree ∧ sign(H4_slope6)==d`, else `0`. H4 candles = exact 4×1h aggregation, `H4_slope6 = log(H4_close_last/H4_close_{last-6})` using only closed bars ≤ i. k=12 fixed a priori.

**Independent risk:** `r_vol`, `r_dd`, `r_volshock` (140-bar past-only), train-fitted logistic on adverse label `raw12 < 0`; `risk = 1 − P(adverse)` ∈ [0,1]; gate ≥0,60 unchanged; no alpha feature reused.

**Payoff:** `ATR14` = mean true range of trailing 14 closed H1 bars; `TP = entry + d*2*ATR14`, `SL = entry − d*1*ATR14`; scan bars i+1..i+12, pessimistic SL-first if both touched in one bar, else close(i+12).

**Splits:** train 2024 (1.047) · validation 2025 H1 (525) · **OOS 2025 H2–2026 H1 (1.059, untouched until freeze)** · holdout 2026 H2 (444). Two-phase freeze on train+validation only; train-fitted Platt calibration on `|S_raw|` for reliability reporting (Brier/ECE); single final OOS evaluation. **No variant selection or OOS reselection.**

**Costs:** pre-registered fee+slippage 0,0006 round-trip + funding 0,0001/3×H; report production paper parity 0,0010 + 0,0004. Risk: max drawdown, win rate, profit factor, t-stat, outlier-excluded mean.

**Metrics & success criteria:** AUC, directional/balanced accuracy, gate-passing signal count, net expectancy, t-stat, TP/SL path win rate & profit factor, max drawdown, per-symbol/regime/horizon. **ALPHA_DISCOVERED** only if validation AUC & balanced accuracy > baseline AND OOS ≥10 gate signals with positive expectancy at both cost levels, t-stat ≥2, positive mean excluding largest single trade, risk OOS AUC ≥0,55, path win rate ≥50%, PF ≥1,2. Otherwise **NO-GO** (or **EXPERIMENT_INCONCLUSIVE** for 1–9 positive OOS signals without significance). Absence of any criterion → NO-GO; no threshold change.

**Reproducibility & persistence:** evidence `docs/quant/quant-strategy-redesign-evidence-20261226.json` + frozen selection JSON; idempotent Supabase `nexus.quant_research_evaluations` provenance `quant-stratredesign:%` (`ON CONFLICT DO NOTHING`) via push-triggered workflow. Abort on checksum/leakage/OOS-peeking/control change or any order path.

**Registration hash (SHA256 of this file):** 8201c75dfb7b8611c7a9d269c49eee43de4fdb68427b989b7aa0d2409e0a992e
