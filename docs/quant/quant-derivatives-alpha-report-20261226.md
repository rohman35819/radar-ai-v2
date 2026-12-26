# Derivatives Positioning & Funding Alpha (DPFA-1) — 26 December 2026

**Classification: NO-GO** (offline research only, Rp0). **NOT PRODUCTION ELIGIBLE. Paper Trading remains BLOCKED.** Pre-registration `aa5697ae96db7b9271b112d1ba12184856b36f55` committed before any data acquisition. Gate 0,65/0,60, strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged; no Hostless deploy, migration, live/Testnet order, withdrawal or private-account access.

## 1. Source tested & why it is genuinely new
Official free Binance USD-M archive `data.binance.vision` (public S3 listing `s3-ap-northeast-1.amazonaws.com/data.binance.vision`), **never previously accessed by this project**:
- `monthly/fundingRate/` — 8h realized funding rate (`calc_time, funding_interval_hours, last_funding_rate`), 105 monthly files.
- `daily/metrics/` — 5-minute derivatives positioning: `sum_open_interest`, `sum_open_interest_value`, `count_toptrader_long_short_ratio`, `sum_toptrader_long_short_ratio`, `count_long_short_ratio`, `sum_taker_long_short_vol_ratio`, 3,195 daily files.
- `monthly/premiumIndexKlines/1h/` — premium-index (mark−index) history, 105 monthly files.
- `daily/bookDepth/` — 105 stratified real-depth days (liquidity audit).
All 3,510 completed archives matched vendor-published `.CHECKSUM` (0 mismatches); 12 monthly `bookTicker` header attempts failed bounded (64 MB) CSV extraction and were excluded (sizes 24–37 MB in 2024-04 up to 6.95 GB for BTCUSDT 2024-01; ~279 MB total cache). Coverage BTC/ETH/SOL 2024-01..2026-11. Previously these sources were labelled `NOT_AVAILABLE_HISTORICAL` because only `/futures/data` REST endpoints and the Hostless proxy allowlist were checked; the official archive provides full history at Rp0.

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

- Validation balanced accuracy 0.5066 vs baseline balanced 0.4660 (baseline raw accuracy 0.4667), but calibrated `alpha0_only` contributed 0.5295 of the 0.5297 AUC — **new derivatives features added +0.0002 AUC on validation**. `alpha0_only` is essentially the sign-inverted baseline `A0` (0.470501), so the apparent validation lift over raw B0 comes from direction inversion, not the new features. Train-fitted reliability calibration: OOS Brier 0.249783 / ECE 0.021987 vs 0.25 baseline (no calibration gain).
- Drop-one validation ablation: removing `funding_z` **+0.030487**, `smart_retail_div_z` **+0.030138**, `acct_ls_z` **+0.028438** — all three features *hurt* the combined model; selected VIF up to 7.175.
- Stability: `funding_z` AUC 0.4723/0.4778/0.5378/0.5430 (sign flips across folds); `smart_retail_div_z` <0.5 in all four folds; only `acct_ls_z` >0.518 across all folds (0.5249/0.5280/0.5189/0.5285), still no gate-level signal. `acct_ls_z` and `smart_retail_div_z` are co-selected with pairwise |ρ|=0.9277 (reported VIF is the pairwise proxy `1/(1−max|r|²)`, not multivariate VIF); null feature values in reference models are train-mean substituted (≤0.3% of frozen-model rows).
- Declared 5 registry formulas (train-only orientation, OOS AUC): `long_short_account_ratio_signal` 0.516789 (holdout 0.537233), `open_interest_delta_signal` 0.472549, `oi_volume_ratio_signal` 0.468612, `funding_rate_zscore_signal` 0.458687, `funding_rate_raw_signal` 0.450945 — none predictive enough.
- Independent adverse-tail risk (`1 − P(raw12<0 | r_vol,r_dd,r_volshock)`, train-only, no alpha features, [0,1] production scale): OOS adverse-label AUC **0.483302**, risk-strength-vs-directional AUC 0.482021 (algebraic complement of the adverse probability; both near chance), ≥0.60 pass rate 24.27% OOS (so the gate is now discriminative, not vacuous). Production `snap_risk` reference passes ≥0.60 on only 4.72% of OOS rows.
- Horizon robustness (OOS): H6 AUC 0.550030 (baseline 0.442394), H12 0.483921 (baseline 0.506678), H24 0.482587 (baseline 0.505848); **0 gate signals at H6/H12/H24**, all regimes (low/mid/high vol) and all symbols.

