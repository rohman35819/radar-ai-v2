# BOOK-1 — Real Order-Book Imbalance Confirmation: NO-GO (31 December 2026)

> Pre-registered before execution: `docs/quant/preregistration-book-1-20261231.md`
> (registration SHA256 `54f38da5c0cc5118d37e860cdde7fbd75ae136d8d3e9498bb2f87469909c8d0d`).
> Evidence: `docs/quant/quant-book-1-evidence-20261231.json`; script `scripts/quant-book-1-confirm.py`.
> Offline isolated research, Rp0. No production DB mutation, deploy, migration,
> order, testnet order, withdrawal, threshold/strategy/control/RLS/permission change.

## 1. Hypothesis & distinctness

S3 in `docs/quant/quant-new-alpha-report-20261225.md` reported the strongest
descriptive feature so far (`s3_book_imb` AUC 0.63156 on 105 official
`bookDepth` days, `r_book_imb_abs` risk AUC 0.609329, 1 trade +0.00136491), but
it was **descriptive only** — never a frozen pre-registered candidate with
point-in-time H1 entry, ATR14 TP2/SL1 path payoff, full costs and untouched OOS.
BOOK-1 confirmed that exact canonical feature (`book_imb = (bid5−ask5)/(bid5+ask5)`)
as a single-feature alpha with unchanged gates 0.65/0.60 and an independent
real-book + volatility adverse-tail risk model.

## 2. Data & execution

- 105 official `daily/bookDepth` snapshots (15th of each month, 2024-01..2026-11,
  3 liquid symbols) + 105 official monthly 1h kline archives; **210/210
  `.CHECKSUM` verified**; 105 aligned point-in-time decisions
  (train 36 / validation 18 / OOS 36 / holdout 15), `alignment_fail=0`,
  `no_leak_fail=0`, `missing_book=0`, `missing_kline=0`.
- Train-only logistic fit on `book_imb` mapped through `tanh(logit/4)` to [-1,1];
  independent train-only adverse-tail risk on `r_book_imb_abs`,
  `log(book_total_notional)`, `vol140`; costs fee+slippage 0,0006 + funding
  0,0001/3×H (paper parity 0,0010 + 0,0004).

## 3. Results

| Split | n | Direction AUC | Risk AUC | Gate signals | Trades | Expectancy (cost1) |
|---|---:|---:|---:|---:|---:|---:|
| train | 36 | 0.730650 | 0.487500 | 2 | 2 | +0.00141139 (t=0.1765, mean excl. largest −0.00989952) |
| validation | 18 | 0.530864 | 0.469136 | 0 | 0 | undefined |
| OOS | 36 | **0.469091** | **0.241071** | 1 | 1 | **−0.00928962** (−0.00968962 at paper parity, PF 0.0, win rate 0) |
| holdout | 15 | 0.900000 | 0.446429 | 0 | 0 | undefined (small n, no gate signal) |

`max |S_raw| = 0.985436` shows the gate is reachable, but the single-feature
book imbalance has **no stable out-of-sample directional edge**: train AUC 0.7307
collapses to validation 0.5309 and OOS 0.4691; the single OOS gate signal loses
with negative expectancy, and independent risk OOS AUC 0.2411 fails ≥0.55.
Holdout AUC 0.90 on n=15 produced 0 gate signals and is not evidence of edge.

## 4. Decision

**NO-GO** under the unchanged pre-registered success criteria: validation AUC
does not exceed baseline convincingly, OOS AUC < 0.50, <10 OOS gate signals,
negative expectancy at both cost levels, t-stat undefined, risk OOS AUC < 0.55.
No parameter tuning, no OOS reselection, no threshold reduction. The descriptive
S3 AUC 0.63156 did not survive point-in-time OOS with path-aware costs.

## 5. Safety & next

Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, Kill Switch,
Autonomy Stage, RLS/permissions, `paper_trade=false`, `execute_trade=false`,
`withdraw=false` unchanged; 0 real `ACCEPTED` signals, 0 real paper plans/fills.
Paper Trading remains **BLOCKED**. Next requires a genuinely different
pre-registered mechanism or maintaining fail-closed proposal-only.
