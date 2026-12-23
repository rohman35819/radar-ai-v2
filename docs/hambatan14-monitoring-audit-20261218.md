# Hambatan 14 — Monitoring & Audit

Tanggal audit: 18 Desember 2026 (Asia/Jakarta)  
Status: **OPEN — implementasi branch, belum CLOSED**  
Lead yang diminta: Divisi 01 Security & Reliability; dukungan Divisi 05 QA dan Divisi 06 Agent Platform.  
Scope: Activity Audit, Worker Monitoring, Automation Stage Report, NEXUS Consistency, Dashboard/Observability, test dan dokumentasi Monitoring & Audit saja.

## 1. Repository dan branch

- Repository: rohman35819/radar-ai-v2
- Main baseline: 55d2af78 (read-only verification).
- Develop base: 7fe3923816da7658337c03b5d17f824065012546.
- Work branch: feat/monitoring-audit-closure-20261218.
- Latest implementation checkpoint: 52fc1eea6d84e429059d779a9f1248c78892082e. Draft PR #451 targets develop.
- Earlier branch feat/nexus-owner-audit-monitoring-20261210 is stale/diverged (26 ahead, 102 behind develop). Its owner-audit-feed work was used as a reference, not merged wholesale.

## 2. Read-only production baseline

Project: Supabase radar-nexus-core (zhvznjcsxrtybqcpbryu). No production writes were performed.

| Observation | Verified value |
|---|---:|
| nexus.audit_events rows | 99,175 |
| nexus.tasks rows (latest scan) | 9,514 |
| Distinct conversation owner subjects | 6 |
| Worker cron | nexus-edge-worker-tick, every minute, active |
| worker.tick failures in 24h | 1,003 |
| worker.tick successes in 24h | 437 |
| Dead-letter tasks in 24h | 367 |
| Secret-pattern hits in audit metadata (7d) | 0 |
| Secret-pattern hits in task outputs (9,514 rows) | 0 |

### Root causes / gaps

1. agent-platform-overview currently calls legacy nexus_agent_platform_overview, whose single-owner guard is incompatible with six active conversation owners. The dashboard path is therefore not suitable for the current multi-session state.
2. NEXUS chat calls nexus_owner_scoped_platform_overview, but does not read a durable owner audit feed on each new request.
3. The database already has nexus.audit_events and nexus.tasks. No duplicate monitoring table is needed. The audit table has forced RLS and no direct app-role grants, but no append-only update/delete/truncate triggers existed at inspection.
4. Worker lifecycle events exist, but there is no bounded owner-scoped API that combines owner-only task/event details with sanitized global worker heartbeat. Queue/stage/failure/NO_SIGNAL counts must remain current-owner-only.
5. Existing task finish events do not persist a normalized safe failure code in event metadata. Some worker detail values are arbitrary strings and need redaction before persistence. Platform-wide task queue totals also remain unavailable until a verified BOS admin identity/owner mapping exists; do not weaken the single-owner guard.
6. No real browser/NEXUS fresh-session check can be claimed before the migration and Edge Function code are deployed with BOS approval.

## 3. Implementation on the work branch

- supabase/nexus-migrations/20261218_0024_nexus_monitoring_audit_overview.sql
  - Reuses current tables; adds owner-scoped nexus_owner_audit_feed RPC (service-role-only).
  - Returns owner-specific tasks/events and owner-scoped queue/stage/failure/NO_SIGNAL counts, separately from explicitly labelled global sanitized worker/scheduler heartbeat metadata. Global recent events are worker/scheduler ticks only.
  - Adds append-only UPDATE/DELETE/TRUNCATE guards on nexus.audit_events.
  - Adds a unique partial index and idempotent nexus_record_worker_tick writer.
  - Sanitizes arbitrary worker detail and task error text; persists allowlisted failure_code on task finish.
