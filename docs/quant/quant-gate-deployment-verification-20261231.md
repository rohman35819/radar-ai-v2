# BOS-Authorized Deployment & LIVE Verification — Quant Gate Fix — 31 December 2026

**Status: DEPLOYED & LIVE VERIFIED (technical fixes); P0 remains BLOCKED — 0 genuine `SIGNAL_READY`/`ACCEPTED`, 0 paper fills, 0 production virtual-position E2E.**
BOS explicitly approved deployment of the QA-green package. Rp0, thresholds 0,65/0,60, strategy, risk, Kill Switch, Autonomy Stage, RLS, permissions and all safety flags unchanged; live/Testnet orders 0.

## 1. Deployments executed (push-triggered, pinned, checksum-verified)
1. **PR #517 (proxy W1 allowlist) → `main` `4acade626330229fdc9ff00aad4f16afbf354b24`**, exact-head checks `52897424775` (tests) + `52897424893` (security) SUCCESS. Hostless app deployed via BOS-authorized `deploy/hostless-w1-20261231` workflow (`52897604089`, deployment `6b35d26b117fec9c1f17aa8b`, marker `.github/hostless-w1-deploy-activation.json`).
   - **LIVE verified:** `klines?interval=1w&limit=5` HTTP **200**, forbidden `3s` HTTP **400**, depth limits 5/10/20/50/100 HTTP **200**, rollback commit `1e6402ac`.
2. **`nexus-agent-runtime` (PR #511 + #514)** deployed via BOS-authorized `deploy/nexus-agent-runtime-w1-20261231` workflow (`52898119411`), pinned develop `dd1b55f103e4a5fba8ff2716ac1c86777cdbf963`, exact file SHA256 `184008458e7dcdc3d5bb0fdd81982bc4b411992ad3e61736deaf1ed2e32c3124` verified in gate; env-configured allowlisted futures source + bounded 25-symbol rotation + W1 allowed; no hardcoded host/order/withdrawal path.
   - **LIVE verified:** `status=ACTIVE`, `verify_jwt=true`, `metadata_changed=true`, `updated_at=1798689750430` (before `1797805352471`).

## 2. Post-deploy READ-ONLY production evidence (`52898291391`, `52898467471`, `52898690928`)
- Tasks: 15.663 → **16.078** (+415 new tasks); `succeeded` 9.287 → 9.288; `dead_letter` 6.374 → 6.789; **`quant.universe_scan` succeeded 4.835 → 4.836** (first new success after deployment, task `75e69acd...` succeeded on attempt 2 after transient rollout `task_type_not_allowed`).
- ICT results: 23.804 → **23.809** (`SIGNAL_READY` 6.688 → 6.692).
- `quant_ict_quant_decisions`: **0** (0 ACCEPTED / 0 REJECTED); `paper_mvp`: 1 account / **0 plans / 0 fills**; `runtime_controls` unchanged (worker=true, paused=false, kill_switch=false, autonomy_stage=1, budget=0, concurrency=1).
- Recent audit failures (last 2h): transient `task_type_not_allowed` during rollout (resolved for task `75e69acd...`) and `quant_agent_execution_failed` on `quant.analyze` BTCUSDT M5 (`55963f8b...`, `77b2828a...`, 3 attempts → dead_letter), indicating residual downstream failures in the deployed `nexus-quant-agent` call/history path.

## 3. Root-cause status & remaining blockers
**CLOSED (technical):** hardcoded `fapi.binance.com` in worker, single-symbol universe rotation, W1 proxy interval rejection, proof fixture expiry.
**BLOCKED (P0 not CLOSED):** no genuine signal at unchanged 0,65/0,60 (9 free-public alpha tracks + RCC-1 + CS-RV-1 + BOOK-1 + SQUEEZE-1 NO-GO; multi-symbol real validation 0 `SIGNAL_READY`), residual `quant_agent_execution_failed` dead_letters in live `quant.analyze` chain, 0 `ACCEPTED`, 0 production virtual-position E2E.

## 4. Rollback
Hostless redeploy previous `1e6402ac` (deployment `6b22c5e257b4e5940aa1810d`); Edge `nexus-agent-runtime` redeploy previous source base `a0a944f`. No DB migration/permission/secret change was made in this deployment.

## 5. Next Action
Diagnose and fix the live `quant_agent_execution_failed` reason on `quant.analyze` (isolated branch, BOS-approved deploy), then re-measure genuine signals at unchanged 0,65/0,60; separate BOS decision remains for any strategy/threshold policy track. Do not claim P0 CLOSED until a genuine `ACCEPTED` and production virtual-position E2E are proven.
