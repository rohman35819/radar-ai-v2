# Division 06 — Agent Platform & Automation

- Date: 3 December 2026 (Asia/Jakarta)
- Owner: RADAR AI V2 / BOS
- Operating lead: Chief Strategy Advisor, coordinated through Direktur Utama
- Status: NEXUS control plane and worker Edge Functions deployed; Stage 0 controls enabled, but no scheduler job exists and the queue is not being consumed
- Cost boundary: Rp0 / free-tier only

## 1. Mission
Build the safe execution substrate that lets NEXUS coordinate specialist agents and complete bounded work while BOS is offline. Division 06 owns orchestration and execution mechanics—not business policy, knowledge truth, security approval, or final authority.

Every report must distinguish code exists, CI passes, service deployed, and live operation verified. A deployed Edge Function is not a scheduled worker; a scheduled workflow is not a continuous 24/7 runtime.

## 2. Organization and staffing
| Role | Responsibility | Collaboration |
|---|---|---|
| Director / Platform Owner | Architecture, backlog, interfaces, release coordination and service health | Direktur Utama; BOS |
| Agent Platform Architect | Agent registry, capability manifests, typed contracts and versioning | Divisi 01, 07 |
| Orchestrator & Queue Engineer | Task admission, dependency graph, claim/lease/fencing, retries and dead letters | Divisi 05 |
| Worker Runtime Engineer | Isolated execution, bounded tools, timeouts, output validation and recovery | Divisi 01, 07 |
| Scheduler & Reliability Engineer | Periodic triggers, concurrency, heartbeat, readiness and quota monitoring | Divisi 05, 08 |
| Permission & Audit Engineer | Least privilege, scoped grants, approval gates, immutable audit and kill switch | Divisi 01 |
| QA / Observability Engineer | Contract, integration, recovery tests and evidence dashboard | Divisi 05 |

These are functional roles, not a claim that named staff are assigned. One technical lead may cover architecture and orchestration; separate security and QA review remains mandatory for runtime activation. AI agents may implement within registered capabilities only.

## 3. Accountability and interfaces
- BOS is accountable for policy, risk acceptance, paid spend and irreversible production actions.
- Direktur Utama coordinates cross-division delivery and priority conflicts.
- Divisi 06 owns runtime, task lifecycle and execution controls.
- Divisi 01 owns security policy and independent threat review.
- Divisi 05 owns test strategy, release gates and deployment evidence.
- Divisi 07 owns memory/knowledge records and retrieval semantics.
- Divisi 04 supplies market/quant research tasks; it does not own the worker platform.
- Divisi 08 coordinates Rp0 capacity and organizational reporting.

## 4. Logical architecture
1. Intake: approved internal API, bounded GitHub issue/work item or explicit BOS instruction. Public issues never contain credentials, account data or confidential memory.
2. Task contract: task ID, division, objective, acceptance criteria, priority, dependencies, input provenance, allowed tools, deadline, maximum attempts, autonomy stage and idempotency key.
3. Admission policy: deny by default; validate actor, task type, permission profile, control snapshot, concurrency, budget and autonomy stage.
4. Durable queue: PostgreSQL state machine with transactional claim, lease expiry, fencing token, idempotent completion, bounded retry and dead-letter handling.
5. Orchestrator: resolves dependencies and chooses only registered agents and allowlisted capabilities.
6. Worker: stateless/ephemeral, isolated per task, bounded runtime, explicit timeout and structured output schema. No arbitrary shell or unrestricted network.
7. Output validation: schema, provenance, freshness, secret scan, policy and acceptance criteria.
8. Audit and evaluation: append-only event, correlation ID, evaluator/rubric and evidence reference.
9. Approval/delivery: Stage 0 observes; Stage 1 proposes. Integration/deploy or financial action is a separate control plane.

## 5. Mandatory runtime controls
All controls are fail-closed and enforced server-side, not merely in prompts or UI.

| Control | Initial value | Rule |
|---|---:|---|
| worker_enabled | false | No task claim when disabled |
| platform_paused | true | Pause overrides schedule |
| kill_switch | true | Highest-priority deny |
| daily_budget_usd | 0 | Hard Rp0; reject non-zero or malformed value |
| max_concurrency | 1 | One task maximum in pilot |
| autonomy_stage | 0 | Observe only by default; Stage 1 proposal requires policy enablement |
| max_attempts | 1–3 | Bounded; dead-letter after limit |
| task timeout | bounded per type | Never unbounded execution |
| tool grants | explicit allowlist | No privilege inheritance or self-escalation |

