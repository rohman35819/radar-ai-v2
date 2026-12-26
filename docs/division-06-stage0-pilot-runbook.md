# Divisi 06 — Stage 0 Production Pilot Package & Runbook (BOS-gated, NOT ACTIVATED)

> Issue #243 / PR #491 / 23 December 2026. This document is a **prepared pilot
> package**. No production control, schedule, secret, migration, RLS or data was
> changed. Production pilot **requires explicit BOS approval** before execution.

## 1. Important truth about "read-only"

Stage 0 is read-only **with respect to business data** (no LLM, no trading, no
order, no withdrawal, no private Binance access, no knowledge/memory writes).
It is **NOT** a zero-write operation: `enqueue`, `claim`, `start`, `heartbeat`,
`finish` and `worker.tick` write task metadata and append-only audit rows in
`nexus.tasks` and `nexus.audit_events`. Budget remains hard Rp0
(`daily_budget_usd=0`).

## 2. Scope and fixed parameters

| Parameter | Value |
|---|---|
| Autonomy stage | `0` (unchanged from 3 Dec baseline; today's production stage 1 must NOT be lowered without BOS decision) |
| Allowed task type | `system.healthcheck` with `autonomy_stage='observe'` only |
| Execution body | Deterministic read-only string `NEXUS Edge worker healthcheck OK` (no LLM, no external fetch) |
| Concurrency | `max_concurrency=1` |
| Budget | `daily_budget_usd=0` (hard Rp0) |
| Trigger | Existing `pg_cron` `nexus-edge-worker-tick` `* * * * *` (60s cadence target per #20), 1 task per tick |
| Auth | Vault `nexus_project_url` + `nexus_worker_token` (64-hex, hash-only validation via `nexus_validate_worker_token`); never logged or stored in repo |
| Idempotency | `public.nexus_enqueue_task('system.healthcheck', requester, key, '{}', priority)` → `unique(requested_by, idempotency_key)`, duplicate returns same task ID |
| Audit | `task.claim`, `task.start`, `task.heartbeat`, `task.finish`, `worker.tick` with fencing token and lease metadata |
| Stop switches | `paused=true` and/or `kill_switch=true` via `nexus_set_runtime_controls` (service-role-only); `nexus_cancel_task` for active lease cancellation |

## 3. PASS / FAIL criteria (production observation)

**PASS** requires all of:
1. Three consecutive `system.healthcheck` cycles complete with status `succeeded`, `attempt_count=1`, increasing `fencing_token` per task, and full 5-event audit chain per cycle.
2. `output_ref='NEXUS Edge worker healthcheck OK'`; no other task type claimed; no knowledge/memory/trading table writes attributable to the pilot.
3. `runtime_controls.autonomy_stage` unchanged from the approved pilot stage, `max_concurrency=1`, `daily_budget_usd=0`, `kill_switch=false`, `paused=false` during the window.
4. Zero stale-fence finalizations, zero duplicate side effects, no lost tasks.
5. Worker tick cadence observed via `worker.tick` audit; no unbounded batch or repeated claim loops.

**FAIL — stop immediately** on any of: non-healthcheck claim, budget deviation,
control drift, stale fencing acceptance, repeated `task.finish.denied`, missing
audit event, unexpected external call, or cron/worker error spike.

## 3.1 Mandatory gates BEFORE pilot (all four, no exceptions)

1. **Source parity verified:** deployed `nexus-scheduled-worker` v15 and
   `nexus-agent-runtime` v30 source/digest checked against canonical patch
   (`docs/division-06-source-parity-matrix.md`,
   `docs/division-06-production-readonly-verification.md`).
2. **Divisi 01 Security PASS** on the exact reviewed commit SHA
   (`docs/division-06-issue243-div01-security-review-pack.md`).
3. **Divisi 05 Independent QA PASS** on the exact reviewed commit SHA
   (`docs/division-06-issue243-div05-independent-qa-pack.md`).
4. **Explicit BOS approval** naming the production pilot, its 3-cycle window,
   and the operator authorized to enqueue/observe/stop.

## 3.2 Business-data boundary

- Pilot does **not read or modify business data** (no market/price/account/
  order/position/knowledge/memory reads or writes, no LLM call, no external
  HTTP fetch for plain `system.healthcheck`).
- Only permitted writes: `nexus.tasks` metadata (`status`, `attempt_count`,
  `fencing_token`, `lease_owner`, `lease_expires_at`, `available_at`,
  `output_ref`, `updated_at`) and append-only `nexus.audit_events`.
- Do not reuse an existing queued task from another owner/workstream; enqueue
  dedicated pilot tasks with a unique requester and idempotency key.
- Additive migrations `20261223_0025` (cancellation) and `20261225_0026`
  (dependency gate) are **disposable CI only** and NOT applied to production;
  Stage 0 pilot tasks have no dependencies, so pilot behavior is unchanged.

## 3.3 Per-cycle evidence template (record all three cycles)

| Cycle | Timestamp UTC | Task ID | Idempotency key | Status / attempt | fencing_token | `task.claim` event | `task.start` event | `task.heartbeat` event | `task.finish` event | `worker.tick` event | `output_ref` |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | _fill_ | _fill_ | `stage0-pilot-cycle-1` | `succeeded` / 1 | _fill_ | _fill_ | _fill_ | _fill_ | _fill_ | _fill_ | `NEXUS Edge worker healthcheck OK` |
| 2 | _fill_ | _fill_ | `stage0-pilot-cycle-2` | `succeeded` / 1 | _fill_ | _fill_ | _fill_ | _fill_ | _fill_ | _fill_ | `NEXUS Edge worker healthcheck OK` |
| 3 | _fill_ | _fill_ | `stage0-pilot-cycle-3` | `succeeded` / 1 | _fill_ | _fill_ | _fill_ | _fill_ | _fill_ | _fill_ | `NEXUS Edge worker healthcheck OK` |

## 3.4 Failure handling matrix

| Failure | Detection | Immediate action |
|---|---|---|
| Non-healthcheck task claimed / budget drift / control drift | Monitoring §4 | STOP (§5), report, no retry |
| Stale fencing acceptance or duplicate finalization | `task.finish.denied` unexpected / two finish events per ID | STOP (§5), preserve audit evidence |
| Lease expiry / crash | `task.lease_expired`, task `dead_letter` | Do NOT approve retry until root cause identified; cancel active lease if needed |
| Cron/worker HTTP 503/502 or missing `worker.tick` | Edge logs / audit gap | STOP observation, report; do not rotate secrets |
| Any trading/order/withdrawal/private Binance activity | Audit / Exchange status | P0 escalation to BOS, Kill Switch via authorized operator |
| BOS or operator stop instruction | Directive | Execute §5 immediately, report partial cycle count truthfully |

## 4. Monitoring queries (read-only, service-role only, no secrets)

- Controls: `select * from nexus.runtime_controls where id=true;`
- Pilot cycles:
  `select id, status, attempt_count, fencing_token, output_ref, created_at, updated_at from nexus.tasks where task_type='system.healthcheck' order by created_at desc limit 10;`
- Audit chain:
  `select action, outcome, entity_id, metadata, created_at from nexus.audit_events where action in ('task.claim','task.start','task.heartbeat','task.finish','worker.tick','task.lease_expired','task.finish.denied') order by created_at desc limit 50;`
- Queue health: `select status, count(*) from nexus.tasks group by status;`

## 5. Stop and rollback procedure (operator/BOS-gated)

1. Set `nexus_set_runtime_controls(false, true, true, <current_stage>, 1, 0, '<operator>', 'Stage 0 pilot stop')` — kills new claims and denies `nexus_start_task` on active claims.
2. If a task is mid-flight, cancel explicitly with `public.nexus_cancel_task(p_id, '<operator>', 'pilot stop', p_fencing_token)`.
3. Confirm no active leases: `select count(*) from nexus.tasks where status in ('claimed','running') and lease_expires_at > now();` → must be 0.
4. Verify no trading/order/withdrawal/secret/RLS change occurred. Record observed cycle count and audit evidence in Issue #243.
5. Rollback is metadata-only: restore the previously recorded `runtime_controls` tuple via `nexus_set_runtime_controls` under BOS instruction. No schema migration, grant or cron job change is part of Stage 0 pilot.

## 6. Evidence separation (do not conflate)

- **Disposable proof (achieved):** 3 consecutive `system.healthcheck` cycles
  on local PostgreSQL 18.7 with real `pg_ctl restart`, concurrency race,
  fencing, lease recovery, kill switch, cancellation and audit sanitization.
- **Historical production evidence:** `system.healthcheck`
  `6a5def18-f885-4275-846b-351dc8c40f41` succeeded via Cron on 4 Dec;
  `quant.analyze` `58adc637…` and `71786cd7…` succeeded on 4–5 Dec.
- **Three consecutive observed production Stage 0 cycles:** NOT YET DONE.
  Requires explicit BOS approval before any database-writing pilot.
