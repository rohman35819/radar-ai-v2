# Divisi 06 — Justification for Additive Migrations 0025 & 0026 (NOT APPLIED TO PRODUCTION)

> Issue #243 / PR #491 / 25 December 2026. Both migrations exist only in the
> repository and are applied exclusively in disposable CI/local PostgreSQL.
> **Neither has been applied to `radar-nexus-core`; no production deployment
> approval is implied.**

## 1. Question: are 0025 and 0026 actually necessary?

Yes — both close concrete, evidence-backed gaps in the canonical `nexus` queue
contract required by #20, #243 and #339. Neither creates a second queue.

| Migration | Evidence of missing capability | Why additive SQL is the correct fix | Risk if applied prematurely |
|---|---|---|---|
| `20261223_0025_nexus_task_cancellation.sql` | `nexus.tasks.status` check in `20261127_0001` allows `'cancelled'`, but `git grep` across all canonical `nexus` migrations on `main` and `develop` shows **zero RPCs transitioning any task to `cancelled`**. Kill Switch/pause only stop new claims/starts; an already-running lease could not be cancelled via an authorization-checked RPC. #20 requires cancellation; #339 requires Kill Switch to revoke active leases. | Adds service-role-only `public.nexus_cancel_task(uuid,text,text,bigint)` with optional fencing, sanitized reason, `task.cancel` append-only audit, and operator safety (works under Kill Switch). No table/RLS/grant change. | Redefines only one new function; production must first be verified for parity and receive explicit BOS approval before apply. |
| `20261225_0026_nexus_dependency_gate.sql` | `nexus.task_dependencies` is created in `20261127_0001`, but `git grep` across `main` and `develop` shows **no claim-time enforcement** of `depends_on_task_id` terminal status and **no multi-hop cycle prevention** (only `task_id <> depends_on_task_id`). #20 requires dependency graph enforcement; #339 requires ordered checkpoint continuation. | Redefines canonical `nexus_claim_task(text,integer)` from `20261204_0008` adding `not exists (... dep.status<>'succeeded')` and adds `nexus.prevent_dependency_cycles()` trigger (23514). Reuses existing table; no new schema. | **Redefines an existing production RPC.** If applied without first verifying deployed `nexus_claim_task` version (0008 vs 0009/develop) and obtaining BOS approval, it could overwrite a newer deployed claim implementation. Therefore disposable-only until parity verified. |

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
