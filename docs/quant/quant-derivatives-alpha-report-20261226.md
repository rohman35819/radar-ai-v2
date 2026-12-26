# Derivatives Positioning & Funding Alpha (DPFA-1) — 26 December 2026

**Classification: NO-GO** (offline research only, Rp0). **NOT PRODUCTION ELIGIBLE. Paper Trading remains BLOCKED.** Pre-registration `aa5697ae96db7b9271b112d1ba12184856b36f55` committed before any data acquisition. Gate 0,65/0,60, strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged; no Hostless deploy, migration, live/Testnet order, withdrawal or private-account access.

## 1. Source tested & why it is genuinely new
Official free Binance USD-M archive `data.binance.vision` (public S3 listing `s3-ap-northeast-1.amazonaws.com/data.binance.vision`), **never previously accessed by this project**:
- `monthly/fundingRate/` — 8h realized funding rate (`calc_time, funding_interval_hours, last_funding_rate`), 105 monthly files.
- `daily/metrics/` — 5-minute derivatives positioning: `sum_open_interest`, `sum_open_interest_value`, `count_toptrader_long_short_ratio`, `sum_toptrader_long_short_ratio`, `count_long_short_ratio`, `sum_taker_long_short_vol_ratio`, 3,195 daily files.
- `monthly/premiumIndexKlines/1h/` — premium-index (mark−index) history, 105 monthly files.
- `daily/bookDepth/` — 105 stratified real-depth days (liquidity audit).
All 3,510 fetched archives matched vendor-published `.CHECKSUM` (0 mismatches). Coverage BTC/ETH/SOL 2024-01..2026-11. Previously these sources were labelled `NOT_AVAILABLE_HISTORICAL` because only `/futures/data` REST endpoints and the Hostless proxy allowlist were checked; the official archive provides full history at Rp0.

