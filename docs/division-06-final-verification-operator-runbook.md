# Divisi 06 — Final Verification Operator Runbook (READ-ONLY, NOT EXECUTED)

> Issue #243 / PR #491 / exact commit `319c018a773adfecb2e0511ed0ba2147166f3799`.
> Target project: `radar-nexus-core` (ref `zhvznjcsxrtybqcpbryu`).
> **For authorized BOS operator only. No secret, token, service-role key or
> password via chat, Git, issue, PR or log.** This agent has NO production
> read-only access and has NOT executed any step below; all results remain
> `NOT VERIFIABLE / NOT EXECUTED` until the operator fills the evidence table.

## 0. Decision rules

| Verdict | Meaning |
|---|---|
| **VERIFIED** | Exact value/digest/source observed from authorized read-only production access and matches canonical baseline; timestamp + evidence recorded. |
| **MISMATCH** | Observed value/digest/source differs from canonical baseline or documented control snapshot; **STOP**, report `CONFIG_DRIFT`/`SOURCE_DRIFT`, do not auto-correct. |
| **NOT VERIFIABLE** | Authorized read-only access unavailable or endpoint/scope insufficient; never infer from docs or CI. |

## 1. Prepare read-only access (outside chat)

Follow `docs/division-06-supabase-readonly-access-procedure.md` §1–§2:
- Create/read a read-only Supabase Management PAT or SSO session scoped to
  `radar-nexus-core` (no write, no `service_role`, no Vault decrypt, no full
  `token_hash`).
- Inject locally without argv/history echo:
  ```bash
  set +o history
  read -rs SUPABASE_MGMT_TOKEN
  export SUPABASE_PROJECT_REF=zhvznjcsxrtybqcpbryu
  ```
- All outputs go to a local file outside the repository; strip anything
  token-like before sharing. **Record token name, scope summary and creation
  timestamp — never the token value.**

## 2. Ten-row source parity checklist (operator fills)

Canonical local references at commit `319c018`:
- `supabase/functions/nexus-scheduled-worker/index.ts` (canonical `76189bcd`)
- `supabase/functions/nexus-agent-runtime/index.ts` + `supabase/functions/_shared/neurales/index.mjs` (`main` `472046ca`)
- `supabase/config.toml` (`[functions.nexus-scheduled-worker] verify_jwt=false`)

Operator steps:
1. Supabase Dashboard → Edge Functions → record active version, `verify_jwt`, bundle SHA-256 for `nexus-scheduled-worker` and `nexus-agent-runtime` (or use Management API read endpoints allowed by the token; if source export is available, download to a local file outside the repo and run `sha256sum`).
2. Diff exported source against the canonical local files (`diff -u`); record only the verdict and diff summary, not secret-bearing bodies.
3. Fill every row below with **VERIFIED / MISMATCH / NOT VERIFIABLE** plus timestamp UTC and evidence digest:

Each row includes the exact read-only command/query, expected result, evidence
artifact, `timestamp_utc`, `digest`, and verdict (**VERIFIED / MISMATCH /
NOT VERIFIABLE**). Use `scripts/nexus-final-verification-operator-template.sh`
to capture the output skeleton; the operator fills verdicts from observed output.

