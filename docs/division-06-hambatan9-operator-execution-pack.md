# Divisi 06 — Hambatan 9: Operator Read-Only Execution Pack (READY TO HAND OVER)

> Exact baseline: **`8a0503cc6681cdd9fa66fabdf0b440f7af2589cc`** (PR #491).
> Target: `radar-nexus-core` (`zhvznjcsxrtybqcpbryu`).
> Source of commands: `docs/division-06-final-verification-operator-runbook.md`,
> `scripts/nexus-final-verification-operator-template.sh`.
> **For authorized BOS operator only. No secret, token, service-role key or
> password via chat, Git, issue, PR or log. No production mutation.** This agent
> has NOT executed any check; every result below is `NOT VERIFIABLE / NOT EXECUTED`.

## Operator identity & session (operator fills)

| Field | Value |
|---|---|
| Operator role / identity | _fill_ |
| Authorization reference (BOS instruction) | _fill_ |
| Management token name + read-only scope (NO value) | _fill_ |
| Execution start UTC / end UTC | _fill_ |
| Local evidence file path (outside repo) | _fill_ |

## Prasyarat akses minimum (operator)

- BOS-authorized read-only Supabase Management PAT/SSO scoped only to
  `radar-nexus-core` (`zhvznjcsxrtybqcpbryu`), with Edge Function metadata/source
  read and read-only SQL access to `nexus.runtime_controls`, `nexus.tasks`,
  `nexus.audit_events`, `nexus.task_dependencies`, `nexus.worker_tokens`
  (metadata columns only) and `cron.job`.
- **Tidak boleh:** write/DDL/grant/RLS/control mutation, `service_role` key
  retrieval, Vault secret decryption, full `token_hash` export, or token/secret
  transmission via chat, Git, issue or PR.
- Local directory outside the repository for evidence files and exported source
  bundles; token injected via `read -rs` (never argv/history).
- Authority to revoke the read-only token immediately after row 10.

## Safe setup (operator only)

```bash
set +o history
read -rs SUPABASE_MGMT_TOKEN
export SUPABASE_MGMT_TOKEN SUPABASE_PROJECT_REF=zhvznjcsxrtybqcpbryu
# optional read-only DB role URL:
# export NEXUS_VERIFY_PG_URL='postgresql://<read-only-role>@...'
# optional operator-exported source files:
# export NEXUS_EXPORTED_SCHEDULED=/secure/path/scheduled-worker.ts
# export NEXUS_EXPORTED_RUNTIME=/secure/path/agent-runtime.ts
bash scripts/nexus-final-verification-operator-template.sh > /secure/path/evidence.txt
```

Hard rules: GET-only Management calls; SQL inside `begin transaction read only; ... rollback;`;
never print/echo token; never read `service_role`, Vault secrets or full `token_hash`;
revoke token immediately after checks (row 10).

## Ten mandatory parity / runtime checks

| # | Tujuan | Perintah / query read-only | Hasil yang harus dikumpulkan | Kriteria PASS / FAIL | Bukti yang harus disimpan | Identitas & waktu operator |
|---|---|---|---|---|---|---|
| 1 | Confirm least-privilege read-only Management access outside chat | Dashboard → Account Settings → Access Tokens: verify scope for `zhvznjcsxrtybqcpbryu` only | Token name, scope summary, no token value | **PASS:** read-only scope, no write/service-role/Vault decrypt. **FAIL:** broader scope or token exposed | Scope screenshot/summary (redacted), creation UTC | _fill_ |
| 2 | Verify deployed `nexus-scheduled-worker` version and custom-auth flag | `curl -fsS -H "Authorization: Bearer $SUPABASE_MGMT_TOKEN" https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/functions/nexus-scheduled-worker` (or Dashboard → Edge Functions → Versions) | Active version, `verify_jwt`, bundle SHA-256 | **PASS:** v15, `verify_jwt=false` custom-token contract, digest recorded. **FAIL/MISMATCH:** other version/flag | Metadata JSON (redacted), SHA-256, UTC | _fill_ |
| 3 | Verify deployed `nexus-scheduled-worker` source parity vs canonical `76189bcd` | Export source via Dashboard Version History/API; `sha256sum <export>`; `diff -u supabase/functions/nexus-scheduled-worker/index.ts <export>` | Diff summary + SHA-256; POST-only, 64-hex token, `nexus_validate_worker_token`, fixed `worker_tick` 30s forward | **PASS (VERIFIED):** IDENTIK. **FAIL (MISMATCH):** any security-relevant functional delta (stop and report) | Diff summary, digest, UTC | _fill_ |
| 4 | Verify deployed `nexus-agent-runtime` version and JWT flag | `curl -fsS -H "Authorization: Bearer $SUPABASE_MGMT_TOKEN" https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/functions/nexus-agent-runtime` (or Dashboard Versions) | Active version, `verify_jwt`, bundle SHA-256 | **PASS:** v30, `verify_jwt=true`, documented `bcd2f385…` or justified delta. **FAIL/MISMATCH:** other version/flag | Metadata JSON, SHA-256, UTC | _fill_ |
| 5 | Verify deployed `nexus-agent-runtime` + `_shared/neurales` vs `main` `472046ca` | Export source; `sha256sum`; `diff -u <(git show main:supabase/functions/nexus-agent-runtime/index.ts) <export>` | Diff summary + digest; no added action handlers / no paid provider | **PASS (VERIFIED):** IDENTIK. **FAIL (MISMATCH):** added handlers, paid provider, or changed allowlist | Diff summary, digest, UTC | _fill_ |
| 6 | Verify `runtime_controls` (no config drift) | `begin transaction read only; select * from nexus.runtime_controls where id = true; rollback;` | `worker_enabled`, `paused`, `kill_switch`, `autonomy_stage`, `max_concurrency`, `daily_budget_usd`, `updated_at` | **PASS:** matches documented baseline (stage unchanged, `kill_switch=false`, `max_concurrency=1`, `daily_budget_usd=0`). **FAIL:** `CONFIG_DRIFT` (do not auto-correct) | SQL output + row hash + UTC | _fill_ |
| 7 | Verify `cron.job` scheduler presence/cadence | `begin transaction read only; select jobid, jobname, schedule, active, command from cron.job where jobname='nexus-edge-worker-tick'; rollback;` | `jobid`, `schedule='* * * * *'`, `active`, Vault-backed command (redact if needed) | **PASS:** active 1-minute Vault-backed job, no plaintext token. **FAIL:** missing/inactive/plaintext token | Redacted SQL output + UTC | _fill_ |
| 8 | Verify queue status breakdown (pending/processing/completed/failed/retry/dead-letter) and leases | `begin transaction read only; select status, task_type, count(*), count(*) filter (where attempt_count>0) as retried from nexus.tasks group by status, task_type order by status, task_type; select status, count(*) filter (where lease_expires_at > clock_timestamp()) as active, count(*) filter (where lease_expires_at <= clock_timestamp()) as expired from nexus.tasks where status in ('claimed','running') group by status; rollback;` | Counts for `queued`, `claimed`, `running`, `succeeded`, `failed`, `cancelled`, `dead_letter`, retried `queued`, active vs expired leases | **PASS:** explicit counts captured; active leases `<=1`; expired processing leases `=0`; no orphan tasks. **FAIL:** expired leases or concurrency violation | SQL outputs + UTC | _fill_ |
| 9 | Verify audit log stages and persistence | `begin transaction read only; select created_at, action, outcome, entity_id, actor_id from nexus.audit_events where action in ('task.enqueue','task.claim','task.start','task.heartbeat','task.finish','worker.tick','task.lease_expired','task.deadline_expired','task.finish.denied','task.cancel','runtime_controls.update','worker_token.rotate') order by created_at desc limit 50; select (select count(*) from nexus.tasks) as tasks, (select count(*) from nexus.audit_events) as audits, (select max(created_at) from nexus.audit_events) as last_audit_at; rollback;` | Stage coverage counts, last audit timestamp, before/after counts | **PASS:** task stages present, append-only chain intact, before=after counts unchanged (zero verification side effect). **FAIL:** missing stages or unexpected writes | SQL outputs + counts + `last_audit_at` + UTC | _fill_ |
| 10 | Revoke Management token per security procedure | Dashboard → Account Settings → Access Tokens → Revoke token | Revocation timestamp, operator role, confirmation no token value in chat/Git/PR/issue/log | **PASS:** revoked and timestamp recorded. **FAIL:** token left active | Revocation UTC + operator role + no-leak assertion | _fill_ |

## Consolidated result summary (operator fills)

| Item | VERIFIED | MISMATCH | NOT VERIFIABLE | timestamp_utc | digest / evidence ref |
|---|---:|---:|---:|---|---|
| 1–10 | _fill_ | _fill_ | _fill_ | _fill_ | _fill_ |

## Tata cara melaporkan pemeriksaan yang tidak dapat dijalankan

Jika suatu baris tidak dapat dijalankan, **jangan mengisi PASS dan jangan mengarang nilai**:
1. Tandai verdict `NOT VERIFIABLE` pada baris tersebut.
2. Catat kode alasan: `NO_READ_SCOPE` (izin baca tidak tersedia),
   `ENDPOINT_UNAVAILABLE` (Management API/portion source export tidak tersedia),
   `EXTENSION_MISSING` (mis. `cron.job` tanpa `pg_cron`), `TIMEOUT`, atau
   `OTHER` + uraian singkat (tanpa token/secret).
3. Simpan output/error yang sudah disanitasi (hapus header Authorization, token,
   kredensial, atau `token_hash` penuh) beserta timestamp UTC dan peran operator.
4. Laporkan baris yang `NOT VERIFIABLE` sebagai **blocker** pada Issue #243 / PR #491
   bersama tindakan spesifik yang dibutuhkan; lanjutkan baris lain yang aman.
5. Tetap lakukan pencabutan token (baris 10) meskipun sebagian baris gagal.

**Current status before operator execution: all 10 = `NOT VERIFIABLE / NOT EXECUTED`.**
No production verification is claimed by this agent.
