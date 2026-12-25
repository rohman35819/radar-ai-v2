# New Alpha Source Research — 25 December 2026

**Status: COMPLETED (offline research only, Rp0). Final decision: NO-GO (confirmed by independent Divisi 04 and Divisi 05 reviews).**
Pre-registration `9b3098c10774ad50d943bb68afe8aa9c2d0cd6e6` committed before any new-source data fetch or experiment. Evidence head `df0507ebcb50ce736537f3c7f7bd743744a8725e`. Lead division: Divisi 04 AI Intelligence & Research; independent review: Divisi 04 + Divisi 05 in separate sessions (self-review excluded). Production confidence ≥0,65, risk ≥0,60, active strategy, risk parameters, Kill Switch, Autonomy Stage, RLS, permissions, worker and safety flags unchanged. No Hostless deploy, migration, Binance/Testnet order, withdrawal or private-account access. Paper Trading remains **BLOCKED**.

## 1. Inventory of all currently used alpha formulas (requirement 1)
`scripts/quant-alpha-source-inventory.mjs` → `docs/quant/alpha-source-inventory-20261225.json` enumerates all **200** unique formulas from `createDefaultEngine().listFormulas()`:
- Roles: `SIGNAL` 71, `RISK_FILTER` 86, `SIZING` 21, `RET` 2, `UNSPECIFIED` 20.
- Categories: `return_momentum_volatility` 40, `mean_reversion_statarb` 28, `simulation_greeks_risk` 132.
- **58 alpha-eligible formulas** (44 explicit SIGNAL/RET + 14 UNSPECIFIED under the production `role || 'SIGNAL'` fallback). Their **only** information channels are `candles_ohlcv` (35) and `peer_candles` (1) — i.e. futures OHLCV plus one peer series. No spot, taker-flow, trade-print, real historical book, funding/OI or long/short data was ever supplied in prior backtests.
- Already declared in the 200-formula registry but historically data-starved: `trades_aggTrade` 8, `derivatives_funding` 2, `derivatives_openInterest` 2, `derivatives_longShort` 1, `orderbook_live` 5, `orderbook_history` 1.
- **Not represented by any of the 200 formulas:** spot-market klines (cross-venue spot/perp basis and price discovery), spot kline signed taker-buy volume, and real historical bookDepth snapshots.

## 2. New information sources (requirement 2)
All sources are official public data with SHA256 checksums, exact 1h UTC timestamp alignment to the verified USD-M futures archive (25,560 bars/symbol, 0 gaps, 0 timestamp mismatches), and closed-candle-only point-in-time features (140-bar trailing past-only normalisation).

| ID | Source | Basis | Coverage |
|---|---|---|---|
| **S1** | Spot 1h klines (`data-api.binance.vision/api/v3/klines`) paired with USD-M futures 1h: `s1_basis_z` (basis z-score), `s1_basis_chg` (24h basis change), `s1_spot_lead_z` (6-bar spot−futures return divergence), `s1_vol_share_z` (futures/spot relative volume share) | Cost-of-carry, cross-venue price discovery, flow migration | 2024-01..2026-11, 105 monthly files/symbol SHA256-verified, 210 half-month requests |
| **S2a** | Spot kline signed aggressive flow: `s2_taker_z` (taker-buy share), `s2_taker6_z` (6-bar mean), `s2_trade_cnt_z` (trade-count burst) | Order-flow imbalance, aggressive buyer/seller initiative | Full 2024-01..2026-11 history from kline field `takerBuyBaseVolume`, 0 truncation |
| **S2b** | Spot `aggTrades` latest-1000-trade micro-sample before decision close: `s2_aggr_imb`, `s2_aggr_large` (top-decile size), `s2_aggr_cnt`, `s2_aggr_vpin` (10-bucket VPIN-like toxicity); median span 270.1 s | Trade-size distribution, Kyle lambda / VPIN | 2024-12-24..2026-11 retention limit; 2,097/2,097 daily files SHA256-verified, 2,028 matched decisions |
| **S3** | Real official `bookDepth` daily snapshots (105 stratified days, 2,880 timestamps/day × 10 levels): `s3_book_imb`, `s3_book_near`, `s3_book_slope`, `r_book_imb_abs`, `r_book_notional` | Real limit-order-book queue imbalance and depth asymmetry | 105 days 2024–2026; descriptive + bounded risk only |
| **S4** | Eight already-declared `trades_aggTrade` registry formulas supplied with real spot `aggTrades` (`cumulative_volume_delta_signal`, `trade_count_imbalance_signal`, `aggtrade_vwap_deviation_signal`, `rolling_volume_profile_poc_signal`, `vpin_risk_filter`, `kyle_lambda_risk_filter`, `markowitz_mean_variance_sizing`, `paper_risk_of_ruin_risk_filter`) | Tests whether data starvation — not formula design — blocked existing microstructure formulas | 2,013 evaluated decisions 2025–2026 |

