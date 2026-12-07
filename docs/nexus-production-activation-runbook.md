# NEXUS production activation runbook — 7 December 2026

Status: **PREPARED, NOT EXECUTED**. This runbook is the tested, ordered path from the merged `develop` code to a verified live Agent Platform. It must not be executed by an automated agent without explicit BOS approval and a trusted Supabase session. Nothing in this document authorizes trading, orders, withdrawals, paid services, permission changes or weakening RLS/authentication.

### Owner-dispatched workflow (authorized 7 December 2026)

`.github/workflows/nexus-agent-platform-activation.yml` implements steps 2, 3 and 8 with `workflow_dispatch` actions `verify | apply | deploy | rollback`. It is gated by `environment: production-activation`, an exact pinned source SHA (`cf7354b0…`), checksum verification of every SQL/Edge source file, a one-time `ACTIVATE_AGENT_PLATFORM` confirmation and a 10-500 character reason for mutating actions. Required repository secrets: `SUPABASE_DB_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`. The workflow deliberately has no `owner_subject` input and never calls `nexus_owner_agent_decision`: agent promotion in steps 4-5 remains a JWT-verified NEXUS chat action. Before dispatch, an administrator should add required reviewers to the `production-activation` environment.

## 0. Scope and current verified state

- Repository: `rohman35819/radar-ai-v2`. Integration branch after PRs #356-#361: `develop` `bdc68d89`.
- Migrations ready (disposable CI 46/46 PASS, npm 635/635 PASS):
  1. `supabase/nexus-migrations/20261207_0011_nexus_owner_scoped_platform_overview.sql`
  2. `supabase/nexus-migrations/20261207_0012_nexus_task_evaluation.sql`
  3. `supabase/nexus-migrations/20261207_0013_nexus_skill_registry.sql`
  4. `supabase/nexus-migrations/20261207_0014_nexus_agent_approval_gate.sql`
- Edge Function sources ready: `supabase/functions/nexus-chat/` (including `platform-status.mjs`), `supabase/functions/nexus-agent-runtime/` (including `division-executors.mjs` and `task-evaluation.mjs`).
- Production `radar-nexus-core` today: only Division 04 is approved and only the quant dispatch path is live. The new migrations are **not applied** and the new Edge sources are **not deployed**. Do not claim eight connected divisions until steps 1-7 below are verified.

## 1. Prerequisites (owner-controlled)

1. Obtain a Supabase CLI on a supported OS, or use the Supabase dashboard SQL editor with a trusted session. The Termux/Android CLI in this session cannot run (`Unsupported platform: android`) and no Supabase credentials are present here.
2. Confirm the target project is `radar-nexus-core` and that service-role credentials remain server-only. Never paste keys into chat, repository, frontend or logs.
3. Take a logical backup/snapshot before applying anything. Record the pre-change `nexus.agents` status list and a checksum of each migration file.
4. Confirm runtime controls remain fail-closed: `worker_enabled` unchanged, `paused`/`kill_switch` unchanged, `daily_budget_usd = 0`, `max_concurrency = 1`, `autonomy_stage` unchanged.
5. Confirm live trading OFF, no order endpoint registered in NEXUS, withdrawals prohibited, anonymous NEXUS login unchanged.

## 2. Apply migrations, in order

Apply each file once, in the exact order above, inside a transaction-capable SQL session. Stop on the first error; do not skip a file.

Verification after all four:

```sql
select proname from pg_proc
where proname in (
  'nexus_owner_scoped_platform_overview','nexus_record_task_evaluation',
  'nexus_task_evaluations','nexus_evaluation_report_by_correlation',
  'nexus_skill_catalog','nexus_bootstrap_owner_subject',
  'nexus_owner_agent_decision','nexus_agent_registry_report'
)
order by proname;
-- expected: 8 rows

select count(*) from nexus.agents where division_code ~ '^0[1-8]$';          -- expected 8
select count(*) from nexus.skills where name ~ '^division-0[1-8]:' and status='approved'; -- expected 8
select count(*) from nexus.owner_subject_registry;                            -- expected 0 (gate closed)
select count(*) from nexus.agents where status='approved';                     -- expected 1 (Division 04)
```

Confirm privileges were not weakened:

```sql
select grantee, privilege_type from information_schema.role_table_grants
where table_schema='nexus' and table_name in ('agents','skills','tasks','audit_events','owner_subject_registry')
  and grantee in ('anon','authenticated','PUBLIC');
-- expected: 0 rows
```

## 3. Deploy Edge Functions

