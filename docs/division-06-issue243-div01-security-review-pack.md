# Divisi 01 — Security Review Package (Issue #243 / PR #491)

> Reviewer role: Divisi 01 Security & Reliability. **Status: BLOCKED — NO INDEPENDENT REVIEWER AVAILABLE.**
> Do not mark approved until a genuinely separate reviewer/tool records findings.
> Lead self-review and automated scans are not Divisi 01 sign-off.

### Exact artifact and change list for review
- PR #491 exact head: **`9c1c1a163edb8ac0a918317621f9ea586dd9248e`** (38 files, +3068/-6).
- Reviewer must inspect: `.github/workflows/test.yml`; `supabase/config.toml`; `supabase/functions/nexus-scheduled-worker/{index.ts,deno.json}`; `supabase/functions/nexus-chat/platform-status.mjs`; `test/nexus-scheduled-worker.test.js`, `test/nexus-platform-status.test.js`; `supabase/nexus-migrations/20261223_0025_nexus_task_cancellation.sql`, `20261225_0026_nexus_dependency_gate.sql`, `20261226_0027_nexus_monitoring_audit.sql`; `supabase/nexus-migrations/tests/20261223_stage0_healthcheck_proof.sql`, `20261223_stage0_restart_recovery.sql`, `20261223_0025_nexus_task_cancellation_smoke.sql`, `20261225_0026_nexus_dependency_gate_smoke.sql`, `20261226_0027_nexus_monitoring_audit_smoke.sql`; `scripts/nexus-stage0-proof.sh`, `scripts/nexus-final-verification-operator-template.sh`; `db/tests/003_nexus_owner_scoped_platform_overview_fixture.sql`; `docs/division-06-*`.
- Cited evidence: exact-head CI, `docs/division-06-source-parity-matrix.md`, `docs/division-06-additive-migrations-justification.md`.

### Threat model (assets, boundaries, threats, mitigations)
| Asset | Trust boundary | Threat | Mitigation / control to verify |
|---|---|---|---|
| `nexus.worker_tokens.token_hash`, Vault `nexus_worker_token` | pg_cron/pg_net → `nexus-scheduled-worker` → `nexus-agent-runtime` | Token theft/replay; token exposed in repo/logs/cron.job | 64-hex format + SHA-256 hash-only table; token only in Vault; `cron.job` references Vault secret; no token in repo, logs, audit; read-only operator procedure (`docs/division-06-supabase-readonly-access-procedure.md`) forbids plaintext token retrieval |
| `nexus.tasks` / `nexus.audit_events` | `anon`/`authenticated` vs `service_role` | Privilege escalation, cross-owner task read, audit tampering | `nexus` schema revoked from public/anon/authenticated; RLS ENABLED+FORCED; RPCs `SECURITY DEFINER`, fixed `search_path`, `service_role`-only EXECUTE; owner-scoped overview guard untouched |
| `nexus.runtime_controls` singleton | Operator controls vs worker | Worker self-enabling, budget >0, concurrency >1, stage escalation | `daily_budget_usd=0` check, `max_concurrency 0..1`, `autonomy_stage 0..1`, `worker_enabled` cannot be true while paused/kill-switched/concurrency≠1; no worker path calls `nexus_set_runtime_controls` |
| Stage 0 execution path | Worker → task executor | Unapproved side effect (LLM, external fetch, trading, order, withdrawal, private Binance) | Stage 0 claim allowlist `system.healthcheck` + `observe`; `nexus-agent-runtime` `ALLOWED_WORKER_TASKS`; plain healthcheck is deterministic string; `daily_budget_usd=0` |
| Lease/fencing/cancellation | Concurrent/stale workers | Duplicate execution, stale finalize, orphan active lease | `fencing_token` increments per claim; start/heartbeat/finish/cancel require matching fence + unexpired lease; `task.*.denied` audit; `nexus_cancel_task` operator stop under Kill Switch |
| Additive 0025/0026 SQL | Production migration (NOT applied) | Overwriting newer deployed claim RPC; secret leakage in cancel reason | Disposable CI only; 0026 derived from canonical 0008 with single added dependency predicate; 0025 sanitizes reason `[^[:print:]]` and truncates <=500; BOS approval + parity verification required before apply |
| Deployed source parity | Production v15/v30 vs `main` | Deployed code differs from reviewable source | Per-file/fungsi matrix `docs/division-06-source-parity-matrix.md`; v15 exact source and v30 byte digest **TIDAK DAPAT DIVERIFIKASI**; operator read-only fetch gate before any deploy |

### Risk findings requiring reviewer judgment
1. **HIGH (open):** deployed `nexus-scheduled-worker` v15 source not fetched; exact parity with canonical `76189bcd` unproven.
2. **HIGH (open):** additive 0026 redefines `public.nexus_claim_task`; applying without checking deployed baseline could overwrite a newer function version. Currently disposable-only.
3. **MEDIUM (open):** no independent reviewer identity available; Divisi 01 sign-off BLOCKED.
4. **LOW (mitigated in disposable tests):** cancellation reason/newline sanitization and bounded worker error strings; verify in production code before pilot.

### Reviewer availability verification (25 December 2026, re-checked)
- `gh api repos/rohman35819/radar-ai-v2/collaborators` → only `rohman35819` (BOS/lead; not independent).
- `gh api repos/rohman35819/radar-ai-v2/contributors` → only `rohman35819`; no separate contributor/reviewer candidate with repository history.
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

## Divisi 01 mandatory PASS/FAIL checklist (reviewer fills; no self-review)

| # | Area to verify | PASS / FAIL / NOT REVIEWED | Bukti (file + baris, test, output, exact SHA) | Temuan kritis / risiko | Rekomendasi perbaikan |
|---|---|---|---|---|---|
| 1 | Secret exposure (no token, service-role key, private key or credential in commit, log, artifact, report) | _NOT REVIEWED (BLOCKED)_ | _fill_ | _fill_ | _fill_ |
| 2 | Owner scoping & cross-owner isolation (`nexus_owner_scoped_platform_overview`, owner-task audit/error references) | _NOT REVIEWED (BLOCKED)_ | _fill_ | _fill_ | _fill_ |
| 3 | Queue & audit access control (`SECURITY DEFINER`, fixed `search_path`, `service_role`-only EXECUTE, RLS FORCE, append-only `nexus.audit_events` trigger 0028) | _NOT REVIEWED (BLOCKED)_ | _fill_ | _fill_ | _fill_ |
| 4 | Kill Switch & Autonomy Stage unchanged (config flags only; no worker path calls `nexus_set_runtime_controls`) | _NOT REVIEWED (BLOCKED)_ | _fill_ | _fill_ | _fill_ |
| 5 | Trading / withdrawal guard (`execute_trade=false`, `paper_trade=false`, `withdraw=false`; no order/private Binance path) | _NOT REVIEWED (BLOCKED)_ | _fill_ | _fill_ | _fill_ |
| 6 | Permission & RLS unchanged without approval (no GRANT/REVOKE/ALTER TABLE/RLS/policy change in PR) | _NOT REVIEWED (BLOCKED)_ | _fill_ | _fill_ | _fill_ |

**Reviewer verdict:** _BLOCKED → PASS / FAIL_ · **Reviewer identity/role:** _fill_ · **Reviewed SHA:** _fill_ · **UTC:** _fill_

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
