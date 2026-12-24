# Divisi 01 — Security Review Package (Issue #243 / PR #491)

> Reviewer role: Divisi 01 Security & Reliability. **Status: BLOCKED — NO INDEPENDENT REVIEWER AVAILABLE.**
> Do not mark approved until a genuinely separate reviewer/tool records findings.
> Lead self-review and automated scans are not Divisi 01 sign-off.

### Reviewer availability verification (24 December 2026)
- `gh api repos/rohman35819/radar-ai-v2/collaborators` → only `rohman35819` (BOS/lead; not independent).
- `gh api repos/rohman35819/radar-ai-v2/teams` → `403 Resource not accessible by personal access token`; no team identity verifiable.
- Repository `CODEOWNERS`: absent.
- Recent PR review history (#471, #473, #491, #380, #321): zero submitted reviews by a separate identity.
- **Conclusion:** no authorized independent Divisi 01 reviewer identity exists in GitHub access available here. Reviewer role, reviewed SHA, findings and verdict: **NOT RECORDED / BLOCKED**. Do not invent approval.

## Scope to review

| Area | Exact location | Control to verify |
|---|---|---|
| Worker token auth | `supabase/functions/nexus-scheduled-worker/index.ts` (ported from `76189bcd`), `supabase/nexus-migrations/20261128_0005_nexus_worker_token_validation.sql` | 64-hex `x-nexus-worker-token`, SHA-256 hash-only `nexus.worker_tokens`, `verify_jwt=false` custom auth in `supabase/config.toml`, no token in repo/logs/audit |
| Cron / Vault transport | `supabase/nexus-migrations/20261204_0007_nexus_worker_lifecycle_edge_scheduler.sql` (lines 301–340) | `pg_cron` → `pg_net` → Vault `nexus_project_url`/`nexus_worker_token`, bounded 10s HTTP timeout, no token in `cron.job` plaintext, retired SQL worker unscheduled |
| RPC least privilege | `20261127_0001`, `0002`, `0004`, `0005`, `0007`, `0008`, `0011`, `20261223_0025_nexus_task_cancellation.sql` | `SECURITY DEFINER`, fixed `search_path`, `revoke all ... from public, anon, authenticated`, `grant execute ... to service_role`; `nexus_sql_worker_tick()` revoked from all roles |
| Data boundary | `20261127_0001` | `nexus` schema revoked from `public, anon, authenticated`; RLS ENABLED + FORCED on private tables; owner-scoped overview keeps global single-owner guard intact |
| Runtime controls | `20261128_0004` | `daily_budget_usd` strictly 0, `max_concurrency` 0..1, `autonomy_stage` 0..1, `worker_enabled` cannot be true while paused/kill-switched/concurrency≠1 |
| Stage 0 allowlist | `20261204_0007` `nexus_claim_task`, `supabase/functions/nexus-agent-runtime/index.ts` | Stage 0 claims only `system.healthcheck` + `observe`; no LLM, no external fetch, no trading/order/withdrawal/private Binance |
| Cancellation safety | `20261223_0025_nexus_task_cancellation.sql` | Service-role-only, optional fencing check, sanitized reason (`[^[:print:]]` → space, <=500), append-only `task.cancel` audit, works under Kill Switch as operator stop |
| Source drift | `docs/division-06-scheduled-worker-source-drift.md`, `docs/division-06-source-parity-matrix.md` | Ported `main` source is canonical `76189bcd`; exact deployed v15 parity NOT verified. Must be checked with authorized read-only fetch before any deploy |
| Production read-only verification | `docs/division-06-production-readonly-verification.md` | Operator procedure only; **NOT EXECUTED** in this session; no secret/token request via chat |

## Required review deliverables (to be recorded in PR #491 / Issue #243)

1. Verdict per area above: PASS / FINDING (critical/high/medium/low) / NOT VERIFIABLE.
2. Confirmation no secret, token, private key, owner data or raw error leaks into
   task payloads, audit metadata, logs or repository files.
3. Confirmation `nexus_cancel_task` and `nexus_set_runtime_controls` cannot be
   invoked by `anon`/`authenticated` and cannot weaken Kill Switch or autonomy.
4. Confirmation the Stage 0 path cannot trigger LLM, trading, order, withdrawal,
   paper trading, RLS/permission change or paid spend.
5. Exact reviewer identity/role, commit SHA reviewed, commands/evidence and
   timestamp. If Divisi 01 reviewers are unavailable, report **BLOCKED** — do
   not infer approval from CI or lead self-review.

## Automated controls already passing on exact head (not a substitute for review)

- Gitleaks: SUCCESS; Trivy filesystem scan: SUCCESS (PR #491).
- Disposable SQL privilege/owner-scope/cancellation/smoke checks: PASS locally
  and in exact-head CI `test` job.
