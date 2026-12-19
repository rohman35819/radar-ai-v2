# Production activation — ICT→Quant ledger bridge and bridge Edge Functions — 19 Dec 2026

BOS authorized production migration and Edge deploy only. Worker/scheduler, trading flags, orders, withdrawals, thresholds, Kill Switch, Autonomy Stage, permissions and secrets were NOT activated or changed. Rp0.

## Source and exact commits

- Deployment source: branch `deploy/ledger-bridge-20261219`, final head `7018b6af59c6c35178782f8674d337669074c0b1`, pinned develop ancestor `79dcd8609b6ed32313b34cc68d63407099d34aac`.
- Owner workflow PR #461 merged develop `79dcd8609b6ed32313b34cc68d63407099d34aac`.
- Migration checksums verified on exact head: 0021 `ab9c3f0f…c770`, 0022 `0114d607…aa4`, 0023 `9dcb6ce2…c56a`, rollback `92db6e18…c30`.

## Production migration — SUCCESS

Project: `radar-nexus-core` (production). Applied in pinned order 0021 → 0022 → 0023 with `ON_ERROR_STOP` equivalent.

- First application run `50436538564`, apply job `155622596087`: logged `Applying 20261209_0021…`, `Applying 20261214_0022…`, `Applying 20261216_0023…`; `LEDGER_BRIDGE_VERIFY_OK`; `runtime_controls_unchanged=true`.
- Later idempotent runs (final `50438584831`, apply job `155629273479`) detected the ledger already present, skipped re-application, re-ran verification, and kept `runtime_controls_unchanged=true`. No duplicate row was created.
- Migration 0023 rollback exists and was previously tested on disposable PostgreSQL; it was NOT applied in production.

## Edge Functions — DEPLOYED and ACTIVE

From final run `50438584831`, deploy job `155629489681`:

| Function | Status | verify_jwt | updated_at |
|---|---|---|---|
| `nexus-agent-runtime` | ACTIVE | true | 1797651151908 |
| `nexus-quant-agent` | ACTIVE | true | 1797651154343 |

Both were type-checked before deploy, deployed via Supabase CLI, and verified through the Management API. No order/withdrawal path or hardcoded proxy host in `nexus-quant-agent`; paper data paths in agent-runtime use env-configured allowlisted source.

## Production verification — PASS

Final run `50438584831`, verification job `155629726171`, single-row evidence:

| Field | Value |
|---|---|
| `ledger_rls_enabled` / `ledger_rls_forced` | true / true |
| `anon_table_read`, `auth_table_read`, `service_table_read` | false / false / false |
| `service_decision_exec`, `anon_decision_exec` | true / false |
| `service_enqueue_exec`, `anon_enqueue_exec` | true / false |
| `ledger_rows` | 0 (no fabricated decision) |
| `worker_enabled`, `paused`, `kill_switch` | true, false, false |
| `autonomy_stage`, `daily_budget_usd` | 1, 0.0000 |
| `paper_worker_enabled` column | absent (PR #433 migration not deployed) |

Owner isolation is enforced at SQL level: the report RPC is authenticated-scoped and the ledger has no direct table reads for any role.

## NEXUS / Dashboard read path

`nexus-chat` action `paper_learning_report` and the existing platform-status/scanner read actions remain the owner-authenticated read paths; the deployed functions are ACTIVE with JWT verification. No new anonymous endpoint was exposed.

## Real Quant signal through the bridge

- Production `nexus.quant_ict_scan_results`: **22,854** rows; recent actual `SIGNAL_READY` rows at closed candle `2026-12-19 03:14:59+00`: `ZROUSDT M15` and `OPUSDT M15` (confluence 65, BULLISH). These are real scanner outputs, not fixtures.
- Bridge tasks: **0**; decisions: **0**; ACCEPTED: **0**; REJECTED: **0**. The enqueue RPC/worker was not activated (explicitly forbidden), so no decision row was produced. This is expected and is the remaining gated step.
- Fresh local gate evidence (25 combos, real public futures data, 19 Dec): 0 `SIGNAL_READY`; 24 `DIRECTION_NOT_CONFIRMED` and 24 `RISK_FILTER_REJECTED` (one transient data fetch had no result). Depth probe still `limit=50 → HTTP 200`, `limit=100 → HTTP 400` on the Hostless build.
- Fail-closed E2E proof remains `NO_REAL_SIGNAL_FIXTURE`.

## Residual blockers

1. **Proxy depth=100 still rejected by the deployed Hostless build.** The code fix is merged to develop (PR #449) but main is 486 commits behind and the Hostless build has not been redeployed. No Hostless deploy credential is available to this agent; BOS/Hostless access is required to redeploy the audited proxy source.
2. **No ACCEPTED decision.** Requires activation of the already-tested enqueue/worker path, which BOS explicitly forbade in this order, plus a genuine Quant pass at unchanged 0.65/0.60 gates.

Paper Trading status remains **BLOCKED**, not CLOSED. No order, testnet order, withdrawal, private account access, threshold/control/permission change, worker/scheduler activation, or paid spend occurred.