Live NEXUS now has a private singleton runtime_controls row. Current verified values are worker_enabled=true, paused=false, kill_switch=false, daily_budget_usd=0, max_concurrency=1 and autonomy_stage=0. The claim RPC enforces these controls server-side; Stage 0 admits only system.healthcheck with observe autonomy. Stage 1 can additionally admit proposal-only knowledge.ingest, but Stage 1 is not enabled. These controls permit a bounded claim; they do not create a scheduler or prove that a worker is running. Never infer NEXUS controls from the separate RADAR database.

## 6. Autonomy stages
- Stage 0 — Observe: read approved data, produce diagnostics and audit events; no external mutation.
- Stage 1 — Propose: prepare a patch, task result or recommendation for review; no merge, deploy, production write or financial action.
- Stage 2 — Approved execute: explicitly scoped reversible action after separate approval, policy check and rollback plan. Not enabled in current pilot.
- Stage 3 — Autonomous production: not designed or authorized for current project state.

No agent may approve its own output, alter its own permission profile, change budget, disable kill switch or promote its autonomy stage.

## 7. Runtime and free-tier strategy
- Start with existing GitHub Actions scheduled workflows as bounded periodic execution, not 24/7 compute. Jobs start, run for a bounded duration and stop; schedules may be delayed.
- Use existing Supabase Free only for durable NEXUS data. No paid compute, database, vector store, Redis, add-on, overage or trial that converts to paid.
- Edge Functions are stateless request handlers; ACTIVE does not imply a persistent consumer.
- Scheduler may call only a service-authenticated worker endpoint using server-side secrets. Never put service-role credentials in workflow logs, frontend code, model prompts or repository files.
- If no safe Rp0 scheduler/secret path is verified, keep the queue durable and worker disabled. Do not simulate always-on operation with an unreliable phone process.

## 8. Current implementation boundary — verified 3 December 2026

### Live Supabase control plane
- Project: radar-nexus-core, ACTIVE_HEALTHY, Postgres 17.12; live schema is nexus.
- Runtime controls: worker_enabled=true, paused=false, kill_switch=false, autonomy_stage=0, max_concurrency=1, daily_budget_usd=0.
- Agent registry: 0 agents. Task queue: one system.healthcheck remains queued since 2026-11-28, attempt 0/1; no task is currently running.
- Supabase pg_cron extension is installed, but cron.job has 0 jobs.
- Live database does not contain public.nexus_sql_worker_tick(). The develop migration 20261128_0006_nexus_sql_worker_tick.sql is therefore not applied to this live database.
- Live RPCs public.nexus_claim_task and public.nexus_finish_task are SECURITY DEFINER; observed EXECUTE grants are limited to postgres and service_role. Claim is Stage-0 healthcheck-only, uses FOR UPDATE SKIP LOCKED and a fencing token.
- Known lifecycle gaps: finish does not explicitly require an unexpired lease; claim/finish do not themselves append audit events; the current Edge worker path finalizes directly from claimed without an explicit running/heartbeat transition. These require isolated tests and a reviewed fix before scheduler activation.

### Deployed Edge Functions
- nexus-agent-runtime v14 ACTIVE, verify_jwt=true. It accepts the service-role bearer for internal worker_tick, with an allowlist of system.healthcheck and knowledge.ingest. Stage 0 claim policy still blocks knowledge.ingest.
- nexus-scheduled-worker v13 ACTIVE, verify_jwt=false at gateway but performs its own 64-character token validation through nexus_validate_worker_token before forwarding a fixed worker_tick request to nexus-agent-runtime. Token/hash values are never to be queried or exposed.
- agent-platform-overview v1 ACTIVE, verify_jwt=true, supplies the read-only Agent Platform overview. It does not run tasks.
- A deployed Edge Function is a request handler, not a scheduled worker. With zero cron jobs, no scheduled caller is invoking the proxy; this matches the still-queued healthcheck.

### Repository-only foundations and mismatch
- P1 pure TypeScript modules: src/platform/agent-roles.mts, src/platform/task-policy.mts and src/platform/audit-event.mts; these are contracts, not the live worker runtime.
- Divisi 07 pure helper src/memory/retrieval.mts still targets the legacy radar_memory_records shape and is not the live nexus.memory_records adapter.
- Migration 20261128_0006 defines a second SQL/pg_cron worker path. It is currently a develop candidate only; do not apply it blindly alongside the deployed Edge proxy. Divisi 06 must select one canonical scheduler/worker path and prove single-consumer behavior before any activation.
- No LLM calls, model-backed planning, GitHub writes, merges, deploys, trading, orders or withdrawals are performed by the Stage 0 healthcheck path.

### Activation boundary
No cron job, secret, migration, RPC, runtime control or deployment was changed during this audit. The worker path is deployed-but-unscheduled; no always-on or offline autonomy claim is justified. Scheduler/auth mutation remains gated by Divisi 01 review, Divisi 05 QA, and separate BOS approval.
 
