# Divisi 06 — Supabase Management Read-Only Access Procedure (Operator-Run)

> Issue #243 / PR #491 / 25 December 2026. Prepared for an **authorized BOS
> operator**. **BOS must NOT paste any secret, token, service-role key or
> password into chat, Git, issues, logs or documents.** This agent has NOT
> obtained or used any production Management credential.

## 1. Principle of least privilege

- Use a **read-only** Supabase Management personal access token (PAT) or SSO
  session owned by the authorized BOS operator, scoped only to project
  `radar-nexus-core` (ref `zhvznjcsxrtybqcpbryu`).
- Required read scopes only: Edge Function **metadata and source read**,
  `pg_cron` / `cron.job` read, and read-only SQL on `nexus.runtime_controls`,
  `nexus.tasks`, `nexus.audit_events`, `nexus.task_dependencies`,
  `nexus.worker_tokens` (metadata columns only: `enabled`, `created_by`,
  `created_at`, `updated_at`, `left(token_hash,8)`).
- **Forbidden:** `service_role` key retrieval, `nexus.worker_tokens.token_hash`
  full export, Vault secret decryption, any write/DDL/grant/RLS/control
  mutation, cron schedule mutation, function deploy, or trading/account access.

## 2. Operator acquisition (outside chat)

1. Operator logs into Supabase Dashboard with BOS-authorized account.
2. Account Settings → Access Tokens → create a new token with **read-only**
   scope restricted to `radar-nexus-core`; alternatively use an existing
   organization SSO read-only role. Name it e.g.
   `radar-div06-issue243-readonly-20261225`.
3. Store the token only in the operator's local secret store / environment
   variable (e.g. shell `read -rs SUPABASE_MGMT_TOKEN` or OS keyring).
   **Never echo it**, never write it to a file inside the repository, never
   include it in chat, PR, issue or log.
4. After verification, revoke the token from Supabase Dashboard and record the
   revocation timestamp in Issue #243.

## 3. Safe invocation pattern (no secret on command line or in logs)

```bash
# Operator-only: token enters via stdin, never via argv or chat
read -rs SUPABASE_MGMT_TOKEN
export SUPABASE_PROJECT_REF=zhvznjcsxrtybqcpbryu
# Management API read-only calls use header: Authorization: Bearer "$SUPABASE_MGMT_TOKEN"
# Output is piped to a sanitized file outside the repo; redact any token-like string before sharing.
```

- Do **not** pass the token as a URL query parameter or in a shell command
  recorded in history (`set +o history` for the operator shell session).
- Save evidence as digests, version numbers, timestamps and audit event IDs —
  not raw source bodies containing secrets (Edge Function source should be
  diffed locally and only the diff/digest recorded).

## 4. Verification package to execute with this access

1. `docs/division-06-production-readonly-verification.md` — exact read-only SQL
   and function version/digest checks (NOT EXECUTED so far).
2. `docs/division-06-source-parity-matrix.md` — fill `TIDAK DAPAT DIVERIFIKASI`
   cells for deployed `nexus-scheduled-worker` v15 and `nexus-agent-runtime` v30
   with observed digests and IDENTIK / BERBEDA verdicts.
3. `docs/division-06-scheduled-worker-source-drift.md` §4.5 — post-check
   assertion of zero config drift and zero side effect.

## 5. Abort conditions

Stop immediately and revoke the token if:
- requested scope requires write/service-role/Vault decrypt access;
- any secret or full worker-token hash appears in command output;
- `runtime_controls` differs from the documented baseline (report
  `CONFIG_DRIFT`, do not auto-correct);
- any unexpected task or audit mutation occurs during verification.

## 6. Evidence record template (no secrets)

| Item | Value | Timestamp UTC | Operator role |
|---|---|---|---|
| Management token scope | read-only PAT, project `zhvznjcsxrtybqcpbryu` | _fill_ | _fill_ |
| `nexus-scheduled-worker` version / SHA-256 / parity | _fill_ | _fill_ | _fill_ |
| `nexus-agent-runtime` version / SHA-256 / parity | _fill_ | _fill_ | _fill_ |
| `runtime_controls` / `cron.job` / queue / audit | _fill_ | _fill_ | _fill_ |
| Token revoked | yes/no + timestamp | _fill_ | _fill_ |

Status while unfilled: **BLOCKED — no authorized read-only Management access in
this session.**
