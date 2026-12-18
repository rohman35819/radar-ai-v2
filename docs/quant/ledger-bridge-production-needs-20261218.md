# BOS-gated plan — ICT→Quant→Risk→Proposal ledger bridge in production — 18 December 2026

NOT EXECUTED. Requires explicit BOS approval of exact commit, migrations and Edge deploys.

## Why needed

Paper Trading cannot produce a position from a genuine signal unless the production database can store a real `ACCEPTED` decision. In this environment the ledger bridge is absent: `main` now contains the bridge code (PR #438, merge `55d2af78a62afd34bed2fed6ab377738d0e4f2aa`) but the production Supabase project has not been migrated or deployed. The current Quant output is `NO_SIGNAL` at unchanged 0.65/0.60 gates, so deploying the bridge alone will not create a trade; it is a prerequisite for recording a future genuine decision.

## Exact source and migrations

| Item | Value |
|---|---|
| Source branch | `develop` (exact SHA to be approved at execution) |
| Bridge code | PR #393 `70155d0be3f73e51a7387e54a9b7a7222f19b445`; PR #434 `af09c54f95f5bd8d99070f3c26bdc8610f2b4614`; PR #438 `55d2af78a62afd34bed2fed6ab377738d0e4f2aa` |
| 0021 | `supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql` SHA-256 `ab9c3f0f3d7441512b85f7e037999f1c18dc1b3bbe10f1787d6c4dc24a61c770` |
| 0022 | `supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql` SHA-256 `0114d607bc80cdbc225d2ca7dac9b13829e5da55afdc7c19c806ab1e31ce3aa4` |
| 0023 | `supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql` SHA-256 `9dcb6ce2432ba9054b240281d9dd327639f88c8540532e6f56efe6991995c56a` |
| Rollback 0023 | `supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger_rollback.sql` |

Apply in order 0021 → 0022 → 0023 only. Do not reorder. Do not touch production secrets, runtime controls, capabilities, thresholds, Kill Switch or Autonomy Stage.

## Schema / permission impact

- Adds private `nexus.quant_ict_quant_decisions` with RLS enabled+forced, all direct table access revoked, two service-role-only RPCs (`nexus_enqueue_due_ict_quant_tasks`, `nexus_record_ict_quant_decision`).
- Adds columns `notional_usd`, `quantity`, `risk_snapshot` and stricter fail-closed validation to the decision RPC (same signature).
- Foreign keys to ICT scan results and tasks with `ON DELETE RESTRICT`; idempotency key plus candle unique index; audit events written explicitly.
- No new privilege for anon/authenticated; no order/withdrawal path.

## Edge Functions to deploy from the same commit

`nexus-agent-runtime` and `nexus-quant-agent`, preserving `verify_jwt=true`. Quant Agent must keep env `RADAR_BINANCE_FUTURES_BASE` / `RADAR_BINANCE_FUTURES_MODE` as already configured by BOS. Paper worker flag stays OFF; `paper_trade=false`, `execute_trade=false`, `withdraw=false`.

## Preflight / post-verification

Read-only preflight: confirm migrations/RPCs absent, runtime controls unchanged (`enabled=true`, `paused=false`, `kill_switch=false`, `autonomy_stage=1`, `concurrency=1`, `daily_budget_usd=0`), Division 04 manifest unchanged. Post: verify table/columns/functions/grants, then let one fresh ICT `SIGNAL_READY` produce a genuine decision; check decision `decision_status`, `reason_codes`, size fields and provenance. If no genuine signal, report `NO_VALIDATED_PROPOSAL`; do not fabricate.

## Risks and stop conditions

Risks: partial migration application, function-signature drift, RLS/grant mistake, stale deployed runtime, a future decision with invalid provenance. Stop if any hash mismatches, any privilege widens, any control/capability changes, or any decision appears without a linked real ICT result and Quant task.

## Rollback

- 0023: run the provided rollback SQL (restores 0021 decision RPC, drops the three columns) — tested on disposable PostgreSQL: rollback → 0021 smoke → re-apply 0023 → proof, all PASS.
- Full chain: restore the BOS-approved pre-migration `pg_dump -Fc` backup with a DBA; do not ad-hoc drop the ledger with rows.
- Edge: redeploy the previously recorded function versions and verify JWT/control flags unchanged.

## Current necessity

A ledger bridge is required to persist a genuine `ACCEPTED` decision, but it is **not sufficient** for Paper Trading closure: the unchanged 0.65/0.60 gates currently produce `NO_SIGNAL` on all 25 real-data combinations (`docs/quant/paper-trading-gate-investigation-20261218.md`). No strategy or threshold change is proposed here.
