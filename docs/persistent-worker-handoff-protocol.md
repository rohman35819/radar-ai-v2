# Persistent Worker Handoff Protocol

**Status:** design proposal; not deployed  
**Owner:** Division 06 — Agent Platform & Automation  
**Supporting owners:** Division 07 — Knowledge & Memory Systems; Division 01 — Security & Reliability; Division 05 — QA & DevOps  
**Priority:** P0  
**Tracking:** https://github.com/rohman35819/radar-ai-v2/issues/339  
**Budget:** Rp0; no paid provider, paid infrastructure, or Hostless overage  
**Initial autonomy:** Stage 0/1; Stage 2 only after independent Security and QA approval

## 1. Outcome

Allow a RADAR AI task to survive a worker/session time limit and continue in a later worker execution from a durable, verified checkpoint. BOS receives a final report only after the task's acceptance criteria pass.

This is **worker-to-worker continuation inside RADAR AI**. It does not create, resume, or control a new ChatGPT conversation. ChatGPT chats do not run continuously in the background. A deployed RADAR worker runtime must own task continuation.

## 2. Operating contract

A task is the durable unit of work—not a chat transcript.

Every task must define:
- stable task ID and idempotency key
- goal, priority, division owner, and supporting divisions
- explicit scope: allowed paths/tools/actions and forbidden paths/actions
- acceptance criteria and evidence required for each criterion
- approval gates and reserved BOS decisions
- bounded execution budget: wall-clock deadline, attempt count, tool-call/token budget where available
- current state, current checkpoint ID, current source revision/context version
- retry policy, lease expiry, and terminal/dead-letter reason

Workers must not infer authority from task text. Permission is resolved by a separate server-side policy gateway and cannot be expanded by the worker.

## 3. Handoff lifecycle

`queued → claimed → running → checkpointing → queued`

Terminal or suspended states:
- `completed`: all acceptance criteria have verified evidence
- `blocked_approval`: a reserved decision is needed from BOS
- `blocked_external`: an external dependency is unavailable
- `dead_letter`: retry budget exhausted or unrecoverable invariant failure
- `cancelled`: explicitly cancelled by an authorized actor

A worker approaching its hard deadline must stop starting new operations, persist artifacts first, then atomically publish a checkpoint and return the task to `queued`. If the worker cannot safely checkpoint, its lease expires; the next worker must reconcile durable artifacts and audit events before continuing.

## 4. Checkpoint envelope

The checkpoint is compact, structured, versioned, and append-only. It is not a copy of the conversation.

Required fields:

| Field | Purpose |
|---|---|
| `schema_version` | Versioned checkpoint contract |
| `task_id`, `checkpoint_id`, `parent_checkpoint_id` | Stable lineage |
| `created_at`, `created_by` | Audit attribution |
| `task_instruction_hash` | Detect changed instructions |
| `context_refs[]` | Exact file/commit/issue references and revisions needed next |
| `repo_ref`, `commit_sha`, `branch` | Exact repository state |
| `changed_paths[]` | Files modified in this hop |
| `completed_steps[]` | Work completed with evidence references |
| `test_results[]` | Command, scope, outcome, evidence reference |
| `remaining_steps[]` | Ordered executable next actions |
| `next_action` | One bounded unit for the next worker |
| `blockers[]`, `approval_requirements[]` | Explicit stop conditions |
| `budget_remaining` | Remaining bounded resources |
| `integrity_hash` | Integrity check over canonical checkpoint payload |

Never store API keys, passwords, access tokens, exchange secrets, raw private account payloads, or unfiltered model-provider traces in checkpoints.

### Example (illustrative contract, not a deployed record)

```json
{
  "schema_version": 1,
  "task_id": "task_example",
  "checkpoint_id": "checkpoint_0002",
  "parent_checkpoint_id": "checkpoint_0001",
  "task_instruction_hash": "sha256:...",
  "repo_ref": "rohman35819/radar-ai-v2",
  "branch": "worker/task_example",
  "commit_sha": "0123456789abcdef",
  "changed_paths": ["docs/example.md"],
  "completed_steps": [
    {
      "step_id": "inspect-contract",
      "status": "verified",
      "evidence_refs": ["github:commit/0123456789abcdef"]
    }
  ],
  "test_results": [
    {
      "name": "markdown-lint",
      "status": "passed",
      "evidence_ref": "artifact:..."
    }
  ],
  "remaining_steps": [
    {
      "step_id": "add-contract-tests",
      "action": "Add deterministic tests for checkpoint validation",
      "scope": ["test/agent-platform/**"]
    }
  ],
  "next_action": "Implement checkpoint schema validation tests only.",
  "blockers": [],
  "approval_requirements": [],
  "budget_remaining": {
    "max_concurrency": 1,
    "paid_spend_usd": 0
  }
}
```

