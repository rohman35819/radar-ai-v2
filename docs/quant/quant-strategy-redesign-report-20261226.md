# Pre-Registered Strategy Redesign Research (RCC-1) — 26 December 2026

**Status: COMPLETED isolated research — NO-GO. NOT PRODUCTION ELIGIBLE. Paper Trading remains BLOCKED.**
Registration commit `1610c5ed339cdde1879753c58d327937d9fdb2b9` (file SHA256 `7922787cc849556da06e02058532b2f31d867a4e27b0e0744c414a9417f6015a`; embedded template hash `8201c75d...` written before embedding, all recorded in evidence). Permanent baseline `docs/quant/strategy-redesign-baseline-20261226.md` (develop `72c228b7`). Rp0, offline, no production change, no threshold/strategy/Kill Switch/Autonomy Stage/RLS/permission modification; `paper_trade=false`, `execute_trade=false`, `withdraw=false`; 0 live/testnet order; no deploy/migration.

## 1. Registered hypothesis (before any test)
**RCC-1 (Regime-Conditional Conjunction):** on `TREND` regime H1 bars where three *disjoint, volatility-normalized* evidences agree in sign and each |z| ≥ 0,5 — 24h price slope, 24h spot signed taker-flow, 24h spot–perp basis change — with H4 trend direction confirming, a Fisher-combined confidence on the production [-1,1] scale can exceed the unchanged 0,65 gate with statistically positive net expectancy after costs, whereas additive consensus of 58 heterogeneous formulas cancels itself out. **Architectural change, not threshold reduction.** No hypothesis changed after OOS.

