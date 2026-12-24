# Directional Horizon & Label Diagnosis — 25 December 2026

**Status: COMPLETED (offline research only). Verdict: LABEL INTACT · HORIZON NOT THE CAUSE · NO ALPHA PREDICTIVE POWER.**
Pre-registration: `docs/quant/preregistration-horizon-diagnosis-20261225.md`, commit `1cdd3bafcff8be81dd00605a99b2bf3b6b0dc21a` (written before any experiment). Lead division: Divisi 04 AI Intelligence & Research (supporting: Divisi 05 QA for evidence/provenance). Rp0; no production strategy, threshold 0.65/0.60, risk parameter, Kill Switch, Autonomy Stage, RLS, worker or safety-flag change; no Hostless deploy, migration/order/withdrawal.

## 1. Question and decision rule
Does the persistent absence of genuine Quant signals at unchanged 0.65/0.60 gates come from (a) a broken 12-bar label/timestamp alignment, (b) a mismatched forecast horizon, or (c) absence of intrinsic alpha predictive power? Decision rules were fixed in the pre-registration: label fault if alignment/leakage checks fail; horizon mismatch if validation selects a horizon ≠12 with materially better balanced accuracy **and** OOS confirms positive net expectancy at that frozen horizon; otherwise no alpha predictive power.

## 2. Data and provenance
- Official checksum-verified Binance USD-M monthly 1h klines, 2024-01..2026-11: **105 files / 76,680 bars** for BTCUSDT, ETHUSDT, SOLUSDT (105/105 checksums verified).
- Alpha `A` = weighted tanh composite of the **58 alpha-only formulas** from PR #495/#496 (`return_momentum_volatility` + `mean_reversion_statarb`, roles SIGNAL/RET), evaluated with `now = closeTime(decision bar)` and 140 past-only closed warmup bars.
- Unchanged production gates: `|A| ≥ 0.65` and `riskFilterStrength ≥ 0.60`. Costs: fee + slippage 0.0006 per decision, funding 0.0001/3 per H1 bar (`0.0001/8h`).
- Atomic per-(symbol,month) checkpoints: 105/105, 0 errors, 2,970 daily H1 decisions.

## 3. Label & alignment audit — LABEL INTACT
Two independent audits passed with **zero violations**:

| Audit | Scope | Result |
|---|---|---|
| Raw timestamp/contiguity (`scripts/quant-horizon-label-audit.mjs`, `docs/quant/quant-horizon-label-audit-20261225.json`) | 105 files, 76,680 bars | `openTime % 3600000 == 0` 76,680/76,680; `closeTime == openTime + 3599999` 76,680/76,680; 1h contiguous within file 76,575/76,575 and across month boundary 102/102; `closeTime < now` 76,680/76,680; 2,460 last-closed-bar decisions: entry = `open(i+1)` 2,460/2,460; `target span = H*3600000 - 1 ms` 12,300/12,300 (H ∈ 3,6,12,24,48); warmup strictly before decision 2,460/2,460; **0 violations, verdict `LABEL_INTACT`** |
| Per-decision point-in-time check (`scripts/quant-horizon-diagnosis-worker.mjs`) | 2,970 decisions | `alignment_ok=2970 / alignment_fail=0`; `no_leak_ok=2970 / no_leak_fail=0` |

Label sign convention is consistent: `raw = (close(i+H) - open(i+1)) / open(i+1)`, LONG if `A>0`, SHORT if `A<0`, `hit = sign(A)==sign(raw)`, net outcome subtracts fee/slippage and funding. No same-bar entry, no future candle in alpha/risk features, no overlap between warmup and target bars, calibration fitted on train only.

## 4. Temporal split design
`train` 2024 (1,011 decisions) · `validation` 2025 H1 (507) · **`oos` 2025 H2–2026 H1 (1,023, untouched until freeze)** · `holdout` 2026 H2 (429). Horizon selection used **validation only**; OOS was evaluated once after freezing.

## 5. Validation horizon selection (OOS untouched)
Validation balanced accuracy, ranked highest first: **H48 0.4775** > H24 0.4635 > H12 0.4473 > H6 0.4219 > H3 0.3988. No horizon reaches 0.50 balanced accuracy or positive net expectancy on validation (`expectancy = null` for all five because 0 gate-passing signals). **Frozen horizon = 48 H1 bars**, selected strictly by the pre-registered rule.

## 6. Final OOS evaluation at frozen H48 (single pass)
- Accuracy **0.4927**, balanced accuracy **0.4913**, LONG accuracy 0.4828 (expectancy −0.00414589), SHORT accuracy 0.5355 (expectancy +0.00023759).
- Per symbol: BTCUSDT 0.5132, ETHUSDT 0.4751, SOLUSDT 0.4897. Per regime: low_vol 0.4645, mid_vol 0.5201, high_vol 0.4594.
- **Gate signals 0 / trades 0**, net PnL 0, max drawdown 0, win rate/profit factor/expectancy undefined. Rejections: confidence 19, risk 0, both 1,004.
- Train-fitted logistic calibration on frozen-H48 labels: intercept 0.115266, slope **+0.033224**; validation Brier 0.252447 / ECE 0.055516; OOS Brier **0.252277** / ECE **0.051921** vs 0.25 coin-flip baseline — `|A|` adds no usable directional probability.

## 7. All horizons × all splits (H1)
0 gate-passing signals in **every** horizon, split, symbol and regime. Directional accuracy/balanced accuracy:

