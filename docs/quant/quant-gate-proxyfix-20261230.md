# P0 Quant Gate Blocker — Root-Cause Fix & Validation — 30 December 2026

**Status: BLOCKED (implementation bug FIXED & verified; no genuine signal passes unchanged 0,65/0,60 gates yet).**
Addressed to Direktur Utama (BOS) and Chief Strategy Advisor. Rp0, offline/isolated branch + free public data only; no production deploy/migration, no threshold/strategy/risk/RLS/permission/Kill Switch/Autonomy Stage change; `paper_trade=false` (Quant Agent), `execute_trade=false`, `withdraw=false`; 0 live/testnet order.

## 1. Status
**BLOCKED** — a proven implementation defect in the production Quant worker was fixed and verified, restoring the env-configured public market data path and W1 alignment; however no genuine real-market signal passed the unchanged 0,65/0,60 Quant/Risk gates, so the blocker is **not CLOSED**.

## 2. Root Cause (Tahap A — evidence)
Fresh READ-ONLY production audit `52717854476` (30 Dec, `main=1e6402ac`, `develop=92e4e184`): 15.663 tasks / 6.374 dead_letter (up +2.176 from 27 Dec; **100% of newly enqueued tasks dead-lettered**, `quant.analyze` succeeded stalled at 4.450), 23.804 ICT results / 6.688 `SIGNAL_READY`, **`quant_ict_quant_decisions=0` / 0 ACCEPTED**, paper_mvp 1 account / 0 fills, runtime controls unchanged.
Two proven code defects in `supabase/functions/nexus-agent-runtime/index.ts`:
1. Hardcoded `https://fapi.binance.com` at lines 443, 447, 471 for `quant.universe_scan` (`exchangeInfo`, `ticker/24hr`, `klines`), bypassing the env-configured allowlisted proxy helper `resolveFuturesSource`/`futuresUrl` already adopted in `nexus-quant-agent` (PR #422/#424) and paper marks. Egress to `fapi.binance.com` times out in this environment → every new universe scan dead-lettered with `binance_public_market_unavailable`, starving fresh ICT `SIGNAL_READY` generation and the ICT→Quant bridge.
2. `quant.analyze` allowed timeframe set omitted `W1`, while ICT scanner (`ICT_TIMEFRAMES`), Edge agent (`ALLOWED_TIMEFRAMES`) and bridge migration 0022 support W1 → W1 ICT signals cannot be forwarded to Quant.
The unchanged Quant Gate logic itself (`signal.js`, `nexus_record_ict_quant_decision`) showed no threshold deviation; dominant rejections remain `DIRECTION_NOT_CONFIRMED` / `RISK_FILTER_REJECTED` consistent with 9 NO-GO research tracks and RCC-1.

## 3. Perbaikan (Tahap B)
- Routed `quant.universe_scan` `exchangeInfo`, `ticker/24hr` and `klines` through `resolveFuturesSource`/`futuresUrl` with env `RADAR_BINANCE_FUTURES_BASE`/`RADAR_BINANCE_FUTURES_MODE`; fail-closed when unset; no hardcoded host anywhere in `nexus-agent-runtime` or `nexus-quant-agent`.
- Added `W1` to worker `quant.analyze` allowed timeframes (aligned with ICT + Edge agent).
- Updated `p_exchange_metadata.source` to `public_rest_env_configured`.
- Regression tests `WORKER-01..04` + updated stale contract assertion in `test/nexus-universe-worker-contract.test.js` (which previously asserted the buggy hardcoded host).

## 4. Files/Components
`supabase/functions/nexus-agent-runtime/index.ts`, `test/quant-worker-source.test.js`, `test/nexus-universe-worker-contract.test.js`, `scripts/quant-gate-realdata-validation-20261230.mjs`, `docs/quant/quant-gate-realdata-validation-20261230.json`, this report.

## 5–7. Branch, SHA, PR, CI
Branch `fix/quant-worker-proxysource-w1-20261230`, PR #511 (https://github.com/rohman35819/radar-ai-v2/pull/511), fix commit `965aec0c1de7ba5671b113cff098a34ea9ff2402`, tree-identical head `3d6e5c2ebbbbb98be6582b374b0f1de0c3a3b0a6`. Local `npm test` 851 pass / 0 fail / 2 skipped; targeted 4/4; `git diff --check` clean. Exact-head PR CI `52734834187` (tests, incl. Deno check) and `52734834128` (Gitleaks/Trivy/branch policy) SUCCESS. **Disclosed non-PR push run `52734826651` failed** on live-market-dependent `scripts/ict-quant-risk-ledger-proof.mjs` (`fresh real ICT signal was not enqueued: enqueued=0`), unrelated to this diff; exact-head PR check suite passed on the same tree.

## 8. Quant Evidence (real public data, unchanged 0,65/0,60)
`docs/quant/quant-gate-realdata-validation-20261230.json` via env-configured proxy: candidates **1** (BTCUSDT; see residual proxy limits), ICT combos **6**: `SIGNAL_READY` **2** (M5 BEARISH 65, M15 BULLISH 60), `NO_SIGNAL` **3** (H1/H4/D1), `ERROR` **1** (W1 klines HTTP 400 `INVALID_QUANT_BINANCE_INTERVAL`). Quant evaluations **2**, **0 GENUINE SIGNAL_READY**. Blocker counts: `MARKET_DATA_STALE` 2, `DIRECTION_NOT_CONFIRMED` 2, `ORDERBOOK_LIQUIDITY_REJECTED` 2, `RISK_FILTER_REJECTED` 2. Observed composite +0,1461 / +0,0595 vs 0,65; risk 0,5630 / 0,5930 vs 0,60. No fabricated signal.

## 9. Independent QA (separate sessions; self-review excluded)
- **Divisi 01 Security & Reliability** — `ses_d39699f21ffewaZtxSFzHOluT3`, `2026-12-30T10:57Z` — **PASS_WITH_FINDINGS**: no hardcoded host, fail-closed env source, endpoint/param allowlist, no secret/private/order/withdrawal path, thresholds/RLS/controls untouched, honest 0 `SIGNAL_READY`; F1 MEDIUM (1-candidate universe is also caused by `futuresUrl` forcing `symbol=BTCUSDT` + worker passing symbol, not proxy alone), F2 LOW (hardcoded proxy error code), F3 LOW (defense-in-depth base revalidation), F4 INFO (report numbers mismatch). **F1/F2/F4 remediated** in this commit: live `proxy_probe` captures HTTP 400 `INVALID_QUANT_BINANCE_SYMBOL` / `INVALID_QUANT_BINANCE_INTERVAL`, limitation text states both code + proxy changes required, report numbers reconciled with evidence JSON.
- **Divisi 05 QA, Testing & DevOps** — `ses_d39696971ffe040rKJPWSMnoQS`, `2026-12-30T11:01:30Z` — **PASS_WITH_FINDINGS**: 9/9 targeted, 851/851 full suite, exact-head PR CI `52734834187`/`52734834128` SUCCESS, real proxy reproduction matches structure (0 genuine `SIGNAL_READY`); F-01 MEDIUM (branch 1 commit behind develop with stale W1 fixture → raw push run `52734826651` failed `ict-quant-risk-ledger-proof.mjs`; resolved by merging current `develop` and rerunning exact-head checks), F-02 MEDIUM (live proxy limits require BOS code+allowlist change), F-03 LOW (live snapshot drift), F-04 LOW (concurrent worktree edits — now committed here).
- **QA Gate:** code/safety PASS_WITH_FINDINGS; **production promotion / deployment NOT authorized; Paper Trading BLOCKED.**

## 10. DB/Runtime Evidence (READ-ONLY, no production mutation)
Audit `52717854476`: 75 research evaluations / 75 distinct provenance (0 changes by this task), 0 `quant_ict_quant_decisions`, 0 paper fills, runtime controls worker=true / paused=false / kill_switch=false / stage=1 / budget=0 / concurrency=1, pg_cron `* * * * *`. **No production deploy performed** — fix is committed to GitHub branch/PR only; live dead-letter recovery requires BOS-authorized Edge Function deployment of `nexus-agent-runtime`.

## 11. Remaining Blockers
1. **No genuine signal at unchanged 0,65/0,60** (strategy/alpha weakness across 9 tracks + RCC-1; dominant `DIRECTION_NOT_CONFIRMED` / `RISK_FILTER_REJECTED`).
2. **Universe/W1 live limits (require BOS-approved code + proxy change/deploy):** `/fapi/v1/ticker/24hr` without symbol returns HTTP 400 `INVALID_QUANT_BINANCE_SYMBOL` AND `futuresUrl` forces `symbol=BTCUSDT` while the worker passes `symbol=BTCUSDT` → universe rotation stuck at 1 candidate until both helper/worker code and proxy allowlist are changed; `klines?interval=1w` rejected `INVALID_QUANT_BINANCE_INTERVAL` (HTTP 400) → live W1 scan blocked by proxy config.
3. **Production Edge deploy not authorized** → current live worker still runs old hardcoded-host code until BOS approves deployment.
4. Pre-existing flaky live-market-dependent CI proof (`ict-quant-risk-ledger-proof.mjs`).

## 12. Next Action (single most important)
**BOS decision to authorize deployment of the fixed `nexus-agent-runtime` (PR #511) AND proxy allowlist changes for parameterless `ticker/24hr` + `1w` klines**, so fresh multi-symbol ICT→Quant cycles can run; then re-measure real gate outcomes under unchanged 0,65/0,60. Do not lower thresholds or claim CLOSED until a genuine signal passes and independent E2E is proven.
