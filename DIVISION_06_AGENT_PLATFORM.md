# DIVISION 06 — AGENT PLATFORM & AUTOMATION

**Status:** NEXUS control plane and bounded worker endpoints are deployed; scheduler is absent, queue is not being consumed, and no offline-autonomy claim is permitted.  
**Owner:** Executive Office / Chief AI Officer. **Lead domain:** Agent Platform.  
**Language:** TypeScript for contracts, orchestration and control plane; Python for bounded research workers.



## Current live implementation — 3 December 2026

- Supabase project radar-nexus-core is ACTIVE_HEALTHY; private schema is `nexus`.
- Runtime controls currently permit Stage 0 claims: worker_enabled=true, paused=false, kill_switch=false, autonomy_stage=0, max_concurrency=1, daily_budget_usd=0.
- Agent registry contains 0 agents. One `system.healthcheck` task has remained queued since 28 November 2026, attempt 0/1. No task is currently running.
- Live `pg_cron` extension is installed, but `cron.job` contains 0 jobs. Live DB does not contain `public.nexus_sql_worker_tick()`.
- `nexus-agent-runtime` v14 ACTIVE with JWT verification; `nexus-scheduled-worker` v13 ACTIVE and performs its own 64-character token validation before forwarding a fixed worker tick. Token/hash values must never be queried or exposed.
- `agent-platform-overview` v1 ACTIVE is a read-only dashboard endpoint; it does not execute tasks.
- `nexus_claim_task` / `nexus_finish_task` are SECURITY DEFINER with EXECUTE limited to postgres/service_role. Stage 0 only admits `system.healthcheck` / `observe`, with SKIP LOCKED and fencing token.
- Remaining lifecycle gaps: finish does not explicitly require an unexpired lease; claim/finish do not themselves append audit events; the Edge worker does not publish heartbeat or an explicit running transition before finalization.
- Develop also contains a second SQL/pg_cron worker migration (`20261128_0006_nexus_sql_worker_tick.sql`). It is not applied live. Do not deploy it beside the Edge proxy until one canonical trigger/worker path is selected.
- No cron schedule is active, so the queued healthcheck is not being consumed. An ACTIVE Edge Function is not an always-on worker.

**Implementation status:** D06-N0 architecture/charter exists. D06-N1 control/registry foundation and D06-N2 queue claim/lease RPCs are deployed in part; independent concurrency/recovery/audit tests remain incomplete. D06-N3 worker transport is deployed-but-unscheduled. D06-N5 offline operation is not active.