## 9. Delivery roadmap and backlog
| ID | Priority | Work item | Acceptance evidence |
|---|---|---|---|
| D06-001 | P1 | Pure role/capability registry and deep-freeze | Tests reject forged roles and privilege escalation |
| D06-002 | P1 | Fail-closed admission policy | Tests cover disabled, pause, kill switch, concurrency, Rp0 and autonomy 0–1 |
| D06-003 | P2 | market-observation.v1 input contract | Reject malformed, stale, future, unknown-freshness and secret-bearing observations |
| D06-004 | P2 | NEXUS runtime-control schema + RPC guard | Deployed live; current Stage 0 controls verified, but independent adversarial control tests remain required |
| D06-005 | P3 | Queue adapter with idempotency, leases, fencing and bounded retry | Claim/finish RPCs deployed; add disposable concurrency, duplicate, lease-expiry, stale-worker, retry and audit tests before declaring complete |
| D06-006 | P3 | Isolated worker for allowlisted non-mutating tasks | Edge runtime v14 and token proxy v13 deployed; prove one-task execution, timeout, heartbeat, audit and recovery in disposable E2E tests |
| D06-007 | P4 | Bounded periodic scheduler | NOT ACTIVE: 0 live cron jobs; choose one canonical worker path, pass Divisi 01/05 gates, then obtain BOS approval and prove 3 Stage-0 cycles |
| D06-008 | P4 | Operator control/status surface | BOS can inspect state, pause, kill and review audit without secret exposure |
| D06-009 | P5 | Controlled integration with Divisi 04/07 | Only approved tasks; no trading/deploy/withdrawal capability |

## 10. Definition of done
A capability is active only after exact-head tests and security scans pass, service is deployed, scheduler is verified, a bounded end-to-end task executes, audit evidence exists, restart/lease recovery passes, budget remains Rp0, and pause/kill-switch tests prove denial. Until then label it design, code-only, CI-only or deployed-but-unscheduled.

## 11. Explicit exclusions
No paid resource, arbitrary shell, secret extraction, repository permission change, autonomous merge/deploy, live trading, order placement, transfer or withdrawal is included in the initial mandate.


## 9. Scheduled worker transport — P2 candidate
- The dedicated nexus-scheduled-worker Edge Function is deployed ACTIVE v13. Gateway JWT verification is disabled only because the function validates a 64-character x-nexus-worker-token through a service-role-only RPC before forwarding the fixed worker_tick action. Token/hash values must never be queried or exposed.
- nexus-agent-runtime v14 remains JWT-verified and requires the exact server-side service-role bearer for internal worker_tick.
- pg_cron is installed, but live cron.job is empty. Therefore the proxy is not scheduled and the task queue is not being consumed. No worker schedule has been activated.
- Any schedule requires one canonical transport, Divisi 01 authentication/privilege review, Divisi 05 tests, no secrets in logs, concurrency 1, hard Rp0, Stage 0 healthcheck only, and separate BOS approval.


## 10. Deterministic SQL worker — P2 candidate
- Develop contains migration 20261128_0006_nexus_sql_worker_tick.sql, which defines a second cron-only SECURITY DEFINER SQL worker and attempts to schedule it every five minutes when pg_cron exists.
- Live verification on 3 December: public.nexus_sql_worker_tick() is absent and cron.job has zero rows. This candidate migration is not deployed to the live project.
- Do not deploy this SQL worker while the Edge proxy path also exists until Divisi 06 documents a single canonical trigger, task-claim ownership, failure semantics and rollback. Two independent tickers must never compete for the same queue.
- The SQL worker contains no LLM/network call; it supports healthcheck and proposal-only knowledge.ingest subject to the same runtime controls.


## 12. Live reconciliation and next release gates — 3 December 2026

Evidence and issue tracking: https://github.com/rohman35819/radar-ai-v2/issues/243

- Verified: control plane and Edge Functions exist; runtime controls permit Stage 0 claims; one healthcheck is queued; 0 agents; 0 cron jobs; SQL worker function absent from live DB.
- The next implementation is not "turn on cron". First reconcile the Edge proxy and SQL worker alternatives, close lease/heartbeat/audit gaps, and add disposable PostgreSQL integration/concurrency/restart tests.
- Divisi 06 owns the queue and worker design. Divisi 01 owns the security review of token validation, function grants, cron execution identity and search_path. Divisi 05 independently validates SQL/Edge E2E, retries, stale leases, kill switch and audit evidence. Direktur Utama coordinates.
- Only after those gates may a single Stage 0 scheduler be considered for separate BOS approval. Acceptance requires three observed successful healthcheck cycles, max concurrency 1, Rp0, no LLM and no external side effects.
