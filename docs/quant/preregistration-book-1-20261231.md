# Pre-registration — BOOK-1: Real Order-Book Imbalance Confirmation (31 December 2026)

**Status: PRE-REGISTERED BEFORE ANY NEW DATA FETCH OR TEST EXECUTION.** Offline isolated research only, Rp0. Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, active strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged. No Hostless deploy, migration, order, testnet order or withdrawal. Divisi 04 lead; Divisi 05 independent QA required (self-review excluded). **No promotion without explicit BOS approval.**

## Tahap 1 — Evidence basis & BOS authorization
- BOS approved continuing strategy redesign with pre-registration on unchanged 0.65/0.60 gates (31 Dec 2026).
- `docs/quant/quant-new-alpha-report-20261225.md` §S3 found the strongest descriptive feature across all prior tracks: `s3_book_imb` standalone **AUC 0.63156** on 105 official `bookDepth` days, independent real-book risk `r_book_imb_abs` **AUC 0.609329**, and **1 gate-passing trade (+0.00136491)** — but this was explicitly *descriptive + bounded risk only*, **never** a frozen pre-registered candidate with point-in-time entry, ATR14 path payoff, full costs and single OOS evaluation.
- Baseline: 9 free-public-data tracks + RCC-1 + CS-RV-1 all NO-GO; 0 real `ACCEPTED` production decisions, 0 real paper fills.

## Tahap 2 — Hypothesis (distinct from all prior tracks)
No prior track confirmed real limit-order-book queue imbalance as a **gate-passing directional signal** under frozen OOS and path-aware costs; S3 was only a descriptive AUC on 105 days and DPFA-1 used funding/OI/toptrader features, not book-depth notional imbalance as alpha.

**Hypothesis (BOOK-1):** canonical `book_imb = (bid5 − ask5)/(bid5 + ask5)` from official `data.binance.vision` USD-M `daily/bookDepth` (±5% notional), trained as a single-feature directional logistic on 2024 only and mapped to the production [-1,1] scale, can exceed the **unchanged 0,65 gate** with positive net expectancy in untouched 2025 H2–2026 H1 OOS after fees, slippage and funding, while an independent real-book + volatility adverse-tail risk filter clears the **unchanged 0,60 gate**.

## Tahap 3 — Fixed formulas, parameters, dataset, splits, costs, metrics
**Data (free, official `data.binance.vision`, `.CHECKSUM` verified):** `daily/bookDepth/{SYMBOL}/{SYMBOL}-bookDepth-YYYY-MM-15.zip` (stratified 15th of each month, 2024-01..2026-11, 105 dates × BTCUSDT/ETHUSDT/SOLUSDT), plus `monthly/klines/{SYMBOL}/1h/*.zip` for entry/open, ATR14 and path payoff. Survivorship disclosed (3 liquid symbols).

**Canonical S3 book features (reused verbatim from `scripts/quant-newalpha-worker.mjs`, no new formula):**
`book_imb = (bid5 − ask5)/(bid5 + ask5)`, `book_near = (bid1 − ask1)/(bid1 + ask1)`, `book_total_notional = bid5 + ask5`, where `bidP/askP` are `notional` at percentage `-P` / `+P` at the latest closed bookDepth timestamp of the day (`< now`); `r_book_imb_abs = |book_imb|`.

**Decision i:** latest closed bookDepth snapshot of UTC day (15th), entry `open` of first closed H1 bar after snapshot timestamp, primary horizon H12 (`close(i+12)`), robustness H6/H24, `ATR14` from trailing 14 closed H1 bars; TP=entry+d·2·ATR14, SL=entry−d·1·ATR14, pessimistic SL-first if both touched in one bar, else close(i+12). `alignment_fail` and `no_leak_fail` must be 0.

**Alpha (single feature, train-only fit):** logistic `P_up = sigmoid(b0 + b1·book_imb)` fitted on train `target_up = (close(i+12) > open(i+1))`; `S_raw = tanh(logit(P_up)/4)` ∈ [-1,1]; gate `|S_raw| ≥ 0.65` unchanged. No other alpha feature, no tuning.

**Independent adverse-tail risk:** train-fitted logistic on `raw12 < 0` using only `r_book_imb_abs`, `log(book_total_notional)` and `vol140` (140 past-only H1 log-return std annualized); `risk = 1 − P(adverse)` ∈ [0,1]; gate ≥0.60 unchanged; no signed alpha feature reused.

**Splits:** train 2024 · validation 2025 H1 · **OOS 2025 H2–2026 H1 (untouched until freeze)** · holdout 2026 H2. Freeze train+validation before single OOS evaluation; no variant selection or OOS reselection.

**Costs:** pre-registered fee+slippage 0,0006 round-trip + funding 0,0001/3×H; report paper parity 0,0010 + 0,0004. Metrics: AUC, directional/balanced accuracy, gate-passing signals, net expectancy, t-stat, path win rate, profit factor, max drawdown, outlier-excluded mean, per-symbol/horizon.

**Success criteria (unchanged):** **ALPHA_DISCOVERED** only if validation AUC & balanced accuracy > baseline AND OOS ≥10 gate signals with positive expectancy at both cost levels, t-stat ≥2, positive mean excluding largest single trade, risk OOS AUC ≥0.55, path win rate ≥50%, PF ≥1.2. Otherwise **NO-GO** (or **EXPERIMENT_INCONCLUSIVE** for 1–9 positive OOS signals without significance). Absence of any criterion → NO-GO; no threshold change.

**Persistence & abort:** evidence `docs/quant/quant-book-1-evidence-20261231.json`; no production DB mutation in this session; later idempotent Supabase persistence requires separate approval. Abort on checksum/leakage/OOS-peeking/control change or any order path.

**Registration hash (SHA256 of this file before this line):** `54f38da5c0cc5118d37e860cdde7fbd75ae136d8d3e9498bb2f87469909c8d0d`