`NOT_AVAILABLE_HISTORICAL` (recorded, never imputed): futures funding-rate history, `openInterestHist`, `globalLongShortAccountRatio`, futures `aggTrades`. Testnet endpoints excluded.

## 3. Protocol, leakage, costs and gate semantics (requirements 7–10)
- Decision bar = last closed H1 bar of each UTC day; entry `open(i+1)`, target `close(i+12)` (production H12), costs fee+slippage 0.0006 + funding 0.0001/3×12. Sensitivity horizons H6/H24/H48 declared a priori.
- Splits: full-coverage sources train 2024 (1,047) / validation 2025 H1 (525) / **OOS 2025 H2–2026 H1 (1,059, single final pass after freeze)** / holdout 2026 H2 (444). `aggTrades` supplementary splits: train 2025 H1 (510) / validation 2025 H2 (534) / OOS 2026 H1 (525) / holdout 2026 H2 (444).
- **Two-phase freeze:** `docs/quant/quant-newalpha-frozen-selection-20261225.json` written at `2026-12-25T11:36:18.832Z` using train+validation ONLY; final evidence generated at `11:36:53.240Z` after reading the frozen file. OOS never used for feature, horizon, calibration or threshold selection.
- **Alpha vs independent risk (requirement 4):** combined alpha = train-fitted logistic on `alpha0` + selected features, mapped through `tanh` to `[-1,1]` so the unchanged **|confidence| ≥ 0,65** gate has identical scale to production `compositeAlphaScore`. Independent risk uses **no alpha features** (`r_vol`, `r_dd`, `r_volshock`), train-fitted logistic predicting `target_up`, sigmoid `[0,1]`, unchanged **risk ≥ 0,60** gate; S3 real-book risk explored separately on 105 days.
- Leakage audit: 3,075 decisions, `alignment_ok=3075/alignment_fail=0`, `no_leak_ok=3075/no_leak_fail=0`; all features use bars ≤ i and aggTrades ≤ closeTime(i). Survivorship limitation: BTC/ETH/SOL survivors only.

## 4. Incremental predictive value, ablation, correlation and stability (requirements 3, 5)
Per-source train-frozen reference candidates (tanh confidence scale, unchanged gates):

| Candidate | Validation AUC | OOS AUC | OOS gate signals | OOS net expectancy |
|---|---|---|---|---|
| Baseline B0 (`alpha0` raw) | 0.467551 | 0.503165 | 0 | undefined |
| B0 logistic only (`alpha0_only`) | 0.532449 | 0.496835 | 0 | undefined |
| **B0 + S1** (spot–perp basis/cross-venue) | **0.545876** | 0.513950 | 7 | +0.00220227 |
| **B0 + S2a** (signed taker flow) | 0.504941 | 0.520648 | 2 | +0.00470907 |
| **B0 + S1 + S2a** (frozen full) | 0.526927 | **0.521528** | 10 | +0.00223105 |
| B0 + S1 + S2a + S2b (`agg`, 2025–26 splits) | 0.554550 | 0.490824 | 0 | undefined |