## 4. Historical & OOS evidence, costs, liquidity
- Freeze file `docs/quant/quant-derivatives-alpha-frozen-20261226.json`; full evidence `docs/quant/quant-derivatives-alpha-evidence-20261226.json`; worker/analysis `scripts/quant-derivatives-{fetch,worker,analyze,sql}.mjs`.
- Costs: pre-registered fee+slippage 0.0006 round-trip + funding 0.0001/3×H, plus production paper parity 0.0010 + 0.0004; **0 trades executed → 0 realized fees/slippage/funding**. Modeled costs are deducted in every net calculation.
- Liquidity: official daily `bookDepth` (105 days) median ±1% notional **$123,396,114**, median ±5% **$453,290,113**, 100% ≥ $250k, 0 `book_time` guard violations; historical top-of-book spread is **NOT_AVAILABLE_HISTORICALLY** (monthly `bookTicker` CSV extraction exceeds the bounded 64 MB buffer; 2024-01 BTCUSDT zip alone is 6.95 GB), so production `maxSpreadBps=10` could not be evaluated historically. Real spread gate remains a forward-only check.
- Survivorship: BTC/ETH/SOL survivors only; delisted-aware cohort not covered. Cold-start caveat: engine Z-score history resets per monthly checkpoint, making the first decision of each month `alpha0=0` (105/3,075 = 3.4%), equally affecting baseline and candidates.

## 5. Decision, remaining obstacles & next task
**NO-GO** (4 decisive vetoes: `oos_gate_signals_below_10`, `oos_auc_below_0.5`, `independent_adverse_tail_risk_oos_auc_below_0.55`, `majority_of_features_harm_validation_auc`; trade-statistic vetos are not asserted because 0 trades were generated). **NOT PRODUCTION ELIGIBLE** — requires independent Divisi 04/05 PASS, production forward confirmation and explicit BOS approval. Paper Trading remains **BLOCKED** until genuine `SIGNAL_READY`/`ACCEPTED` and production virtual-position E2E exist.

**Compute & cost:** 3,510 completed + 12 failed bookTicker extraction attempts on free official archives (~279 MB cache under `~/.quant-cache/audit/derivatives`), ~10 min fetch (16 workers) + ~5 min feature worker (3 workers), Rp0, 0 paid services.
**Remaining obstacles:** no validated alpha edge at unchanged 0.65/0.60 across 8 prior research tracks; survivorship universe; historical spread unavailable; independent risk filter near chance; production forward real-book/spread confirmation still impossible without a genuine signal.
**NEXT TASK:** BOS decision between (a) authorizing an explicit, strictly pre-registered production-strategy/threshold redesign track (not performed here), or (b) keeping fail-closed proposal-only status and closing the alpha-search branch as exhausted on free public data. No production change proposed.

## 6. File list & provenance
Added: `preregistration-derivatives-alpha-20261226.md`, `scripts/quant-derivatives-{fetch,worker,analyze,sql}.mjs`, `.github/workflows/quant-derivatives-alpha-persist.yml`, `docs/quant/quant-derivatives-alpha-frozen-20261226.json`, `docs/quant/quant-derivatives-alpha-evidence-20261226.json`, `docs/quant/quant-derivatives-alpha-persist.sql`, this report. Branch `exp/quant-derivatives-alpha-20261226` final head `ecdb3719b9c5f770746b0de6b15090d8305cb7c2`; PR #502 MERGED develop `a3fd06724ebfff94b5482df22d06feffce7f17ae`; exact-head CI SUCCESS `51883000153` (tests) + `51883000097` (Gitleaks/Trivy/branch policy); post-merge `develop` CI SUCCESS. Supabase `nexus.quant_research_evaluations` provenance `quant-derivatives:2026-12-26` (`NO-GO`, `production_eligible=false`, `paper_trading=BLOCKED`), 74 total / 1 derivatives row, idempotent runs `51883257583` and `51883335044` (0 new rows on re-run).

## 7. Independent QA (separate sessions; self-review excluded)
- **Divisi 04 AI Intelligence & Research** — session `ses_d4fe8001effe4sIb1GUSq1mDl7` — **PASS_WITH_FINDINGS** (novelty, freeze order, PIT controls, gate/cost invariants and NO-GO confirmed; findings M1 vacuous risk scale/scale-label disclosure, M2 bookTicker size/failure disclosure, L1 veto wording, L2 null/calibration/VIF details, L3 minor numbers).
- **Divisi 05 QA, Testing & DevOps** — session `ses_d4fe7dc18ffe6m9osxh4qSy18L` — **PASS_WITH_FINDINGS** (17/17 evidence consistency, 3,510/3,510 checksums, deterministic SQL, non-vacuous workflow guards, no secrets or production changes; findings P3 workflow count assertions, bookTicker task list, INFO QA provenance).
- **Remediation applied after both reviews:** independent risk mapped to [0,1] production scale (24.27% OOS pass rate, adverse-label AUC 0.483302 with complement disclosure); workflow asserts row/part/alignment/coverage/classification; infeasible bookTicker tasks removed from default fetch; `bookDepth` guard made deterministic `t <= decision closeTime`; train-fitted Brier/ECE added; veto labels restricted to decisive conditions; report numbers and cache/size disclosures corrected. No feature, horizon, calibration or threshold re-selection from OOS; classification remains **NO-GO**.
