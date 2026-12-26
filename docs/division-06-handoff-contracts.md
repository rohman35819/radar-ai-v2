# Divisi 06 — Integration Contracts for #20, #244, #339 (design only, NOT active)

> Date: 23 December 2026. These are **contracts for future integration**, not
> claims that Divisi 07 memory, persistent cross-worker handoff or Director
> orchestration are implemented/active in production.

## 1. Canonical queue contract (Divisi 06, active schema `nexus`)

- Durable task record: `nexus.tasks(id, task_type, requested_by, assigned_agent_id,
  status, priority, autonomy_stage, input_ref, output_ref, idempotency_key,
  attempt_count, max_attempts, available_at, deadline_at, lease_owner,
  lease_expires_at, fencing_token, created_at, updated_at)`.
- State machine: `queued → claimed → running → succeeded|failed|cancelled|dead_letter`;
  `failed` with attempts left → `queued` with bounded exponential backoff.
- Every claim increments `fencing_token` and `attempt_count`; every state change
  emits append-only `nexus.audit_events`.
- `nexus.task_effects(task_id PK, effect_type, result_ref)` gives exactly-once
  side effects across retries for `knowledge.ingest`.
- `public.nexus_cancel_task` (additive 0025, disposable CI only) enables safe
  operator cancellation with optional fencing and sanitized reason audit.

## 2. Contract with Issue #339 — persistent cross-worker handoff (future)

For a future handoff checkpoint to be safe on the canonical queue:
1. Checkpoint MUST be stored as a bounded JSON/text reference in `nexus.tasks.input_ref`
   or `output_ref` plus an idempotent effect row in `nexus.task_effects`; never as
   an unstructured chat transcript or secret.
2. Required checkpoint fields: `goal`, `acceptance_criteria`, `branch`, exact
   `commit_sha`, changed paths, tests run/outcomes, ordered remaining steps,
   one bounded `next_action`, blockers/required approval, and `context_sha`.
3. Next worker claims with `nexus_claim_task`, verifies `fencing_token`,
   `lease_expires_at` and `context_sha` BEFORE resuming; stale checkpoint or
   stale commit hash fails closed and revalidates instead of blind continuation.
4. Each hop must be idempotent (`unique(requested_by, idempotency_key)` +
   `task_effects`), bounded by `max_attempts`/`deadline_at`, concurrency 1 for
   pilot, and stop immediately on Kill Switch/pause.
5. `nexus.tasks` currently has **no checkpoint column** and no handoff RPC;
   #339 remains design/protocol until a separately reviewed migration and
   worker implementation are approved.

## 3. Contract with Issue #244 — Knowledge & Memory (Divisi 07, future)

- Knowledge proposals: `nexus_ingest_knowledge_task` writes one
  `proposed` document per task ID atomically with `nexus.task_effects`;
  approval is a separate operator action (`nexus.approve` path removed from the
  worker allowlist in PR #175).
- Memory: `nexus.memory_records` is owner-scoped, provenance-first and
  `approval_status='approved'` for retrieval; worker Stage 0 must not write
  memory or knowledge.
- Retrieval authorization applies before ranking; no cross-owner leakage;
  `nexus_owner_scoped_platform_overview` keeps owner scoping intact.
- Divisi 07 retrieval QA fixtures (#244) remain a separate workstream.

## 4. Contract with Issue #20 — Director-to-Division orchestration (future)

- Director intake → plan/dependency graph → policy check → division task queue →
  division worker → evidence/artifacts → quality gate → Director integration.
- Dependencies: `nexus.task_dependencies` existed but was not enforced until
  additive migration `20261225_0026_nexus_dependency_gate.sql` (PR #491,
  disposable CI only): `nexus_claim_task` now requires every
  `depends_on_task_id` to have status `succeeded`, and
  `nexus.prevent_dependency_cycles()` rejects multi-hop cycles (23514). This
  migration is **not applied to production**; production enforcement awaits
  BOS approval.
- Approval: production deploy, secret/permission, destructive data, paid spend
  and financial actions remain outside worker authority; no auto-merge/deploy.
- `public.nexus_orchestrate` / `nexus_orchestrate_multi` are NOT present in
  production (21 Dec baseline); do not build against them.

## 5. Explicit non-claims

Divisi 06 Stage 0 proof is disposable-only. Divisi 07 memory/handoff, Director
multi-division orchestration, and three consecutive observed production cycles
are **not** active or verified.