## 5. Resume algorithm

The next worker receives a small resume packet:
1. canonical task metadata and policy decision
2. latest valid checkpoint and its integrity verification
3. exact referenced source revisions / diffs / test artifacts
4. one next action and its allowed scope
5. unresolved blockers and approval requirements

It must **not** reload the entire conversation, entire repository documentation set, or completed task history by default.

Before changing anything, the worker verifies:
- task is still eligible and not cancelled/paused
- claim lease and fencing token are current
- checkpoint integrity and schema version are valid
- task instruction hash and referenced commit/context revisions still match
- prior completion evidence is still valid for the current source revision

If a reference is stale, the worker performs only the minimum targeted revalidation and records why. It must not silently restart the whole task.

## 6. Lease, fencing, and idempotency

- Claim is a database transaction that increments a monotonically increasing fencing token.
- Every state mutation includes task ID, lease ID, and fencing token; stale workers are rejected.
- Heartbeats extend a lease only while the worker remains within its hard deadline and budget.
- Idempotency keys protect task creation, step execution, artifact registration, and finalization.
- A worker that loses its lease must stop side effects immediately.
- Concurrency is one for the initial pilot. No parallel workers editing the same task/branch.

A lease timeout alone is not proof that the old worker stopped. Fencing must make late writes harmless.

## 7. Atomic persistence and recovery

Artifacts may be written before a checkpoint, but they are not considered completed until the checkpoint and corresponding audit event are committed atomically.

Recovery rules:
- artifact exists, checkpoint missing: treat artifact as uncommitted; inspect and either adopt idempotently or discard safely
- checkpoint exists, artifact missing: invalidate the affected step and re-run only that step
- worker completion arrives with stale fencing token: reject it
- duplicate handoff/claim event: no duplicate step side effect
- repeated crashes: preserve last valid checkpoint and move to bounded retry/dead-letter

The canonical task state, checkpoint pointer, lease transition, and audit event must share one database transaction. If a filesystem artifact store is used, it is not the source of truth for task completion.

## 8. Deadline-aware execution

Each worker invocation has:
- soft deadline: stop starting new expensive operations and prepare handoff
- hard deadline: runtime termination boundary
- per-step timeout
- maximum attempts and retry backoff
- maximum tool calls / tokens where provider/runtime exposes reliable accounting
- task-level budget cap

The soft deadline must leave enough time for durable writes and acknowledgement. Values must be measured against the actual worker platform; do not guess them into production configuration.

A worker must always return one of: checkpointed, completed, blocked, dead-lettered, or safely yielded. It must not simply disappear after a timeout.

## 9. Final-report gate

A task can be marked `completed` only if:
- every required acceptance criterion has a passing evidence reference
- the final repository revision is recorded
- tests and independent review gates have passed where required
- no unresolved approval or blocker remains
- audit finalization succeeds transactionally

Only then generate the concise BOS report: outcome, changed files/commit, test evidence, deployment status, and any explicitly deferred items. Do not send progress chatter to BOS during the handoff loop unless approval or a safety decision is required.

## 10. Security and authority matrix

| Action | Worker authority in pilot |
|---|---|
| Read approved repository/task metadata | Allowlisted |
| Create isolated branch / documentation patch | Only after Stage 2 approval |
| Run bounded tests | Allowlisted |
| Write checkpoint/audit through service API | Allowlisted |
| Change its own role, tools, budget, or autonomy stage | Denied |
| Read or export secrets | Denied |
| Merge PR / deploy / production migration | Denied |
| Change exchange permissions or send orders | Denied |
| Withdraw funds / live trading | Denied |
| Spend paid resources / permit overage | Denied |

Kill switch must prevent new claims, fence active workers, preserve checkpoints, and emit an audit event. BOS approval remains required for sensitive actions.

## 11. Implementation milestones

### M0 — Protocol and evidence (Stage 0/1)
- agree canonical task/checkpoint schema
- define legal transitions and invariants
- define audit event vocabulary and provenance
- write deterministic state-machine and serialization tests
- verify current canonical NEXUS queue/runtime before integration

**Exit:** schema/protocol review by Divisi 01 and Divisi 05; no production mutation.

### M1 — Persistence adapter (Stage 1)
- implement atomic checkpoint + task transition + audit persistence
- implement lease/fencing/idempotency
- add crash/restart/duplicate-delivery tests
- verify Rp0 database capacity and current project policies