Deploy `nexus-chat` and `nexus-agent-runtime` from the exact `develop` merge SHA `bdc68d89`. Both must keep `verify_jwt=true`. Confirm the deployed source contains:

- `nexus-chat`: import of `buildPlatformSnapshot`/`guardPlatformClaims`, actions `agent_registry`, `agent_decision`, `owner_bootstrap`, `skill_catalog`, `evaluation_report`.
- `nexus-agent-runtime`: `task-evaluation.mjs` import and the `nexus_record_task_evaluation` call after `nexus_save_task_result`.

Record deployed function versions and SHA in the project documentation. Do not infer Hostless Build/LIVE from an Edge deployment.

## 4. Bootstrap exactly one owner subject

From an authenticated NEXUS session belonging to BOS, call action `owner_bootstrap` with `confirmation: "BOOTSTRAP_OWNER"` and a bounded reason. The server derives the subject from `auth.getUser()`; no subject may be supplied in JSON. Verify:

```sql
select assurance_level, status, granted_by from nexus.owner_subject_registry;
-- expected: one row, anonymous_jwt, active, bootstrap
```

This records possession-based session authentication honestly; it is not MFA or verified human identity. A second anonymous account must be rejected with `42501`.

## 5. Promote Division 06 and 07 first, then the rest (owner decision only)

Use `agent_registry` to read the governed report, then `agent_decision` once per agent with `expected_version` from that report and a concrete reason. Required order: `06`, `07`, then `01`, `02`, `03`, `05`, `08`. Division 04 is already approved and must not be re-approved.

Never promote an agent whose `capability_manifest` contains `merge_code`, `deploy`, `change_permissions`, `read_secrets`, `execute_trade`, `withdraw`, or `activate_paid_service` as true. Never promote simply to make a dashboard look complete. If any acceptance evidence is missing, keep it `proposed` and record the reason.

Verification:

```sql
select division_code, status from nexus.agents where division_code ~ '^0[1-8]$' order by division_code;
select metadata->>'decision', metadata->>'division_code', metadata->>'from_status', metadata->>'to_status'
from nexus.audit_events where action='agent.approval_decision' order by created_at desc;
```

## 6. Exercise one safe end-to-end division task

Use the existing read-only orchestration path only. Do not enable a routine schedule and do not submit any order.

1. Call `orchestration_plan` for a bounded `division.healthcheck` goal and verify the returned division/agent matches an approved agent.
2. Dispatch one `division.audit` task through `orchestrate`; record the task id.
3. Confirm the scheduled worker claims/starts/finishes it with owner/task fencing and a `task.result_saved` audit.
4. Read `task_result` and `evaluation_report`; confirm one stored verdict with `evaluator='division-worker-v1'`.
5. Confirm cross-owner isolation by calling the same read RPCs with a second anonymous session; it must fail or return no rows, never another owner's data.

## 7. Verification gates before claiming connection

All must be true:

- `nexus_agent_registry_report` returns eight divisions, with only the divisions explicitly approved by BOS in step 5 showing `approved`.
- One real division task completed and one evaluation row exists for it.
- `nexus_owner_scoped_platform_overview` returns `VERIFIED / OWNER_SCOPED` for BOS and `42501`/partial for a different session — never a platform-wide `UNAVAILABLE`.
- No cross-owner conversation, memory, task, audit or evaluation data is visible.
- Runtime controls, live trading, orders, withdrawals and paid services remain OFF/denied.

If any gate fails, stop, keep the report honest, and revert per step 8.

## 8. Rollback

1. Use `agent_decision` to disable any agent promoted in step 5; leave Division 04 untouched.
2. Redeploy the previous verified `nexus-chat` and `nexus-agent-runtime` versions.
3. Drop, in reverse order, `nexus_owner_agent_decision`, `nexus_agent_registry_report`, `nexus_bootstrap_owner_subject`, `nexus_evaluation_report_by_correlation`, `nexus_task_evaluations`, `nexus_record_task_evaluation`, `nexus_skill_catalog`, `nexus_owner_scoped_platform_overview`; drop the immutable-audit trigger, then `nexus.owner_subject_registry`.
4. Revert the `capability_manifest` metadata keys added by migration 0014 only if required. Do not delete audit rows or task results.
5. Record the rollback SHA/versions and verify no trading/withdrawal path was touched.

## 9. Evidence to record after execution

Project, migration SHAs, applied-at timestamps, Edge Function versions, owner assurance level, approved division list with reasons and actor, task id and evaluation id from step 6, cross-owner denial proof, and the final honest statement of which divisions are live. Until this evidence exists, the correct status is: **connected in code, not live**.
