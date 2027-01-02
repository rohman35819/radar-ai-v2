# BOS Decision Brief — Quant Runtime Reconciliation & `quant_agent_execution_failed` (2 January 2027)

**Status: PREPARED ONLY — NOT DEPLOYED, NOT MERGED, NO PRODUCTION CHANGE.** Rp0; `paper_trade=false`, `execute_trade=false`, `withdraw=false`; Quant Gate `0.65/0.60`, strategy, Kill Switch, Autonomy Stage, RLS/permissions, secrets unchanged; 0 order.

## Decision requested
Choose one path for the deployed Edge Functions `nexus-agent-runtime` and `nexus-quant-agent` (currently `dd1b55f` source shape):

| Option | Description | Compatibility risk | Effect on `quant_agent_execution_failed` | Verdict |
|---|---|---|---|---|
| **A (RECOMMENDED)** | Deploy **reconciled source** `fix/prod-runtime-quant-retry-20270102` `56887299` (PR #526) to `nexus-agent-runtime` + `nexus-quant-agent`, pinned, checksum-verified, with `RADAR_BINANCE_FUTURES_BASE`/`MODE` unchanged | **LOW** — exact deployed base `dd1b55f`; all 9 task types, 25 RPCs, 4 modules, 300 candles, history CAS, W1, benchmark self-exclusion preserved (E7 / PROD-05) | Removes retry/timeout mismatch (~37s vs 25s), caps 429 backoff to 3s, preserves `quant_agent_execution_failed:<CODE>` in audit, fixes Division 04 lease omission | **Technical preparation complete; awaits explicit BOS deploy approval** |
| **B** | Keep current production source (`dd1b55f`) unchanged | **ZERO deploy risk**, but known reliability defect remains | 25s abort vs ~37s downstream retry budget and generic error label persist; transient public-proxy bursts can still dead-letter `quant.analyze` | Safe to defer only if BOS accepts residual dead-letters |
| **C (REJECT — DO NOT DEPLOY)** | Deploy `main`-based PR #525 `00e3c97e` directly over production | **CRITICAL / DATA-LOSS OF FUNCTIONALITY** — removes 6 task types and 15 RPC call sites: `quant.universe_scan`, `paper.cycle`, `paper.monitor`, `division.audit`, `division.research`, `orchestration.handoff`, `division-executors.mjs`, `task-evaluation.mjs`, paper modules, formula history CAS, W1 (`nexus-quant-agent` 250 candles breaks Batch42) | Fixes error propagation only on a reduced runtime | **Explicitly rejected by parity audit E7** |

## Evidence supporting Option A
- Root cause (E1, E8): transient public-proxy 429/502/timeout bursts vs 25s worker timeout and discarded upstream reason codes → 54 generic worker.tick failures, 14 `quant.analyze` dead_letters (last 31 Dec 11:45Z / 05:29Z), 0 new since, 1109 successes/48h. Transient rollout `task_type_not_allowed` is separate and already absent.
- Exact-head CI green: PR #525 `00e3c97e` (`53248736861`, `53248736880`, `53248736876`) 315/0/3 `test`, 316/0/2 `proof`; PR #526 `24e145e` → `56887299` (`53250489956`, `53250489843`) 874/0/4 + 9 signal-contract + 12/2 proxy contract, `deno check` on all 4 Edge functions, Gitleaks/Trivy PASS.
- Real public proof (E5, E6): `quant.analyze` BTC M5 succeeds mechanically; `NO_SIGNAL` at unchanged 0.65/0.60; 0 virtual plans/fills/decisions. Mechanical virtual ledger + ICT proposal proof PASS off-production with 0 orders.
- Genuine signal status (E2): 0 `quant_analyze_gate_pass_7d`; max observed real composite score `0.43623 < 0.65` across 1081 recent evaluations; universe scan 491/491 `DIRECTION_NOT_CONFIRMED`, 488 risk, 458 stale, 369 liquidity; 1372 ICT `SIGNAL_READY` rows but **0** `quant_ict_quant_decisions`. This is absence of alpha at the unchanged threshold, not an execution bug. 75 distinct NO-GO research evaluations corroborate.

## Specific causes of 0 `ACCEPTED` and non-strategy remediation steps
1. **Direction gate absent:** real composite scores never reach 0.65 (max 0.43623). No code/threshold change may manufacture a signal. Remediation: **separate BOS-authorized strategy/alpha research track only**; none proposed here.
2. **Risk/stale/liquidity rejection:** 488/458/369 universe candidates rejected by existing data-quality/risk gates. Non-strategy hygiene candidate: skip stale bars and filter non-ASCII/malformed symbol strings before public proxy calls (26 `ERROR` rows from invalid symbols such as `币安人生USDT`); **requires separate BOS-approved scope**, not included here.
3. **ICT→Quant bridge not flowing:** 1372 ICT `SIGNAL_READY` rows, 0 `quant_ict_quant_decisions`. Remediation: controlled non-production verification of `ict_result_id` task input and `nexus_record_ict_quant_decision` (already proven mechanically by `scripts/ict-quant-risk-ledger-proof.mjs`) before any production bridge activation.
4. **Warm-up:** 42 `WARMUP_REQUIRED` evaluations are expected for new symbol/timeframe/engine-version history combinations; resolved by persisted closed-bar history after 20 bars.

## Risks & rollback
- **Deploy risk Option A:** source-only redeploy of two Edge Functions; no migration, no secret, no permission. Rollback = redeploy exact previous `dd1b55f` sources (`nexus-agent-runtime` `18400845...`, `nexus-quant-agent` `0e33f96c...`) via BOS-authorized deploy workflow; no DB state to reverse.
- **Non-deploy risk Option B:** residual dead-letter bursts continue on transient proxy rate limits; audit lacks upstream reason code.
- **Unresolved independent gates:** Divisi 01 Security PASS and Divisi 05 QA PASS are **BLOCKED** (no independent reviewer identity; see `docs/quant/div01-div05-independent-review-pack-20270102.md`). No merge, no Hostless build claim, no LIVE claim.
- **Source drift caveat:** production `nexus-chat` v36 uses NEURALESE N1 encoding while `dd1b55f` runtime has no N1 decoder; verify deployed chat source before submitting any N1 task (disclosed in E7 §6.1; not modified).

## Required BOS approvals (exact scope)
1. Approve or decline **Option A** deploy of pinned `56887299` sources to `nexus-agent-runtime` and `nexus-quant-agent` only.
2. Appoint/perform independent Divisi 01 and Divisi 05 verification against the review pack, if required.
3. Separately decide whether to authorize any strategy/threshold or universe-hygiene track (none executed here).
4. Do **not** enable paper worker, Testnet/live orders, or withdrawals; no virtual-position production E2E until a genuine `ACCEPTED` signal exists at unchanged 0.65/0.60.

## Honest status
**ENGINE FIXED — SIGNAL VALIDATION BLOCKED.** Technical preparation complete; no CLOSED claim while independent review and BOS deploy decision remain outstanding.
