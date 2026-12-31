# Divisi 06 — Justification for Additive Migrations 0025–0028 (NOT APPLIED TO PRODUCTION)

> Issue #243 / PR #491 / 25–31 December 2026. All four migrations exist only in
> the repository and are applied exclusively in disposable CI/local PostgreSQL.
> **None has been applied to `radar-nexus-core`; no production deployment
> approval is implied.** Updated after independent Divisi 01 security review
> finding HIGH-2 (overwrite-risk analysis for 0027/0028).

## 1. Are 0025–0028 actually necessary?

Yes — each closes a concrete, evidence-backed gap in the canonical `nexus`
queue/monitoring contract required by #20, #243, #339 and Hambatan 9. None
creates a second queue or new table.

| Migration | Evidence of missing capability | Why additive SQL is the correct fix | Risk if applied prematurely |
|---|---|---|---|
| `20261223_0025_nexus_task_cancellation.sql` | `nexus.tasks.status` check in `20261127_0001` allows `'cancelled'`, but `git grep` across all canonical `nexus` migrations on `main` and `develop` shows **zero RPCs transitioning any task to `cancelled`**. Kill Switch/pause only stop new claims/starts; an already-running lease could not be cancelled via an authorization-checked RPC. #20 requires cancellation; #339 requires Kill Switch to revoke active leases. | Adds service-role-only `public.nexus_cancel_task(uuid,text,text,bigint)` with optional fencing, sanitized reason, `task.cancel` append-only audit, and operator safety (works under Kill Switch). No table/RLS/grant change. | Redefines only one new function; production must first be verified for parity and receive explicit BOS approval before apply. |
| `20261225_0026_nexus_dependency_gate.sql` | `nexus.task_dependencies` is created in `20261127_0001`, but `git grep` across `main` and `develop` shows **no claim-time enforcement** of `depends_on_task_id` terminal status and **no multi-hop cycle prevention** (only `task_id <> depends_on_task_id`). #20 requires dependency graph enforcement; #339 requires ordered checkpoint continuation. | Redefines canonical `nexus_claim_task(text,integer)` from `20261204_0008` adding `not exists (... dep.status<>'succeeded')` and adds `nexus.prevent_dependency_cycles()` trigger (23514). Reuses existing table; no new schema. | **Redefines an existing production RPC.** If applied without first verifying deployed `nexus_claim_task` version (0008 vs 0009/develop) and obtaining BOS approval, it could overwrite a newer deployed claim implementation. Therefore disposable-only until parity verified. |

### 1.1 Overwrite-risk analysis for ALL four migrations (Divisi 01 HIGH-2 remediation)

| Migration | Object redefined / added | Deployed baseline risk | Disposition |
|---|---|---|---|
| `20261223_0025` | New function `public.nexus_cancel_task` | No overwrite of existing RPC; new service-role-only function | Disposable-only until parity + BOS approval |
| `20261225_0026` | Redefines `public.nexus_claim_task(text,integer)` (canonical 0008 + dependency predicate) + trigger `task_dependencies_no_cycle` | **HIGH if applied without parity check**: could overwrite a newer deployed claim implementation (0008 vs 0009/develop) | Disposable-only; compare deployed function definition first |
| `20261226_0027` | Redefines `public.nexus_enqueue_task(text,text,text,text,smallint)` (canonical 0018 + `task.enqueue` audit) and `public.nexus_owner_scoped_platform_overview(text)` (0011 + owner-scoped audit/failure summary/monitoring) | **HIGH if applied without parity check**: two existing production RPCs could be overwritten by older canonical bodies, dropping any deployed-only action handlers (cf. AGENTS "Reconcile deployed Edge Function source with repository source") | Disposable-only; fetch deployed RPC definitions via authorized read-only operator and diff before any apply |
| `20261227_0028` | Adds `nexus.reject_audit_event_mutation()` + trigger `audit_events_append_only` | Adds a new row-level `UPDATE`/`DELETE` guard on `nexus.audit_events`; no existing RPC redefined, but any production workflow that intentionally rewrites audit rows would fail with `55000` | Disposable-only; audit-write inventory + parity verification + BOS approval required before apply |

**All four remain DISPOSABLE-CI ONLY.** No production migration has been applied or authorized.

## 2. Why they are not deployed/active now

- `docs/division-06-source-parity-matrix.md` classifies deployed `nexus-agent-runtime` v30 and `nexus-scheduled-worker` v15 byte-level parity as **TIDAK DAPAT DIVERIFIKASI** without authorized read-only Supabase Management access.
- Applying 0026 in particular would replace `public.nexus_claim_task` in production; that is a production migration + runtime behavior change requiring explicit BOS approval, source parity verification, Divisi 01 PASS and Divisi 05 PASS.
- Stage 0 pilot tasks have **no dependencies** and do not require cancellation during a healthy run; therefore neither migration is a prerequisite to observe three read-only healthcheck cycles, though they are prerequisites for full #20/#339 orchestration and stop/rollback ergonomics.

## 3. Verification already completed (disposable only)

- `20261223_0025_nexus_task_cancellation_smoke.sql`: queued/claimed/running cancellation, duplicate cancel false, stale fence rejection, `task.cancel` audit with `previous_status`, sanitized reason, bounded error/output, idempotency conflict `P0001`, Kill Switch cancellation, least-privilege grants.
- `20261225_0026_nexus_dependency_gate_smoke.sql`: child blocked while parent queued/claimed/dead-lettered, child released after parent succeeded, cycle A→B→A rejected `23514`, fail-closed restore.
- Disposable runner: `scripts/nexus-stage0-proof.sh` **PASS 8 steps** including both migrations; exact-head CI on `e4c753b`: all checks SUCCESS.

## 4. Decision

**KEEP both migrations in PR #491 as disposable-only CI/test artifacts. DO NOT apply to production.** Revisit application only after: authorized read-only parity verification → Divisi 01 PASS → Divisi 05 PASS → explicit BOS approval naming 0025 and/or 0026, with `docs/division-06-scheduled-worker-source-drift.md` §4 backup/rollback procedure.
