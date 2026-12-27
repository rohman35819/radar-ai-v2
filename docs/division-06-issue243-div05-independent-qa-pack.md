# Divisi 05 — Independent QA Package (Issue #243 / PR #491)

> Reviewer role: Divisi 05 QA, Testing & DevOps. **Status: BLOCKED — NO INDEPENDENT REVIEWER AVAILABLE.**
> Lead self-review and green CI are **not** independent QA. Record reviewer
> identity/role, exact SHA and commands before marking approved.

### Exact artifact, architecture and risk context for review
- PR #491 exact head: **`9c1c1a163edb8ac0a918317621f9ea586dd9248e`** (38 files, +3068/-6; 11 structured commits).
- Architecture under test: `pg_cron` (`nexus-edge-worker-tick`, `* * * * *`) → Vault-backed `x-nexus-worker-token` → `nexus-scheduled-worker` (canonical `76189bcd`) → `nexus-agent-runtime` (`action=worker_tick`, service-role) → canonical `nexus` RPCs (`nexus_enqueue_task`, `nexus_claim_task`, `nexus_start_task`, `nexus_heartbeat_task`, `nexus_finish_task`, `nexus_record_worker_tick`, `nexus_cancel_task`, `nexus_set_runtime_controls`) → `nexus.tasks` + `nexus.audit_events`. No ChatGPT/Grok session dependency.
- Key risk findings for QA focus: (1) deployed v15/v30 byte-level parity unverified; (2) additive 0025/0026 disposable-only, never applied to production; (3) 3 disposable cycles ≠ 3 production cycles; (4) no independent reviewer identity available.
- Supporting evidence: `docs/division-06-source-parity-matrix.md`, `docs/division-06-additive-migrations-justification.md`, `docs/division-06-pr491-merge-impact.md`, `docs/division-06-stage0-pilot-runbook.md`, `docs/division-06-hambatan9-monitoring-audit.md`.
- Hambatan 9 additions at exact head: `20261226_0027_nexus_monitoring_audit.sql` + smoke (`task.enqueue` audit, owner-scoped `audit_summary`/`failure_summary`/`recent_errors`/`error_ref`, audit-derived `worker_observed`), `platform-status.mjs` truthful `worker_activity`, +2 Node regression tests.

### Reviewer availability verification (25 December 2026, re-checked)
- `gh api repos/rohman35819/radar-ai-v2/collaborators` → only `rohman35819` (BOS/lead; not independent).
- `gh api repos/rohman35819/radar-ai-v2/contributors` → only `rohman35819`; no separate contributor/reviewer candidate with repository history.
- `gh api repos/rohman35819/radar-ai-v2/teams` → `403`; `CODEOWNERS` absent; recent PR review history contains no separate reviewer identity.
- **Conclusion:** no authorized independent Divisi 05 reviewer identity exists in available GitHub access. Reviewer role, reviewed SHA, findings and verdict: **NOT RECORDED / BLOCKED**. Do not substitute lead self-review.

## Exact artifact under test

- Branch `hotfix/issue243-nexus-queue-reconcile` → PR #491 (`main`).
- Baseline `main` `1e6402ac652e49a0201abf39be2e309f8a3efa5b`.
- Commit SHA: **fill exact pushed head SHA in review record** (previous checkpoint `b93d838bbc8c2bcf6301a84c4ac306f66bde3975`; new commit will be recorded on push).

## Independent reproduction (disposable local PostgreSQL 16/18)

```bash
# Fresh disposable DB and roles (never production)
PGHOST=127.0.0.1 PGPORT=55432 PGUSER=radar_test NEXUS_PROOF_APPLY_CHAIN=1 \
  bash scripts/nexus-stage0-proof.sh
# Optional real restart proof (local pg_ctl only):
PGHOST=127.0.0.1 PGPORT=55432 PGUSER=radar_test NEXUS_PROOF_APPLY_CHAIN=1 \
  NEXUS_PROOF_PG_CTL=pg_ctl NEXUS_PROOF_PGDATA=<disposable-pgdata> \
  bash scripts/nexus-stage0-proof.sh
npm test
```

Safety guard: `scripts/nexus-stage0-proof.sh` refuses any non-local `PGHOST`
and refuses `NEXUS_PROOF_ALLOW_REMOTE=1`.

## Mandatory acceptance checklist — 15 executable QA criteria (reviewer fills)