## 2. Scientific rationale
Nine closed free-public-data tracks (PR #481–#503) proved: 65,8–100% opposing-formula sign conflict, composite ceiling ~0,35–0,55 vs 0,65 (4,8–8,5 σ above mean), near-chance calibration/risk filters, label & horizon intact (#497/#498). Therefore the registered remedy targets the **aggregation architecture** (conjunction + Fisher vs additive cancellation), **regime conditioning** (Kaufman ER + volatility percentile), **hierarchical H4/H1 alignment** (vs failed additive H1+H4), and **explicit reward/risk payoff path** (ATR TP/SL, previously untested).

## 3. Formulas, parameters, dataset
- Data: official checksum-verified USD-M 1h klines (105), spot 1h klines with `takerBuyBaseVolume` (105), daily `bookDepth` (105), BTC/ETH/SOL 2024-01..2026-11. Survivorship disclosed.
- 3.075 daily last-closed-H1 decisions, entry `open(i+1)`, target `close(i+H)`, H12 primary / H6,H24 robustness, 140 past-only warmup bars, external benchmark/peer (PR #416).
- `vol140` = trailing 140-bar annualised vol; `volPct` = percentile among strictly prior ≤365 daily `vol140` (≥60 required); `er24` = |close_i−close_{i-24}| / Σ|Δclose| over 24 bars; `TREND` iff `er24 ≥ 0.30 ∧ 0.25 ≤ volPct ≤ 0.75`.
- `z_slope24`, `z_taker24`, `z_basis24`: trailing 140 past-only z-scores. `agree` = equal signs ∧ min|z| ≥ 0,5. `F = −2 Σ ln(p_j)` with two-sided normal p; `S_raw = sign * tanh(√F / 12)` if `TREND ∧ agree ∧ sign(H4_slope6)==sign`, else 0.
- Independent risk: `1 − P(raw12 < 0 | r_vol, r_dd, r_volshock)` fitted on TRAIN only; gate ≥0,60 unchanged. Platt calibration on TRAIN only for reliability.
- Payoff: ATR14, TP = entry ± 2×ATR, SL = entry ∓ 1×ATR, pessimistic SL-first within H12. Costs: fee+slippage 0,0006 + funding 0,0004 (paper parity 0,0010 + 0,0004).

## 4–5. Training, validation & OOS results (single final OOS pass after freeze)
Freeze file `docs/quant/quant-strategy-redesign-frozen-20261226.json` written before OOS; evidence `docs/quant/quant-strategy-redesign-evidence-20261226.json`.

| Split | TREND / agree / active | max \|S_raw\| | AUC RCC vs baseline | Gate signals (0,65/0,60) | Net expectancy | Path win / PF |
|---|---|---|---|---|---|---|
| Train 2024 | 122 / 142 / 31 | 0,479711 | 0,491578 vs 0,468155 | **0** | undefined | undefined |
| Validation 2025 H1 | 56 / 69 / 23 | 0,407958 | **0,505725** vs 0,470501 | **0** | undefined | undefined |
| **OOS 2025 H2–2026 H1** | 146 / 114 / 31 | 0,442653 | **0,500916** vs 0,506678 | **0** | undefined | undefined |
| Holdout 2026 H2 | 50 / 46 / 5 | 0,376391 | — | **0** | undefined | undefined |

- Validation ranking AUC improved +0,0352 over baseline, but **0 gate signals** and OOS AUC 0,5009 fell below baseline 0,5067 (≈coin-flip). Across all 3.075 decisions `max |S_raw| = 0,4797` (0,65 is 1,36× ceiling); risk gate never paired with confidence.
- Calibration slope −0,003059, validation Brier 0,250491 vs 0,25 baseline (no gain); independent adverse-tail risk OOS AUC **0,483302**.
- `alignment_ok=3075`, `alignment_fail=0`, `no_leak_ok=3075`, `no_leak_fail=0`; 0 fabricated `SIGNAL_READY`.

## 6–7. Costs, risk & comparison to baseline
0 trades → **0 realized fees/slippage/funding**; all modeled net expectancy calculations include pre-registered costs and paper-parity costs, max drawdown 0 by construction. Baseline `A0` on identical splits: OOS AUC 0,506678, baseline accuracy 0,5024, 0 signals, max |A0| 0,5501. RCC-1 **does not statistically outperform baseline OOS** and produces no gate-passing signal even though its conjunction funnel is active on 23–31 decisions per split. Both `A0` and RCC-1 fail unchanged 0,65/0,60.

## 8. Reproducibility
Scripts: `quant-strategy-redesign-{volprep,worker,analyze,sql,independent-check}.mjs`; local durable cache `/data/data/com.termux/files/home/.quant-cache/audit/{derivatives/klines,newalpha/spot,newalpha/bookdepth,rcc/out}`; 105 atomic parts; `scripts/quant-free-alpha-audit.mjs` baseline verification 0 issues.

## 9. Status QA independen — **Divisi 04 & 05 PASS_WITH_FINDINGS (QA Gate NO-GO research evidence satisfied; promotion NOT authorized)**
- Percobaan awal Divisi 04 (`ses_d4e4051beffep9WhZmx4Yaw4J2`), Divisi 05 (`ses_d4e402d1cffeP8X8oGgcGQvsoH`) dan retry (`ses_d4e3c00beffeXYruke6EO3G9r1`) gagal `Free usage limit reached` (dicatat permanen; Rp0, tanpa provider berbayar).
- Setelah kuota gratis tersedia, **review independen sesi baru**:
  - **Divisi 04 AI Intelligence & Research** — `ses_d4a3e55cbffewh9k4puXiAuffc`, `2026-12-27T04:30:42Z` — **PASS_WITH_FINDINGS**: 6 domain terverifikasi (pre-reg sebelum run & tanpa post-OOS change, kesesuaian formula, PIT/freeze/TRAIN-only risk, gate 0,65/0,60 & biaya, NO-GO jujur, 0 sinyal palsu); F1 LOW: `vol140` di worker memakai 139 return vs 140 di `volprep` (past-only, mean |Δ| 0,00153, tidak memengaruhi NO-GO); F2 INFO: kolom sign-off paket diperbarui terpisah.
  - **Divisi 05 QA, Testing & DevOps** — `ses_d4a3aacacffeJl2X9ick6d3nwu`, `2026-12-27T04:37:16Z` — **PASS_WITH_FINDINGS**: 14/14 kontrol Reproduksi, SQL deterministik, workflow non-vakuan lewat mutation test di scratch, 0 secret/order/withdrawal, 0 perubahan produksi/kontrol; 4 LOW (stale SHA256 detail di `qa-controls`, diff-scan awal vacuous pada HEAD develop, workflow belum assert `classification==='NO-GO'`, dokumentasi status QA belum mencantumkan verdict baru). **LOW-1 s.d. LOW-3 diremediasi** pada branch `docs/rcc1-qa-recovery-20261227` (`RCC_BASE_REF`, current-file secret scan, guard `classification!=='NO-GO'`, regenerasi `qa-controls` 14/14 dengan 17 file diff non-vakuan); LOW-4 diremediasi oleh dokumentasi ini.
- **QA Gate:** memenuhi untuk **review bukti research NO-GO** (Divisi 04 PASS + Divisi 05 PASS, 0 blocker kritis, semua bukti terverifikasi). **TIDAK** memberi otorisasi promosi produksi, perubahan threshold/strategi, atau trading. RCC-1 tetap **NO-GO / NOT PRODUCTION ELIGIBLE / Paper Trading BLOCKED**.
- Kontrol objektif otomatis (`docs/quant/quant-strategy-redesign-qa-controls-20261226.json`): **14/14 PASS** sebagai bukti teknis; exact-head CI `52044958229`/`52044958219` PASS (842 pass/0 fail/2 skipped, Gitleaks/Trivy/branch policy).

## Provenance, CI & persistence
Branch `exp/quant-strategy-redesign-20261226` final head `2a09181b32991279f40d23ed97b880215de9a8ea`; PR #505 MERGED develop `04d8d1063d953a9225539c42c14e35f2153a2ce8` (post-merge CI `52044952144`/`52044958219`/`52044958229` SUCCESS; exact-head `52044958229`/`52044958219` SUCCESS: 842 pass/0 fail/2 skipped, Gitleaks/Trivy/branch policy). Supabase `nexus.quant_research_evaluations` provenance `quant-stratredesign:2026-12-26` (`NO-GO`, `independent_qa='BLOCKED_PROVIDER_FREE_LIMIT'`, `automated_controls='14/14_PASS'`, `production_eligible=false`, `paper_trading=BLOCKED`), **75 total / 1 redesign** with idempotent runs `52045136356` and `52045248489` (0 new rows on re-run). `main` unchanged `1e6402ac`.

## 10. Recommendation to BOS
**NO-GO — do not promote RCC-1, do not change thresholds or production strategy.** The registered architectural redesign confirms again that the limitation is not additive aggregation alone: even strict regime/conjunction/Fisher/H4-hierarchy/ATR-payoff design yields near-chance OOS ranking and 0 signals at unchanged 0,65/0,60. Paper Trading stays **BLOCKED**, live trading OFF. If BOS chooses to continue, the next decision must be an explicit strategy/threshold policy authorization; otherwise retain fail-closed proposal-only status.