Evidence and blockers: [issue #243](https://github.com/rohman35819/radar-ai-v2/issues/243).

## Mission
Build the controlled execution platform that lets RADAR AI NEXUS accept, schedule, route, execute, verify and audit bounded tasks. It must not depend on an open ChatGPT/Grok/Termux session and must never imply offline operation until a deployed runtime is tested.

## Responsibilities
1. Agent registry: immutable agent ID, division, role, versioned instructions/skills, status and capability declarations.
2. Task control plane: typed task envelope, priority, dependencies, deadlines, idempotency key, retry policy, lease and state transitions.
3. Orchestration: classify and route work, build dependency DAGs, assign least-privilege agents, collect artifacts and escalate blockers.
4. Runtime adapters: isolated execution environments, resource/time limits, cancellation and process supervision.
5. Tool gateway: allowlisted tools, scoped credentials injected server-side, explicit action policy and approval checks.
6. Review pipeline: deterministic tests, independent QA/security gates, artifact provenance and merge eligibility.
7. Operations: scheduler, queue health, dead-letter handling, pause/resume, kill switch, recovery and observability.
8. Cost controls: hard Rp0 policy, quotas, concurrency and circuit breakers; no paid model/API activation.

## Out of scope
- Knowledge curation, canonical memory and retrieval policy (Divisi 07 owns these).
- Model quality/provider research (Divisi 04 owns these).
- Independent acceptance/release sign-off (Divisi 05).
- Security policy and threat approval (Divisi 01).
- Live exchange orders, withdrawals, financial execution or self-granted permissions.

## Authority and default-deny matrix
| Capability | Default | Gate |
|---|---|---|
| Read public data/repository | Allow by task scope | Audit |
| Draft docs/tests/isolated patch | Allow in isolated branch | Tests + review |
| Read private project data | Deny unless scoped | Divisi 01 + owner policy |
| Read secrets | Never expose to agent context | Server-side scoped injection only |
| Merge/deploy/change permissions | Deny | Required independent gates + explicit approval where policy says |
| Production migration/delete | Deny | BOS approval + rollback plan |
| Exchange order/withdrawal/fund movement | Deny | Not in this charter; separate future authorization |
| Paid provider/resource | Deny | Explicit BOS approval; Rp0 currently |

## Staged roadmap and acceptance criteria
### D06-N0 — Contracts and threat model
Deliver agent/task/tool contracts, state machine, capability matrix, threat model, sequence diagrams and failure semantics.
Accept when schemas are versioned; invalid transitions, oversized payloads, unknown tools and missing idempotency fail closed; Divisi 01/05 review.

### D06-N1 — Read-only registry and admission
Live schema includes agent registry and fail-closed runtime controls; current registry is empty. Admission RPC enforces Stage 0/1 task allowlists and Rp0/concurrency gates.
Accept when role/capability checks, disabled-agent denial, audit attribution and every control-denial case are independently tested.

### D06-N2 — Durable queue adapter (non-production)
Live PostgreSQL queue and claim/finish RPCs exist with lease, SKIP LOCKED and fencing. Remaining: prove idempotency, retry/dead-letter, dependency validation, atomic task+audit writes, expired-lease rejection and restart recovery.
Accept with disposable PostgreSQL concurrency/restart tests; no production activation or new paid storage.

### D06-N3 — Single constrained worker pilot
The Edge worker transport is deployed, but no scheduler invokes it and no task has been consumed. Keep activation blocked until Divisi 01/05 gates pass and BOS separately approves a single Stage 0 pilot.
Accept with bounded execution, cancellation, duplicate-delivery, audit trace, kill-switch, lease-expiry and recovery evidence; then observe three successful cycles.

### D06-N4 — Controlled patch workflow
Worker may open branch/PR only; no self-merge or deploy. Independent Divisi 05 QA and Divisi 01 security gates.
Accept with branch isolation, secret scanning, exact-head CI and rollback evidence.

### D06-N5 — Offline operation
Scheduler + durable queue/state + worker runtime + permission gateway + monitoring + budget + approval queue + kill switch + recovery all deployed and tested. Only then may product claim background operation.

## KPIs
Task success against acceptance criteria; duplicate execution rate; stuck/expired leases; retry and dead-letter rate; mean recovery time; unauthorized action count (target zero); audit completeness (100%); test/QA rejection rate; cost per task (Rp0); worker availability only after deployment evidence.

## First backlog
- D06-001: choose one canonical worker transport (Edge token proxy or SQL/pg_cron); do not run two independent tickers.
- D06-002: close lease-expiry, heartbeat/running-state, audit-attribution and retry/dead-letter gaps.
- D06-003: Divisi 01 threat review of token validation, RPC grants, cron execution identity, fixed search_path and secret handling.
- D06-004: Divisi 05 disposable PostgreSQL + Edge E2E tests for claim/execute/finalize, concurrency, duplicate tick, stale worker, retry exhaustion, kill switch and restart.
- D06-005: confirm free-tier schedule/quota/overage behavior and rollback; no provisioning or paid resource.
- D06-006: after independent gates, request BOS approval for a single Stage 0 healthcheck schedule; require three observed successful cycles before any broader proposal.

## Handoff format
Every task includes ID, objective, scope, acceptance criteria, risk class, allowed tools, budget/time cap, artifacts, tests, provenance, reviewer, rollback and stop conditions. A worker may not change its own policy or widen its scope.


Current live audit and documentation reconciliation are also tracked on branch `docs/division06-live-worker-reconcile-20261203`; branch is documentation-only and has not been merged or deployed.