## 2. Information novelty vs old features
- Prior 58 alpha-eligible formulas use **only** futures `candles_ohlcv` (35) and `peer_candles` (1); prior #500 tested spot–perp basis, spot taker-flow/aggTrades and 105 book snapshots — none contain funding carry, OI dynamics or top-trader/account positioning.
- Max |ρ| with baseline `alpha0` across new features: ≤0.5695 (`oi_value_chg_z`), `funding_z` −0.0178, `acct_ls_z` −0.4992, `smart_retail_div_z` +0.4528. Information is statistically distinct, but distinct ≠ predictive.
- Five registry formulas (`funding_rate_raw_signal`, `funding_rate_zscore_signal`, `open_interest_delta_signal`, `oi_volume_ratio_signal`, `long_short_account_ratio_signal`) were evaluated for the **first time with real historical `derivatives` input** (~99.7–100% coverage), plus external benchmark/peer (PR #416 fix) instead of self-benchmark/self-peer.

## 3. Experiment & metrics (H12 primary, unchanged gates)
3,075 daily decisions, 105 atomic checkpoints, `alignment_ok=3075`, `alignment_fail=0`, `no_leak_ok=3075`, `no_leak_fail=0`, `deriv_future_fail=0`, real-book `time_guard_violations=0`, 0 future bars. Split train 2024 (1,047) / validation 2025 H1 (525) / **OOS 2025 H2–2026 H1 (1,059, single pass after freeze)** / holdout 2026 H2 (444). Freeze `frozen_selection.frozen_at` precedes evidence `generated_at`; no OOS-based selection.

| Model / split | Validation AUC | OOS AUC | OOS balanced | OOS gate signals | OOS expectancy |
|---|---|---|---|---|---|
| Baseline `A0` (58 formulas) | 0.470501 | 0.506678 | 0.5013 | 0 | undefined |
| Calibrated `alpha0_only` | 0.529499 | — | — | 0 | undefined |
| `B0 + D1` (funding) | 0.532463 | — | — | 0 | undefined |
| `B0 + D2` (positioning) | 0.518876 | — | — | 0 | undefined |
| `B0 + D3` (premium) | 0.531519 | — | — | 0 | undefined |
| **Frozen full** (`alpha0`, `funding_z`, `smart_retail_div_z`, `acct_ls_z`) | **0.529702** | **0.483921** | **0.4952** | **0** | **undefined** |

- Validation balanced accuracy 0.5066 vs baseline 0.4667, but calibrated `alpha0_only` contributed 0.5295 of the 0.5297 AUC — **new derivatives features added +0.0002 AUC on validation**.
- Drop-one validation ablation: removing `funding_z` **+0.030487**, `smart_retail_div_z` **+0.030138**, `acct_ls_z` **+0.028438** — all three features *hurt* the combined model; selected VIF up to 7.175.
- Stability: `funding_z` AUC 0.4723/0.4778/0.5378/0.5430 (sign flips across folds); `smart_retail_div_z` <0.5 in all four folds; only `acct_ls_z` >0.52 across all folds (0.5249/0.5280/0.5189/0.5285), still no gate-level signal.
- Declared 5 registry formulas (train-only orientation, OOS AUC): `long_short_account_ratio_signal` 0.516789 (holdout 0.537233), `open_interest_delta_signal` 0.472549, `oi_volume_ratio_signal` 0.468612, `funding_rate_zscore_signal` 0.458687, `funding_rate_raw_signal` 0.450945 — none predictive enough.
- Independent adverse-tail risk (`1 − P(raw12<0 | r_vol,r_dd,r_volshock)`, train-only, no alpha features): OOS AUC **0.482021** (<0.5); production `riskFilterStrength` reference also fails ≥0.60 for almost all rows.
- Horizon robustness (OOS): H6 AUC 0.550030 (baseline 0.442394), H12 0.483921 (baseline 0.506678), H24 0.482587 (baseline 0.505848); **0 gate signals at H6/H12/H24**, all regimes (low/mid/high vol) and all symbols.

## 4. Historical & OOS evidence, costs, liquidity
- Freeze file `docs/quant/quant-derivatives-alpha-frozen-20261226.json`; full evidence `docs/quant/quant-derivatives-alpha-evidence-20261226.json`; worker/analysis `scripts/quant-derivatives-{fetch,worker,analyze,sql}.mjs`.
- Costs: pre-registered fee+slippage 0.0006 round-trip + funding 0.0001/3×H, plus production paper parity 0.0010 + 0.0004; **0 trades executed → 0 realized fees/slippage/funding**. Modeled costs are deducted in every net calculation.
- Liquidity: official daily `bookDepth` (105 days) median ±1% notional **$123,396,114**, median ±5% **$453,290,113**, 100% ≥ $250k; historical top-of-book spread is **NOT_AVAILABLE_HISTORICALLY** (monthly `bookTicker` archive is 6.95 GB/month, infeasible at Rp0), so production `maxSpreadBps=10` could not be evaluated historically. Real spread gate remains a forward-only check.
- Survivorship: BTC/ETH/SOL survivors only; delisted-aware cohort not covered. Cold-start caveat: engine Z-score history resets per monthly checkpoint, making the first decision of each month `alpha0=0` (105/3,075 = 3.4%), equally affecting baseline and candidates.

## 5. Decision, remaining obstacles & next task
**NO-GO** (6 robustness vetoes: `oos_gate_signals_below_10`, `oos_t_stat_below_2`, `positive_expectancy_depends_on_single_outlier`, `paper_parity_cost_expectancy_nonpositive`, `independent_risk_oos_auc_below_0.55`, `majority_of_features_harm_validation_auc`). **NOT PRODUCTION ELIGIBLE** — requires independent Divisi 04/05 PASS, production forward confirmation and explicit BOS approval. Paper Trading remains **BLOCKED** until genuine `SIGNAL_READY`/`ACCEPTED` and production virtual-position E2E exist.

**Compute & cost:** ~3,522 free official archive requests (~800 MB cache under `~/.quant-cache/audit/derivatives`), ~10 min fetch (16 workers) + ~5 min feature worker (3 workers), Rp0, 0 paid services.
**Remaining obstacles:** no validated alpha edge at unchanged 0.65/0.60 across 8 prior research tracks; survivorship universe; historical spread unavailable; independent risk filter near chance; production forward real-book/spread confirmation still impossible without a genuine signal.
**NEXT TASK:** BOS decision between (a) authorizing an explicit, strictly pre-registered production-strategy/threshold redesign track (not performed here), or (b) keeping fail-closed proposal-only status and closing the alpha-search branch as exhausted on free public data. No production change proposed.

## 6. File list & provenance
Added: `preregistration-derivatives-alpha-20261226.md`, `scripts/quant-derivatives-{fetch,worker,analyze,sql}.mjs`, `.github/workflows/quant-derivatives-alpha-persist.yml`, `docs/quant/quant-derivatives-alpha-frozen-20261226.json`, `docs/quant/quant-derivatives-alpha-evidence-20261226.json`, `docs/quant/quant-derivatives-alpha-persist.sql`, this report.

## 7. Independent QA
_Pending separate Divisi 04 and Divisi 05 review sessions._