Default `Actual result = NOT REVIEWED`, `PASS/FAIL = NOT REVIEWED (BLOCKED)`.
All steps are runnable on disposable PostgreSQL 16/18 using the commands above;
do not substitute lead self-review or CI for independent execution.

| No | Langkah pemeriksaan | Expected result | Actual result | Bukti | PASS/FAIL | Reviewer |
|---|---|---|---|---|---|---|
| 1 | Run `scripts/nexus-stage0-proof.sh`; inspect audit rows for first `system.healthcheck` cycle (`task.claim`, `task.start`, `task.heartbeat`, `task.finish`, `worker.tick`) | Task `succeeded`, `attempt_count=1`, lease cleared, 4 task audit events + 1 tick | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 2 | From the same run, count `worker.tick success` and distinct `stage0-healthcheck-ok-cycle-*` tasks | `worker.tick success=3`; 3 distinct completed healthcheck cycles (disposable, NOT production) | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 3 | Run runner with `NEXUS_PROOF_PG_CTL=pg_ctl NEXUS_PROOF_PGDATA=<disposable>`; inspect `stage0-proof-restart-recovery` before/after restart | Real `pg_ctl restart`; task recovered with higher `fencing_token`, pre-restart audit intact, finalized `succeeded`, no task loss | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 4 | Inspect `$lease_expiry_dead_letter` and `$lease_recovery_and_fencing` blocks / `20261204_0007` smoke output | `task.lease_expired` audit; `max_attempts=1` → `dead_letter`; `max_attempts=2` → requeue with backoff and reclaim | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 5 | Run runner concurrency race step + idempotency conflict check in `20261223_0025` smoke | Same `(requested_by, idempotency_key)` returns same ID; conflicting input raises `P0001`; 1 claim out of 2 concurrent psql sessions | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 6 | Inspect stale-fence assertions in Stage 0 proof and `20261204_0007` smoke | Stale `start`/`heartbeat`/`finish` return false; `task.*.denied` audit recorded | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 7 | Inspect `$three_cycles` second-claim assertion and runner race | `max_concurrency=1`; second claim empty while one active lease held | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 8 | Run `20261204_0007_nexus_worker_lifecycle_smoke.sql` bounded-retry & expired-dead-letter blocks | Bounded exponential backoff with jitter; exhausted attempts → `dead_letter`; `task.deadline_expired` covered | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 9 | Run `$kill_switch_and_pause` block in Stage 0 proof | Kill switch and pause deny claim; kill switch after claim denies `nexus_start_task` with `task.start.denied`; safe resume after restore | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 10 | Run `20261223_0025_nexus_task_cancellation_smoke.sql` | `queued`/`claimed`/`running` → `cancelled`, duplicate cancel false, fencing check, `task.cancel` audit with sanitized reason and `previous_status`, works under Kill Switch | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 11 | Run `20261223_0025` + `20261226_0027` smokes; inspect `output_ref` and audit metadata | `output_ref` bounded <=2000 bytes; no raw worker error in audit metadata; cancel reason has no control/newline chars; `error_ref` <=500 only on failed/dead-letter tasks | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 12 | Compare task/audit counts and finalizations before/after runner restart | No task loss; exactly one finalization per task ID; Stage 0 admits zero non-healthcheck tasks | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 13 | Run privilege checks in `20261223_0025`, `20261226_0027`, `20261227_0028` smokes | `anon`/`authenticated` cannot execute worker/cancellation/overview RPCs or read `nexus.*`; `service_role` executes only via `SECURITY DEFINER`; RLS FORCE intact | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 14 | Run `20261225_0026_nexus_dependency_gate_smoke.sql` | Child not claimed while parent `queued`/`claimed`/`dead_letter`; child released only after parent `succeeded`; cycle A→B→A rejected `23514` | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |
| 15 | Verify exact-head Actions runs on the exact commit SHA in this pack header: `npm test`, `deno check` (3 functions), canonical chain + smokes, Stage 0 proof, 0025–0028 smokes, Gitleaks, Trivy | All checks SUCCESS on the exact reviewed commit SHA; report run IDs | NOT REVIEWED | _fill_ | NOT REVIEWED (BLOCKED) | _fill_ |

## Reporting requirement

- Report pass/fail counts, exact commands, PostgreSQL version, exact SHA, and
  any critical/high finding with reproduction.
- State explicitly: "3 disposable cycles proven" ≠ "3 production cycles proven".
- If Divisi 05 reviewers are unavailable, record **BLOCKED**; do not accept
  lead's self-review as independent QA.