| Horizon | Train acc / bal | Validation acc / bal | OOS acc / bal | Holdout acc / bal | OOS LONG / SHORT acc | OOS gate signals |
|---|---|---|---|---|---|---|
| H3 | 0.4402 / 0.4388 | 0.3964 / 0.3988 | 0.4604 / 0.4611 | 0.4639 / 0.4631 | 0.4850 / 0.4702 | 0 |
| H6 | 0.4441 / 0.4405 | 0.4221 / 0.4219 | 0.4497 / 0.4521 | 0.4545 / 0.4544 | 0.4850 / 0.4491 | 0 |
| H12 | 0.4649 / 0.4590 | 0.4477 / 0.4473 | 0.4995 / 0.5020 | 0.4988 / 0.5009 | 0.5386 / 0.4990 | 0 |
| H24 | 0.4560 / 0.4533 | 0.4635 / 0.4635 | 0.5064 / 0.5062 | 0.4615 / 0.4623 | 0.5064 / 0.5413 | 0 |
| H48 (frozen) | 0.4866 / 0.4829 | 0.4773 / 0.4775 | 0.4927 / 0.4913 | 0.4755 / 0.4735 | 0.4828 / 0.5355 | 0 |

OOS net expectancy by direction and horizon lies near zero or negative (worst H48 LONG −0.00414589, best H24 SHORT +0.00138811, both far below the 0.0007 round-trip cost threshold when win rates are ~50%). Because 0 signals pass the unchanged gates, trade-level win rate, profit factor and max drawdown are undefined (0 by construction, not evidence of profitability).

Rejection distribution (identical across horizons because confidence/risk do not depend on H): 0/2,970 pass both gates; `max |A| = 0.55014169` (0 ≥ 0.65, so 0.65 = 1.65× empirical ceiling); 36/2,970 pass risk (`max risk = 0.62718`); 1,011/2,970 reject confidence-only, 1,923 reject both.

## 8. Descriptive timeframe check (H4, last 6 months)
Exact aggregation of 4 contiguous 1h bars (27 checksums, 0 violations) on 2026-06..2026-11, 140 H4-bar warmup, 12 H4-bar horizon (48h): 543 decisions (181/symbol), accuracy BTC 0.4696 / ETH 0.4254 / SOL 0.4586, balanced accuracy 0.4652 / 0.4187 / 0.4557, `max |A|` 0.523–0.548, **0 gate signals** (`docs/quant/quant-horizon-h4-descriptive-20261225.json`). M30 cannot be derived from the 1h archive and is recorded as unavailable, not fabricated.

## 9. Verdict
1. **Label: NOT the cause.** 76,680 raw bars and 2,970 decision bars pass closed-candle, 1h contiguity, `i+1` open entry, `i+H` close target, warmup/no-leak and sign-convention checks with 0 violations.
2. **Horizon: NOT the cause.** All five pre-registered horizons (3, 6, 12, 24, 48 H1 bars) on all four temporal splits yield ~0.40–0.51 directional/balanced accuracy, 0 gate-passing signals and no positive OOS net expectancy. The validation-selected H48 fails OOS confirmation (0.4913 balanced accuracy, 0 signals), so the horizon-mismatch criterion is **not met**.
3. **No intrinsic alpha predictive power: CONFIRMED.** The 58-formula structural alpha produces a ceiling of `|A| = 0.5501` against the unchanged 0.65 gate, near-zero calibration slope (+0.0332) and OOS Brier above baseline, consistent with PR #495/#496 and the cross-experiment audit (#494). Paper Trading remains **BLOCKED**; 0 genuine `SIGNAL_READY`/`ACCEPTED`, 0 production virtual-position E2E.

## 10. Limitations and persistence
- Survivorship bias: BTC/ETH/SOL only (official 1h archive); descriptive H4 limited to last 6 months; M30 unavailable from 1h data. Synthetic order-book proxy used for `riskFilterStrength` in historical replay (real-book liquidity was audited separately in PR #487/#489/#492). No OOS tuning or horizon/formula/calibration selection from OOS.
- Evidence: `docs/quant/quant-horizon-diagnosis-evidence-20261225.json`, `docs/quant/quant-horizon-label-audit-20261225.json`, `docs/quant/quant-horizon-h4-descriptive-20261225.json`, scripts `quant-horizon-diagnosis-{worker,finalize,sql,label-audit,h4-descriptive}.mjs`.
- Durable persistence: Supabase `nexus.quant_research_evaluations`, provenance `quant-horizon:2026-12-24` (UTC date of `generated_at`; 25 Dec Asia/Jakarta), `ON CONFLICT DO NOTHING`, via push-triggered `.github/workflows/quant-horizon-diagnosis-persist.yml` on `deploy/quant-horizon-diagnosis-20261225`. Verified runs `51632239560` (SHA `02719e85`, `frozen=48`, total 72 / horizon 1) and idempotence re-run `51632652082` (SHA `fb93145c`, total 72 / horizon 1, 0 new rows). PR #497 merged to develop at `f9eb1c38` with exact-head CI SUCCESS (`51632279541` tests 842 pass / 0 fail / 2 skipped, `51632279561` Gitleaks/Trivy/branch policy).
- NEXT: with label, horizon and implementation all exonerated, the only remaining levers are a genuinely new alpha source/formula family or an explicit BOS decision on strategy/threshold policy; no threshold or production strategy change is proposed here.