**Exit:** database integration tests pass; security review confirms least privilege.

### M2 — Single-worker resume pilot (Stage 2)
- one low-risk read-only/documentation task
- isolated branch, concurrency one, bounded deadline and retries
- worker yields before timeout and next invocation resumes
- no merge, deployment, production mutation, or financial actions

**Exit:** repeated forced-timeout/restart drills pass; QA signs evidence.

### M3 — Controlled task execution (Stage 2/3 proposal)
- allowlisted low-risk code tasks
- independent QA/review gate
- human approval queue and kill-switch drill
- metrics for completion, retry, latency, stale claims, and cost

**Exit:** separate approval before any wider autonomy.

## 12. Required acceptance tests

1. Soft-deadline yield resumes at the exact next incomplete step.
2. Duplicate checkpoint submission is idempotent.
3. Duplicate claim cannot create concurrent ownership.
4. Expired lease rejects stale worker writes via fencing.
5. Crash between artifact and checkpoint persistence recovers consistently.
6. Restart does not lose task, checkpoint, or audit history.
7. Stale instruction/context hash triggers targeted revalidation.
8. Retry exhaustion dead-letters and records a concise blocker.
9. Kill switch stops new claims and fences active workers.
10. Completion is impossible without all required evidence and approvals.
11. No secret material appears in checkpoint, logs, or artifacts.
12. Pilot enforces concurrency=1 and paid spend=0.

## 13. Current verified boundary and next action

As of 2026-12-05, the existing NEXUS scheduler/worker is not proof of a general-purpose cross-session coding worker. The current audit found a narrow allowlist and no deployed Paper Trading ledger; the Paper Trading P0 work is separately tracked in issue #315. Do not broaden the worker allowlist or combine this task with Paper Trading implementation.

**Next action:** Divisi 06 inspects the current canonical queue schema, worker claim/finalize code, and deployed Edge Function entry points; map this protocol onto existing contracts without creating a parallel queue. Divisi 07 reviews checkpoint provenance/versioning. Divisi 01 and 05 review the protocol before any migration or worker activation.

## 14. Evidence and deployment status

- Issue: https://github.com/rohman35819/radar-ai-v2/issues/339
- This document is a design artifact on an isolated branch.
- No migration, worker, scheduler, permission, production setting, or deployment was changed by this document.
- No automatic ChatGPT session creation/resumption is claimed.


## 6 Dec 2026 audit addendum — implementation and production boundary

- PR #346 merged the multi-division implementation into `develop` at `3571c375`; it did not reach `main` or Supabase production.
- PR #349 merged to `develop` at `d45d46d2171a36068be5dbaee469db53203109fc`; tested PR head `3d8b65445a5111367f104b99e44f3248c334a925` passed 614/614 Node tests, 60 Python tests (8 skipped), strict TypeScript/Deno, disposable PostgreSQL 16 full migration/smoke chain, Branch Source Policy, Gitleaks and Trivy.
- Live state verified read-only: `nexus-chat` v28, `nexus-agent-runtime` v19, `nexus-scheduled-worker` v14, `agent-platform-overview` v1, `nexus-quant-agent` v3; cron every minute, last five runs succeeded; worker enabled, pause=false, kill_switch=false, budget USD 0, concurrency 1, autonomy stage 1. Live allowlist is only `system.healthcheck`, `knowledge.ingest`, `quant.analyze`. Production migration history ends at `20261204130504`; proposed division tables are absent.
- The develop migration now keeps new agents/charters proposed, preserves Division 04, removes `knowledge.approve`, fails closed on missing approved agents, exposes runtime controls to Divisi 06, retrieves scoped approved memory for Divisi 07, and enforces explicit Quant symbol/timeframe end-to-end.
- Remaining gap: implement a JWT-verified owner approval/disable RPC/action for one agent at a time, with capability checks, required reason and immutable audit. Until then, do not promote proposed agents.
- No production migration, Edge deployment, agent approval, paid spend, order or withdrawal was performed. Production activation requires separate explicit BOS approval.


## APM integration boundary — 6 December 2026

The APM implementation remains an isolated, simulation-only vertical slice. The live canonical worker is active, but its current task allowlist is only `system.healthcheck`, `knowledge.ingest`, and `quant.analyze`; APM task types are not admitted. The APM worker-path adapter is a contract test, not a scheduler connection. The testnet drill remains blocked by absent `RADAR_TESTNET_API_KEY` / `RADAR_TESTNET_API_SECRET`; no order was sent and no credential was requested or stored. Do not connect APM to the live worker or enable trading without the Divisi 01/05 review gates and explicit BOS approval.
