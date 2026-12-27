# Divisi 06 — Dashboard / NEXUS Production Consistency Procedure (NOT VERIFIED)

> Exact baseline: `401e76fdd2ddab943f081c3e1bf82013fcf198c1` (PR #491).
> For authorized BOS operator with read-only access. **NOT EXECUTED** in this
> session; no simulated data is used as production evidence.

## 1. Data sources to compare

| Displayed element | Authoritative production source (read-only) |
|---|---|
| Worker / scheduler status | `nexus.runtime_controls` + `nexus.audit_events` `worker.tick` (`monitoring.worker_observed`, `worker_activity=OBSERVED_IN_AUDIT\|NOT_OBSERVED_IN_AUDIT` from `nexus_owner_scoped_platform_overview`) + `cron.job` |
| Queue counts | `nexus.tasks` grouped by status (`queued`, `claimed`, `running`, `succeeded`, `failed`, `cancelled`, `dead_letter`), retried `queued` with `attempt_count>0` |
| Failed / dead-letter tasks | `nexus.tasks.output_ref` surfaced as bounded `error_ref` and `failure_summary`/`recent_errors` in owner-scoped overview |
| Audit history | `nexus.audit_events` for `task.enqueue/claim/start/heartbeat/finish/lease_expired/deadline_expired/finish.denied/cancel/worker.tick` scoped to owner tasks |
| Persistence after new NEXUS session | `public.nexus.js` `showChat()` → `loadConversations()` + `loadHistory(saved)` from Supabase DB (no static worker/scheduler active claim) |

## 2. Operator comparison steps (read-only)

1. Obtain read-only Management/DB access via `docs/division-06-supabase-readonly-access-procedure.md`; run the 10 checks in `docs/division-06-hambatan9-operator-execution-pack.md` first.
2. Execute the read-only SQL from the execution pack (rows 6–9) and record exact counts, `last_audit_at` and `monitoring.worker_observed`.
3. Open NEXUS in an authenticated BOS session; open a **brand-new session** and observe the status response and history load.
4. Compare UI text against DB evidence:
   - Worker/scheduler must be reported `NOT_OBSERVED_IN_AUDIT` when no recent successful `worker.tick` exists, **even if `worker_enabled=true`**.
   - Queue/failed/dead-letter counts must match owner-scope DB counts and must not be presented as platform-wide totals.
   - `recent_errors` / audit history must be readable back in the new session and match owner-task-scoped audit rows.
5. Record discrepancies as `MISMATCH` with UI text, SQL output, timestamp and screenshot summary (no secrets).
6. Revoke the read-only token (execution pack row 10).

## 3. PASS / FAIL criteria

| # | Check | PASS | FAIL | timestamp_utc | Sumber bukti (SQL/UI) | Hasil |
|---|---|---|---|---|---|---|
| 1 | Worker/scheduler honesty | UI matches `monitoring.worker_activity` derived from `worker.tick`; no active claim from flags alone | Claims active worker/scheduler without audit evidence | _fill_ | _fill_ | _NOT VERIFIED_ |
| 2 | Queue / failed / dead-letter consistency | UI counts match owner-scope `nexus.tasks` breakdown | Stale/static or platform-wide mislabel | _fill_ | _fill_ | _NOT VERIFIED_ |
| 3 | Audit history readable after new session | Owner-task `audit_summary`/`recent_errors` and chat history load from DB | Missing history or cross-owner leak | _fill_ | _fill_ | _NOT VERIFIED_ |
| 4 | Zero verification side effect | Before=after `tasks`/`audit_events` counts unchanged | Unexpected writes | _fill_ | _fill_ | _NOT VERIFIED_ |

## 4. Current status

**NOT VERIFIED — production access unavailable.** Non-production coverage: `test/nexus-platform-status.test.js` (monitoring truth + owner-scoped audit summary + NEXUS DB history bootstrap), disposable SQL smoke `20261226_0027_nexus_monitoring_audit_smoke.sql`. These do **not** constitute production dashboard verification.
