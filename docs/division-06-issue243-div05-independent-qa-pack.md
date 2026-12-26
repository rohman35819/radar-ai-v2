# Divisi 05 — Independent QA Package (Issue #243 / PR #491)

> Reviewer role: Divisi 05 QA, Testing & DevOps. **Status: BLOCKED — NO INDEPENDENT REVIEWER AVAILABLE.**
> Lead self-review and green CI are **not** independent QA. Record reviewer
> identity/role, exact SHA and commands before marking approved.

### Exact artifact, architecture and risk context for review
- PR #491 exact head: **`401e76fdd2ddab943f081c3e1bf82013fcf198c1`** (35 files, +2818/-6; 10 structured commits).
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

## Mandatory acceptance checklist (mark each with observed evidence)

| # | Scenario | Expected evidence | Hasil reviewer | Bukti reviewer |
|---|---|---|---|---|
| 1 | Enqueue → claim → start → heartbeat → execute → finalize | `task.claim`, `task.start`, `task.heartbeat`, `task.finish`, `worker.tick` audit; status `succeeded`, lease cleared | NOT REVIEWED (BLOCKED) | _fill_ |
| 2 | Three consecutive `system.healthcheck` cycles | `worker.tick success=3`; 3 distinct `stage0-healthcheck-ok-cycle-*` tasks | NOT REVIEWED (BLOCKED) | _fill_ |
| 3 | Worker restart & task recovery | Real `pg_ctl restart` between sessions; task `stage0-proof-restart-recovery` recovered with higher `fencing_token`, pre-restart audit intact, finalized `succeeded`; no task loss | NOT REVIEWED (BLOCKED) | _fill_ |
| 4 | Worker crash & lease expiry | `task.lease_expired` audit; `max_attempts=1` → `dead_letter`; `max_attempts=2` → requeue with backoff and reclaim | NOT REVIEWED (BLOCKED) | _fill_ |
| 5 | Duplicate claim & idempotency | Same `(requested_by, idempotency_key)` returns same ID; conflicting input raises `P0001`; 1 claim out of 2 concurrent psql sessions | NOT REVIEWED (BLOCKED) | _fill_ |
| 6 | Stale worker & fencing token | Stale `start`/`heartbeat`/`finish` return false; `task.*.denied` audit recorded | NOT REVIEWED (BLOCKED) | _fill_ |
| 7 | Concurrency | `max_concurrency=1`; second claim empty while one active lease held | NOT REVIEWED (BLOCKED) | _fill_ |
| 8 | Retry & dead-letter | Bounded backoff; exhausted attempts → `dead_letter`; `task.deadline_expired` coverage in existing 0007 smoke | NOT REVIEWED (BLOCKED) | _fill_ |
| 9 | Kill switch & pause | Both deny claim; kill switch after claim denies `nexus_start_task` with `task.start.denied`; safe resume after restore | NOT REVIEWED (BLOCKED) | _fill_ |
| 10 | Cancellation (additive 0025) | `queued`/`claimed`/`running` → `cancelled`, duplicate cancel false, fencing check, `task.cancel` audit with sanitized reason and `previous_status`, works under Kill Switch | NOT REVIEWED (BLOCKED) | _fill_ |
| 11 | Audit log & error sanitization | `output_ref` bounded to <=2000 bytes; no raw worker error `XXXX` in audit metadata; `nexus_cancel_task` reason has no control/newline chars | NOT REVIEWED (BLOCKED) | _fill_ |
| 12 | No task loss / no double execution | Count tasks and audit before/after restart; exactly one finalization per task ID; `Stage 0` admits zero non-healthcheck tasks | NOT REVIEWED (BLOCKED) | _fill_ |
| 13 | Least privilege | `anon`/`authenticated` cannot execute worker/cancellation/overview RPCs; `service_role` can; RLS FORCE intact | NOT REVIEWED (BLOCKED) | _fill_ |
| 14 | Dependency & cycle gate (additive 0026) | Child not claimed while parent `queued`/`claimed`/`dead_letter`; child released only after parent `succeeded`; cycle A→B→A rejected with `23514` | NOT REVIEWED (BLOCKED) | _fill_ |
| 15 | CI exact-head | `npm test`, `deno check` (3 functions), canonical chain 0001..0008 + smokes, Stage 0 proofs, cancellation smoke, dependency gate smoke, Gitleaks, Trivy all SUCCESS on exact head | NOT REVIEWED (BLOCKED) | _fill_ |

## Reporting requirement

- Report pass/fail counts, exact commands, PostgreSQL version, exact SHA, and
  any critical/high finding with reproduction.
- State explicitly: "3 disposable cycles proven" ≠ "3 production cycles proven".
- If Divisi 05 reviewers are unavailable, record **BLOCKED**; do not accept
  lead's self-review as independent QA.