- supabase/nexus-migrations/20261218_0024_nexus_monitoring_audit_overview_rollback.sql and rollback smoke: remove the read API and immutability triggers without deleting audit rows; preserve safe writer/idempotency behavior.
- supabase/functions/nexus-chat/index.ts: read-only audit_history action and fresh server-verified audit context on each chat request. NOT_VERIFIED is explicit on read failure.
- supabase/functions/agent-platform-overview/index.ts: uses JWT owner-scoped overview plus audit feed instead of the legacy global single-owner RPC.
- public/agent-platform.html, public/agent-platform.js: worker status/last run, queued/running/claimed/retry/failed/dead-letter counts, stage summary, failure reasons, owner task reason/attempts, activity and stale-data state.
- test/nexus-monitoring-audit.test.js: source-contract tests for owner scope, least privilege, redaction, dashboard and safety invariants.
- .github/workflows/test.yml: apply migration + SQL smoke; seed an audit event, restart disposable PostgreSQL, verify durability; test non-destructive rollback and reapply.

## 4. Acceptance matrix

| Acceptance criterion | Branch state | Runtime evidence |
|---|---|---|
| Activity events carry timestamps, action, status, result, correlation ID and safe reason | Implemented in candidate migration/API | Production migration not applied |
| Failure/retry/dead-letter reasons retained and visible | Safe failure-code path + owner/global summaries implemented | Disposable SQL smoke pending CI |
| Worker active/stopped/busy/failed + last run | Derived from latest durable worker/scheduler audit ticks; BUSY hint current-owner-only, not process liveness | Production dashboard not deployed |
| Queue queued/running/succeeded/failed/retry | Aggregate status counts + task-type/status summary | Production dashboard not deployed |
| Restart/retry history durability and duplicate protection | PostgreSQL restart test + unique worker invocation index | CI pending |
| Automation stage outcomes and NO_SIGNAL distinction | Task-type/status aggregates; NO_SIGNAL is separate from execution failure | CI pending; no claim about internal uninstrumented sub-steps |
| NEXUS fresh-session consistency | New chat fetches owner audit feed each request; read-only action | Live new-session verification pending |
| Dashboard actual data and empty/stale states | JWT owner-scoped endpoint + UI state handling | Live browser verification pending |
| RLS/permission isolation | SQL smoke verifies forced RLS, no direct app-role table grants, owner separation | CI pending |
| No secrets in logs | Worker detail and task error writers sanitize unknown values; feed allowlists fields | CI pending; production scans currently 0 hits |
| Independent QA | NOT DONE | Separate Divisi 01 and Divisi 05 review required |
| Exact-head + post-merge CI | Gitleaks and branch policy PASS on 52fc1eea6d84e429059d779a9f1248c78892082e; RADAR AI tests/Trivy in progress and browser bundle queued at note time; post-merge unavailable | Verify final SHA and PR checks |

## 5. CI evidence

At checkpoint 9299c5e9fe5fb4c0b5e7ce68424106767185def7:
- RADAR AI tests run #5618: queued.
- Quant browser bundle run #1259: queued.
- Do not report these as PASS until the Actions results are completed and the final PR head is verified.
- Post-merge CI does not exist until review and merge.

## 6. Safety / changes not performed

- No production SQL migration or production data mutation.
- No Edge Function, Hostless or production deployment.
- No testnet/live order, private Binance account read, or withdrawal.
- No paid services/resources.
- No change to Kill Switch, pause, Autonomy Stage, runtime controls, strategy thresholds or autonomy permissions.
- paper_trade=false, execute_trade=false, withdraw=false remain unchanged.

## 7. Remaining blockers and next actions

1. Verify latest exact-head CI and security scans; fix any failing test on this same scope.
2. Open the P1 reliability PR to develop under the repository's documented WIP exception: 20 open PRs existed, but current worker failure/dead-letter rates and unusable multi-owner dashboard are an active observability/reliability risk.
3. Obtain independent PASS from separate Divisi 01 Security and Divisi 05 QA reviewers. Self-review and automated CI are insufficient.
4. Merge only after independent QA and required checks. Verify post-merge CI.
5. Obtain explicit BOS approval before applying migration 0024 or deploying the updated Edge Functions/dashboard. Then test an authenticated new NEXUS session and real dashboard snapshot.
6. Close Hambatan 14 only after every acceptance criterion is evidenced, no critical blocker remains, docs are synchronized, and production runtime verification is complete.

**Remaining-hambatan count: unchanged. Hambatan 14 remains OPEN.**