- **Correlation / redundancy:** max |ρ| with alpha0 ≤ 0.2868 for all selected features; `s2_aggr_imb` and `s2_aggr_large` are mutually redundant (|ρ|=0.9801, VIF 25.378) — the frozen `agg` selection still retained `s2_aggr_large` (not pruned in that run); that `agg` candidate produced 0 OOS signals. Pairwise-complete audit VIF covers the 7 full-candidate keys (VIF ≤ 1.606).
- **Drop-one validation ablation (ΔAUC when removed):** `s2_taker6_z` **+0.027246** (removal improves), `s1_spot_lead_z` +0.000697, `s2_taker_z` +0.002238; `s1_basis_z` −0.013892, `s1_vol_share_z` −0.009780, `s2_trade_cnt_z` −0.004839. Exactly three of six selected features had positive ΔAUC (removal improved validation AUC, triggering the robustness veto's `>2` rule); the frozen combined model (0.5269) underperformed `B0 + S1` (0.5459) on validation.
- **Stability:** `s1_spot_lead_z` OOS AUC 0.5462 and `s2_taker_z` OOS AUC 0.5414 are the two most consistent features; `s1_basis_z` is ~0.44–0.51 (contrarian sign); `s2_taker6_z` flipped from train AUC 0.4702 to validation 0.5454. Full stability table per fold, symbol (BTC/ETH/SOL) and regime (low/mid/high vol) in `quant-newalpha-evidence-20261225.json`.
- **S3 real book (105 days):** `s3_book_imb` standalone AUC **0.63156**, `r_book_imb_abs` (independent real-book risk) AUC **0.609329**; 1 gate-passing trade (+0.00136491). Promising but descriptively small (105 days).
- **S4 declared trade formulas (2,013 decisions, orientation fixed on TRAIN only after independent QA finding):** OOS AUC `rolling_volume_profile_poc_signal` 0.558075, `kyle_lambda_risk_filter` 0.509931; all other active formulas ≤0.5 (`aggtrade_vwap_deviation_signal` 0.454454, `cumulative_volume_delta_signal` 0.476349, `trade_count_imbalance_signal` 0.425141, `vpin_risk_filter` 0.492378); `markowitz_mean_variance_sizing` constant 0.5 (SIZING role), `paper_risk_of_ruin_risk_filter` 0 non-null (needs equity history). No robust trade-level microstructure edge.

### Audit addendum (`docs/quant/quant-newalpha-audit-addendum-20261225.json`)
Produced after the two independent review verdicts, with **no feature, horizon, calibration or threshold re-selection**:
- Official upstream checksums verified 210/210 against published `data.binance.vision` `.CHECKSUM` (not merely self-generated checksums).
- Independent adverse-tail risk (train-fitted `1 − P(raw12 < 0 | r_vol, r_dd, r_volshock)`, no alpha label reuse): OOS adverse-label AUC 0.516698, risk-strength AUC 0.482021, pass rate 24.27% — still no OOS risk discrimination.
- Pairwise-complete correlation/VIF on train+validation (no null zero-fill) for the 7 full-candidate keys: max |ρ| ≤ 0.6143, VIF ≤ 1.606; the frozen `agg` selection retained the redundant `s2_aggr_large` (|ρ|=0.9801 with `s2_aggr_imb`, VIF 25.378) and yielded 0 OOS signals.
- The independent adverse-tail risk model is the algebraic complement of the prior directional risk score (`raw12 < 0` ⇔ `1 − target_up`), not a distinct magnitude/CVaR tail model; both are near-chance OOS. Spot/aggTrades checksums are self-generated file digests; only the 210 official `data.binance.vision` archives were verified against vendor-published `.CHECKSUM`.
- Wald z on train coefficient `alpha0` = **−1.749** (p≈0.08): the improvement over raw baseline largely reflects inverting the production alpha direction (`alpha0_only` validation AUC 0.532449 > frozen combined 0.526927); new sources added **−0.0055 AUC on validation** over that reference.
- Train-fitted reliability calibration on frozen combined confidence: OOS Brier 0.249688 vs 0.25 baseline, ECE 0.023755; 105 real-book snapshots all pass `book_time ≤ decision closeTime` (0 violations).

## 5. Final OOS result and robustness (requirements 9–10)
- Frozen full candidate OOS (1,059 decisions): AUC 0.521528 vs baseline 0.503165; accuracy 0.5354 vs 0.4995; balanced accuracy 0.5153 vs 0.5013; **10 gate-passing trades** (first non-zero OOS gate signals across the entire research track), win rate 6/10, mean net expectancy **+0.00223105**, max drawdown 0.05307375. Validation had 2 gate-passing trades with expectancy −0.02441315.
- **Robustness disqualifiers:** `oos_trade_stats`: t-stat **0.321** (statistically indistinguishable from zero), max single trade +0.05813969 (BTC 2026-02-05); **excluding that one trade the mean becomes −0.00398102**; 10/10 trades LONG (0 SHORT), 9/10 high_vol, up to 3 trades on the same UTC day (2025-10-10). Independent risk filter OOS AUC **0.482021** (<0.5) with only 6.9% pass rate ≥0.60; holdout risk pass rate 2.0%. `aggTrades` candidate (S2b) had 0 OOS signals and AUC below baseline.
- The pre-registered mechanical verdict evaluates to `ADOPT` (validation AUC & balanced accuracy improved, frozen OOS had ≥1 gate-passing trade with positive mean expectancy), **but the robustness veto rejects production promotion** for five reasons: `oos_t_stat_below_2`, `positive_mean_depends_on_single_outlier`, `independent_risk_oos_auc_below_0.55`, `majority_of_features_harm_validation_auc`, `combined_validation_auc_below_calibrated_alpha0_only_reference`. Final decision: **NO-GO**. No threshold or production strategy change is made; no candidate is promoted; no synthetic signal is created.

### Disclosed limitations (independent review findings)
- `Aprod` (200-formula production composite), H6/H24/H48 horizon sensitivity, and trade-level significance/CI were declared in pre-registration but not executed in the main run; recorded as limitations, never fabricated.
- Historical replay of `snap_risk` and S4 formulas used the same synthetic 1-bps orderbook and self-benchmark/self-peer inputs flagged in PR #416; `A0` (58 alpha-only formulas) excludes those channels, but `snap_risk`/S4 values are diagnostic-only, not production-equivalent.
- Flat cost model 0.0006 + funding 0.0004 = 0.0010 round-trip vs production paper defaults 0.0010 fee/slippage + 0.0004 funding = 0.0014; even under the cheaper model the OOS mean is statistically zero.
- Survivorship: BTC/ETH/SOL only; delisted-aware symbols not covered.

## 6. Compute and cost estimate (Rp0)
- Public free Binance data endpoints (`data.binance.vision`, `data-api.binance.vision`), no API key, no payment: 210 official archive requests + 210 spot window requests + ~2,115 aggTrades requests ≈ 2,535 requests, cumulative weight ≈ 9,000 (under 6,000/min after bounded 3–6 worker concurrency and 429 backoff); ~500 MB local durable cache (`~/.quant-cache/audit/newalpha`); worker runtime ~10 min for 105 atomic checkpoints (3 parallel workers) + ~5 min fetch; 0 paid compute, 0 paid services, Rp0.

## 7. Provenance, persistence and independent review
- Evidence: `docs/quant/quant-newalpha-evidence-20261225.json`, `docs/quant/quant-newalpha-frozen-selection-20261225.json`, `docs/quant/quant-newalpha-s4-evidence-20261225.json`, `docs/quant/alpha-source-inventory-20261225.json`, scripts `quant-newalpha-*.mjs`.
- Idempotent persistence: Supabase `nexus.quant_research_evaluations`, provenance `quant-newalpha:2026-12-25`, `ON CONFLICT DO NOTHING`, via push-triggered `.github/workflows/quant-newalpha-persist.yml` on `deploy/quant-newalpha-20261225`. Verified runs `51779617598` (head `e324ac2d`, `final_decision=NO-GO`, `SQL_OK`, total 73 / newalpha 1) and idempotence re-run `51779733910` (head `13a4ce70`, total 73 / newalpha 1, 0 new rows). PR #500 merged to develop `bb148290` with exact-head CI SUCCESS (`51779402666`, `51779402681`).
- Independent Divisi 04 & Divisi 05 review provenance: see §8 below.
- NEXT: if BOS authorizes a follow-up, pre-register a **single-source S1 (`B0+S1`) / real-book S3** confirmation with delisted-aware symbols, volatility/regime conditioning and a properly independent risk filter before any production consideration. Paper Trading remains **BLOCKED** until genuine `SIGNAL_READY`/`ACCEPTED` and production virtual-position E2E exist.

## 8. Independent review record (separate sessions; self-review excluded)
- **Divisi 04 AI Intelligence & Research** — session `ses_d530b6dc0ffekkdeBECKIXWyzq` — **REJECT**: `ADOPT` statistically unfounded (t=0.321, single outlier, 10/10 LONG, 9/10 high_vol); initial risk filter fitted to the same directional label as alpha (remediated in audit addendum with an adverse-tail label, still OOS AUC 0.482); S4 per-split sign peeking (fixed: TRAIN-only orientation, OOS AUCs ≤0.558); pre-registration checks (Brier/ECE, Aprod, sensitivity horizons, stability) incomplete.
- **Divisi 05 QA, Testing & DevOps** — session `ses_d530b4522ffewtfBej4Lio72Lm` — **REJECT** on the first evidence commit: SQL generator crashed on nonexistent evidence paths (fixed), persisted verdict mislabeled `ADOPT` vs final `NO-GO` (fixed: `final_decision: NO-GO`, `production_promotion: false`), pre-registered evidence filename mismatch (fixed: copy at `docs/quant/quant-new-alpha-evidence-20261225.json`), self-generated rather than upstream-published checksums (fixed: 210/210 official `.CHECKSUM` verified).
- **Remediation re-review at head `08f254ec`:** Divisi 05 (`ses_d530b4522ffewtfBej4Lio72Lm`) **PASS** — all five prior findings resolved, persistence safe as NO-GO research row; Divisi 04 (`ses_d530b6dc0ffekkdeBECKIXWyzq`) **PASS_WITH_FINDINGS** — four documentation/interpretation items identified above and corrected; no OOS re-selection.
- Both independent divisions agree: **NO production promotion; Paper Trading remains BLOCKED.** Remediations are audit-level corrections; no feature, horizon, calibration or threshold was re-selected using OOS.