| # | Check & read-only command/query | Expected result | Evidence artifact | Verdict | timestamp_utc | digest |
|---|---|---|---|---|---|---|
| 1 | Dashboard: Account Settings → Access Tokens → verify read-only scope only for `zhvznjcsxrtybqcpbryu` | Read-only, no write/service-role/Vault decrypt | Token name + scope summary (NO value) | _NOT VERIFIABLE_ | _fill_ | _N/A_ |
| 2 | `curl -fsS -H "Authorization: Bearer $SUPABASE_MGMT_TOKEN" https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/functions/nexus-scheduled-worker` (or Dashboard → Edge Functions → Versions) | `v15`, `verify_jwt=false` custom token | Version metadata JSON + SHA-256 of exported source bundle | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 3 | Export deployed `nexus-scheduled-worker` source (Dashboard Version History or Management API read endpoint), then `sha256sum <export>` and `diff -u supabase/functions/nexus-scheduled-worker/index.ts <export>` | IDENTIK on POST-only, 64-hex token, `nexus_validate_worker_token`, fixed `worker_tick` 30s forward | Diff summary + SHA-256 | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 4 | `curl -fsS -H "Authorization: Bearer $SUPABASE_MGMT_TOKEN" https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/functions/nexus-agent-runtime` (or Dashboard → Edge Functions → Versions) | `v30`, `verify_jwt=true`, documented bundle `bcd2f385…` | Version metadata JSON + SHA-256 of exported source bundle | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 5 | Export deployed `nexus-agent-runtime` + `_shared/neurales/index.mjs`, then `sha256sum` and `diff -u` against `main` `472046ca` files | IDENTIK; no added action handlers / no paid provider | Diff summary + SHA-256 | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 6 | §3.1 `select * from nexus.runtime_controls where id = true;` | stage unchanged, `kill_switch=false`, `max_concurrency=1`, `daily_budget_usd=0`, no drift | SQL output + before/after row hash | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 7 | §3.2 `select jobid, jobname, schedule, active, command from cron.job where jobname='nexus-edge-worker-tick';` | `* * * * *`, `active=true`, Vault-backed (no plaintext token) | SQL output (command redacted if needed) | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 8 | §3.3 queue status breakdown + §3.4 active/expired leases: `select status, count(*), count(*) filter (where attempt_count>0) as retried from nexus.tasks group by status;` and `select status, count(*) from nexus.tasks where (status in ('claimed','running') and lease_expires_at > clock_timestamp()) or (status in ('claimed','running') and lease_expires_at <= clock_timestamp()) group by status;` | explicit counts for pending (`queued`), processing (`claimed`/`running` unexpired), completed (`succeeded`), `failed`, retry (`queued` with `attempt_count>0`), `dead_letter`, `cancelled`; expired processing leases = 0; active leases `<=1` | SQL output + status counts | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 9 | §3.5 `select created_at, action, outcome, entity_id, actor_id from nexus.audit_events where action in (...) order by created_at desc limit 50;` plus before/after `count(*)` on `nexus.tasks`/`nexus.audit_events` and `max(created_at)` audit timestamp | append-only chain intact; task stages `task.enqueue/claim/start/heartbeat/finish/lease_expired/deadline_expired/cancel/worker.tick` present; before=after counts unchanged; audit persistence timestamp recorded | SQL output + counts + max audit timestamp | _NOT VERIFIABLE_ | _fill_ | _fill_ |
| 10 | Dashboard → Access Tokens → Revoke token; confirm revocation timestamp | Token revoked; no token value in chat/Git/PR/issue/log | Revocation timestamp + operator role | _NOT VERIFIABLE_ | _fill_ | _N/A_ |

> If a Management API read endpoint does not expose source bodies for the
> operator's token scope, use Supabase Dashboard → Edge Functions → Version
> History → export/download source; do **not** guess endpoints or elevate scope.

## 3. Read-only SQL (run in Supabase SQL Editor or read-only `psql`)

Exact queries and disposable validation evidence: `docs/division-06-production-readonly-verification.md`,
`docs/division-06-parity-verification-checklist.md`. Wrap in a read-only transaction:

```sql
begin transaction read only;
-- 3.1 controls
select * from nexus.runtime_controls where id = true;
-- 3.2 cron (requires pg_cron in production; NOT AVAILABLE in plain disposable PG)
select jobid, jobname, schedule, active, command
from cron.job where jobname = 'nexus-edge-worker-tick';
-- 3.3 queue status breakdown (pending/processing/completed/failed/retry/dead-letter)
select status, task_type, count(*),
       count(*) filter (where attempt_count > 0) as retried,
       min(created_at), max(updated_at)
from nexus.tasks group by status, task_type order by status, task_type;
-- 3.4 active vs expired processing leases (active <= 1, expired = 0)
select status, count(*) filter (where lease_expires_at > clock_timestamp()) as active,
       count(*) filter (where lease_expires_at <= clock_timestamp()) as expired
from nexus.tasks where status in ('claimed','running') group by status;
-- 3.5 audit chain and persistence (metadata only)
select created_at, action, outcome, entity_id, actor_id
from nexus.audit_events
where action in ('task.enqueue','task.claim','task.start','task.heartbeat','task.finish',
                 'worker.tick','task.lease_expired','task.deadline_expired','task.finish.denied',
                 'task.cancel','runtime_controls.update','worker_token.rotate')
order by created_at desc limit 50;
select (select count(*) from nexus.tasks) as tasks,
       (select count(*) from nexus.audit_events) as audits,
       (select max(created_at) from nexus.audit_events) as last_audit_at;
-- 3.6 worker token metadata ONLY (no full hash)
select enabled, created_by, created_at, updated_at,
       left(token_hash, 8) as hash_prefix
from nexus.worker_tokens where id = true;
rollback;
```

Disposable validation (25 Dec, PostgreSQL 18.7, canonical 0001..0008 + 0011):
§3.1/§3.3/§3.4/§3.5/§3.6 clean with **zero writes** (`tasks=0`,
`audit_events=1`, `runtime_controls=1` unchanged); §3.2 requires `pg_cron`.

## 4. Token revocation evidence (operator fills)

1. Supabase Dashboard → Account Settings → Access Tokens → Revoke
   `radar-div06-issue243-readonly-20261225` (or actual token name).
2. Record: token name, scope summary, created UTC, revoked UTC, operator role,
   confirmation no token value was copied into chat/Git/PR/issue/log.
3. **Current evidence in this session: NOT APPLICABLE — no Management token was
   ever issued or used; no revocation to record.**

## 5. Gates before PR #491 merge, pilot or deploy

1. Rows 1–10 = **VERIFIED** (no unresolved MISMATCH on security-relevant functions).
2. Divisi 01 Security **PASS** on `319c018` using
   `docs/division-06-issue243-div01-security-review-pack.md`.
3. Divisi 05 Independent QA **PASS** on `319c018` using the 15 criteria in
   `docs/division-06-issue243-div05-independent-qa-pack.md`.
4. Explicit BOS approval for: (a) merge PR #491 to `main`; (b) production
   Stage 0 3-cycle pilot (`docs/division-06-stage0-pilot-runbook.md`);
   (c) any deploy/rollback reconciliation
   (`docs/division-06-scheduled-worker-source-drift.md` §4).
5. Metadata-only pilot truth: enqueue/claim/heartbeat/finish write
   `nexus.tasks` metadata and `nexus.audit_events`; pilot is read-only **only**
   with respect to business data.

## 6. PR #491 merge impact, Hostless trigger and rollback

- `docs/division-06-pr491-merge-impact.md`: `git merge-tree --write-tree` clean
  into `origin/main`; 26 conflicts vs `origin/develop`; zero production runtime
  change on merge alone; additive 0025/0026 remain disposable-only
  (`docs/division-06-additive-migrations-justification.md`).
- **Hostless trigger verified:** `.github/workflows/hostless-deployment-monitor.yml`
  triggers on `push: branches: [main]` and schedule `*/5 * * * *`; it uses
  `HOSTLESS_API_KEY` read-only deployments metadata check, but a push to `main`
  can coincide with external Hostless build/deploy. Therefore merge is held
  pending explicit BOS approval.
- **Rollback:** revert PR #491 commits on `main` (no DB/RLS/permission/secret
  state to reverse); if a later authorized Edge deploy occurs, use Supabase
  version history per drift runbook §4.6 and verify digest against §2 backup.
