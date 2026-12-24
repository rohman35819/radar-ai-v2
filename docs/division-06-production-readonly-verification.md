# Divisi 06 — Production Read-Only Verification Procedure (Operator-Run, NOT EXECUTED)

> Issue #243 / PR #491 / 24 December 2026. This procedure is for an **authorized
> operator** with legitimate read-only Supabase Management / SQL access.
> **BOS must NOT send any secret, token, service-role key or password via chat.**
> This agent has NOT executed any of these production checks (no authorized
> read-only credentials available in this session); no production result is claimed.

## 1. Preconditions (all required)

1. BOS-granted read-only scope covering: Edge Function metadata/source,
   `cron.job`, and read-only SQL on `nexus.runtime_controls`, `nexus.tasks`,
   `nexus.audit_events`, `nexus.worker_tokens` (metadata columns only).
2. No secret values read, copied, logged or pasted into chat, Git or documents.
3. All queries run inside a `BEGIN; ... ROLLBACK;` read-only transaction or via
   read-only role; no `INSERT`/`UPDATE`/`DELETE`/DDL/grant/RLS/control mutation.
4. Record exact UTC timestamps and operator identity in Issue #243.

## 2. Deployed function versions & source parity

| Step | Action (operator) | Expected / evidence |
|---|---|---|
| 2.1 | Supabase Dashboard → Edge Functions: record active version, `verify_jwt`, bundle SHA-256 for `nexus-scheduled-worker` and `nexus-agent-runtime` | v15 and v30 per 8/21 Dec baseline; `verify_jwt=false` custom-token for scheduled-worker, `verify_jwt=true` for agent-runtime |
| 2.2 | Export deployed source of both functions via authorized read-only Management API; compute `sha256sum`; diff against `supabase/functions/nexus-scheduled-worker/index.ts` (PR #491 canonical `76189bcd`) and `main` `supabase/functions/nexus-agent-runtime/index.ts` | Fill `docs/division-06-source-parity-matrix.md` columns: IDENTIK / BERBEDA / TIDAK DAPAT DIVERIFIKASI; record digests (no secrets) |
| 2.3 | If v15 differs functionally from canonical transport | STOP; open narrow reconciliaton PR, obtain Divisi 01 + Divisi 05 + BOS approval before any deploy |

## 3. Queue, runtime controls, cron and audit (read-only SQL)

```sql
-- 3.1 Runtime controls (expect no drift: autonomy_stage, kill_switch,
--     worker_enabled, paused, max_concurrency=1, daily_budget_usd=0)
select * from nexus.runtime_controls where id = true;

-- 3.2 Cron schedule (expect nexus-edge-worker-tick, '* * * * *', active)
select jobid, jobname, schedule, active, command
from cron.job where jobname = 'nexus-edge-worker-tick';

-- 3.3 Queue snapshot (no lost/orphan tasks)
select status, task_type, count(*), min(created_at), max(updated_at)
from nexus.tasks group by status, task_type order by status, task_type;

-- 3.4 Active leases (concurrency <= 1)
select id, task_type, status, lease_owner, fencing_token, lease_expires_at
from nexus.tasks where status in ('claimed','running')
  and lease_expires_at > clock_timestamp();

-- 3.5 Recent audit chain (metadata only; no secret values)
select created_at, action, outcome, entity_id, actor_id
from nexus.audit_events
where action in ('task.claim','task.start','task.heartbeat','task.finish',
                 'worker.tick','task.lease_expired','task.finish.denied',
                 'task.cancel','runtime_controls.update','worker_token.rotate')
order by created_at desc limit 50;

-- 3.6 Worker token registry metadata ONLY (never plaintext token)
select enabled, created_by, created_at, updated_at,
       left(token_hash, 8) as hash_prefix
from nexus.worker_tokens where id = true;
```

## 4. No-change / no-side-effect assertion

- **Disposable validation performed (25 Dec 2026, PostgreSQL 18.7, canonical
  `nexus` 0001..0008 + 0011 applied):** queries §3.1, §3.3, §3.4, §3.5 and §3.6
  executed cleanly with **zero writes** (before=after: `tasks=0`,
  `audit_events=1`, `runtime_controls=1`). Query §3.2 failed as expected with
  `ERROR: relation "cron.job" does not exist` because plain disposable
  PostgreSQL lacks `pg_cron`; on `radar-nexus-core` `pg_cron` is installed
  (canonical migration `20261204_0007` guards on `pg_extension 'pg_cron'`).
  Therefore §3.2 is **production/operator-only**; the other five queries are
  syntax- and schema-validated.
- Compare §3.1 and §3.2 against the pre-verification baseline in Issue #243 and
  `docs/division-06-stage0-pilot-runbook.md` §6. Any difference must be reported
  as **CONFIG_DRIFT**; do not auto-correct.
- Confirm zero writes occurred during verification (read-only transaction, no
  task state change, no new audit events beyond normal cron ticks).
- Confirm no trading, paper trading, order, withdrawal or private Binance access
  event in audit for the verification window.

## 5. Outcome template (fill ONLY from observed operator evidence)

| Check | Result | Evidence (digest / timestamp / ID) |
|---|---|---|
| Deployed `nexus-scheduled-worker` version & parity | NOT EXECUTED | — |
| Deployed `nexus-agent-runtime` version & parity | NOT EXECUTED | — |
| `runtime_controls` snapshot | NOT EXECUTED | — |
| `cron.job` snapshot | NOT EXECUTED | — |
| Queue & active leases | NOT EXECUTED | — |
| Audit chain | NOT EXECUTED | — |
| No config change / no side effect | NOT EXECUTED | — |

Status while unfilled: **BLOCKED — operator read-only access not available.**
