# Divisi 06 — NEXUS Edge Worker & Scheduler

**Implementation branch:** `feat/nexus-edge-worker-lifecycle-scheduler-20261204`  
**Canonical path:** Supabase Cron (`pg_cron`) → `nexus-scheduled-worker` → `nexus-agent-runtime` → private `nexus.tasks` queue.

## Operating boundary

- Stage 0 is the initial operating mode: `system.healthcheck` + `observe` tasks only.
- Stage 1 may process `knowledge.ingest` only as a proposal; the worker cannot approve or publish knowledge.
- Hard controls: `worker_enabled`, `paused`, `kill_switch`, autonomy stage, one concurrent task, daily budget USD 0.
- No AI provider is required for healthchecks. No paid provider, VPS, extra service, or paid fallback is introduced.
- This worker cannot create trading orders, change exchange credentials, merge code, deploy applications, or perform withdrawals.

## Task lifecycle

1. Scheduler invokes the authenticated Edge proxy every minute using the token stored in Supabase Vault.
2. Proxy validates the 64-character worker token against the private SHA-256 hash registry; it then calls the JWT-protected runtime using the service-role key held only in Edge Function secrets.
3. Runtime claims at most one allowlisted task. Claim is transactional, checks runtime controls, increments the fencing token, assigns a bounded lease and appends an audit event.
4. Runtime transitions `claimed → running` only while worker identity, fencing token, deadline and lease are valid.
5. Heartbeat extends only a currently valid running lease. The runtime renews immediately before finalization.
6. Finish is accepted only for the same worker/fencing token while the lease is still unexpired. Success, retry scheduling, dead-letter and audit are atomic.
7. Expired leases are recovered on the next claim. Retries use capped exponential backoff with jitter; exhausted/deadline-expired tasks move to `dead_letter`.
8. Every scheduler invocation writes a `worker.tick` audit event, including idle cycles.

## Idempotency and recovery

Stage 1 knowledge proposals use `nexus.task_effects`, a durable task-ID effect ledger. The task lease row is locked while the proposal and effect record are committed in one database transaction. Replaying the same task returns the same document ID instead of inserting a duplicate proposal.

The worker processes one bounded task per invocation. It does not keep a long-running in-memory loop. The next cron tick claims the next due task. Fencing prevents an expired worker from finalizing after a newer claim.

## Scheduler source of truth

Only `nexus-edge-worker-tick` is canonical. Migration 0007 removes the old `nexus-sql-worker-tick` job if it exists, then upserts the Edge schedule. Do not enable a second SQL worker or a GitHub Actions scheduler for this queue.

The cron command reads `nexus_project_url` and `nexus_worker_token` from Vault on each invocation. Plain token values are never written to source or returned by status queries. Edge proxy has `verify_jwt=false` because it performs its own private token validation; the internal agent runtime remains JWT-protected.

## Release and activation gates

- Apply migration 0007 only after exact-head CI passes on disposable PostgreSQL.
- Deploy both Edge Functions from the same commit; confirm the proxy remains `verify_jwt=false` and runtime remains `verify_jwt=true`.
- Confirm Vault secret names exist and the token validates; never reveal their values.
- Confirm exactly one active cron job named `nexus-edge-worker-tick`, and no `nexus-sql-worker-tick`.
- Verify three consecutive scheduled `worker.tick` events, with at least one successful healthcheck task and no duplicate task execution.
- Verify kill switch, pause, lease expiry, stale fencing, retry, dead-letter and restart recovery before moving beyond Stage 0.
- Production migration, Edge deployment and scheduler activation are separate operations; do not infer one from GitHub CI or branch commits.

## Rollback

1. Pause the runtime and set kill switch ON through the approved operator control path.
2. Deactivate/unschedule `nexus-edge-worker-tick` using `cron.alter_job` / `cron.unschedule`.
3. Redeploy the previously recorded Edge Function versions if code rollback is required.
4. Preserve task and audit rows; do not delete queue history or token hashes as part of routine rollback.
5. Keep the runtime paused until the defect is fixed and the controlled healthcheck drill passes.

## Current implementation status

Code and migration are staged on the branch above. The live project still has no cron jobs. Do not claim the scheduler or offline worker is active until the production deployment and three-cycle evidence gates have passed.
