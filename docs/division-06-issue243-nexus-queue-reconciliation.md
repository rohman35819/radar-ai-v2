# Divisi 06 — Issue #243: NEXUS Queue Schema Reconciliation & Stage 0 Worker Path

> Date: 23 December 2026. Lead: Divisi 06 Agent Platform & Automation.
> Supporting gates: Divisi 01 Security, Divisi 05 Independent QA.
> Scope: reconciliation + disposable proof only. No production deploy, migration,
> secret, permission, RLS, Kill Switch, autonomy-stage, scheduler or trading change.

## 1. Verified baseline

| Item | Value |
|---|---|
| Repository | `rohman35819/radar-ai-v2` |
| `main` HEAD at start | `1e6402ac652e49a0201abf39be2e309f8a3efa5b` |
| `develop` HEAD at start | `f564377f7e4406122868c282a31ca4bd7b5e2d26` |
| Supabase project | `radar-nexus-core`, ref `zhvznjcsxrtybqcpbryu`, ap-south-1 |
| Fresh live DB verification in this session | **NOT AVAILABLE** (no Supabase Management credentials; `POSTGRES`/`SERVICE_ROLE` secrets are intentionally not accessed; worker token must not be retrieved per #243) |
| Latest previously verified live state | 21 Dec 2026 master context: `nexus-chat` v36, `nexus-agent-runtime` v30 ACTIVE `verify_jwt=true`; autonomy stage 1, Kill Switch false, `worker_enabled=true`, `paper_worker_enabled=true`, `daily_budget_usd=0`; two approved Division 04 rows only; no D06/D07 approved agent |
| Issue #243 original baseline (3 Dec 2026) | `nexus` schema ACTIVE_HEALTHY, agent registry empty, one `system.healthcheck` task queued since 28 Nov (attempt 0/1), `cron.job` empty, `nexus-agent-runtime` v14 / `nexus-scheduled-worker` v13 ACTIVE, `worker_enabled=true`, `paused=false`, `kill_switch=false`, `autonomy_stage=0`, `max_concurrency=1`, `daily_budget_usd=0` |
| Local disposable PostgreSQL | PostgreSQL 18.7, `127.0.0.1:55432`, DB `radar_test`, roles `anon`/`authenticated`/`service_role` |

Public REST probe to `https://zhvznjcsxrtybqcpbryu.supabase.co/rest/v1/` with the
repository's publishable key returned HTTP 401 `Secret API key required`: the
private `nexus` schema is not exposed through the Data API. This confirms the
boundary but does **not** provide live task/control telemetry.

## 2. Schema reconciliation — `radar_agent` vs live `nexus`

The majority of older RADAR AI documentation (`docs/AUTONOMOUS_AGENT_RUNTIME.md`)
and `db/migrations/001_agent_platform.sql` + `002_queue_operations.sql` describe
schema `radar_agent`. That schema is a **design/prototype control plane** with no
worker RPCs and no runtime grants (the 001 comment explicitly states claim/lease
transitions must be implemented by a later worker service). The production queue
is schema `nexus`, installed by `supabase/nexus-migrations/*`.

### 2.1 Field compatibility matrix

| Concern | `radar_agent` (docs + `db/migrations`) | `nexus` (canonical live schema) | Verdict |
|---|---|---|---|
| Schema / exposure | `radar_agent`; runtime role has only `USAGE` + `SELECT agent_registry` | `nexus`; RLS ENABLED + FORCED, revoked from `public, anon, authenticated`, RPCs `SECURITY DEFINER` with fixed `search_path` | **Mismatch** — never apply `radar_agent` migrations as production queue |
| Agent registry | `agent_registry(agent_id, agent_key, division_code, status, autonomy_stage smallint, capabilities, allowed_tools, permission_policy, max_concurrency, daily_budget_usd)` | `agents(id, division_code, name, version, status, capability_manifest, permission_profile_id, prompt_revision)`; budgets/stage live in `runtime_controls` | **Mismatch** (different identifiers, capabilities and policy location) |
| Task identity | `task_id`, `task_key`, `idempotency_key text UNIQUE` (global) | `id`, no `task_key`, `unique(requested_by, idempotency_key)` | **Mismatch** |
| Task payload | `input_payload jsonb`, `result_payload jsonb` | `input_ref text`, `output_ref text` (bounded text refs/JSON) | **Mismatch** |
| Status set | `queued, claimed, running, awaiting_approval, succeeded, failed, cancelled, dead_letter` | `queued, claimed, running, succeeded, failed, cancelled, dead_letter` | **Partial** (no `awaiting_approval` in `nexus.tasks`) |
| Autonomy | `autonomy_stage smallint` on agent row | `autonomy_stage text` on task (`observe`/`propose`/`approved_execute`); `runtime_controls.autonomy_stage smallint` (0/1) gate | **Mismatch** |
| Lease | `lease_owner`, `lease_token uuid`, `lease_expires_at`, `heartbeat_at` | `lease_owner`, `lease_expires_at`, `fencing_token bigint` (no `lease_token`, no `heartbeat_at` column) | **Mismatch** — `nexus` fences with monotonically incremented `fencing_token` |
| Priority / scheduling | `priority 0..100`, `scheduled_at`, `deadline_at` | `priority -100..100`, `available_at`, `deadline_at` | **Mismatch** |
| Retries | `attempt_count`, `max_attempts 1..3` | `attempt_count`, `max_attempts 1..10`; exponential backoff + jitter | **Mismatch** |
| Controls | `platform_control` singleton (paused + kill_switch) | `runtime_controls` singleton: `worker_enabled`, `paused`, `kill_switch`, `daily_budget_usd=0`, `max_concurrency 0..1`, `autonomy_stage 0..1` | **Equivalent gate, different table/columns** |
| Dependencies / audit | `task_dependencies`, append-only `audit_events` (trigger) | `task_dependencies`, `audit_events` (append-only by design, no update/delete RPC), `task_effects` idempotency ledger | **Partial** |
| Approvals | `approval_requests` table | separate approval-gate RPCs on `develop`; no `approval_requests` in Stage 0 path | **Not equivalent** |

### 2.2 Function / execution path matrix

| Function / path | Main CI before this PR | `develop` CI | Production contract |
|---|---|---|---|
| `public.nexus_enqueue_task` | Not applied in main CI | Applied (0002 → 0008 → 0018) | Service-role-only; allowlist; idempotent per `(requested_by, idempotency_key)`; `system.healthcheck` forced to `observe`, `max_attempts=1` |
| `public.nexus_claim_task` | Not applied in main CI | Applied (0004 → 0007 → 0008 → 0009) | Runtime controls gate; expired-lease recovery + audit; `max_concurrency=1`; Stage 0 allowlist `system.healthcheck` + `observe`; `FOR UPDATE SKIP LOCKED`; increments `fencing_token` + `attempt_count` |
| `public.nexus_start_task` / `nexus_heartbeat_task` / `nexus_finish_task` | Not applied in main CI | Applied (0007) | Require matching `lease_owner` + `fencing_token` + unexpired lease; start re-checks controls; finish atomically writes retry/dead-letter + audit |
| `public.nexus_cancel_task` (additive 0025, PR #491) | Applied in disposable CI only | Not yet on `develop` | Service-role-only cancellation of `queued`/`claimed`/`running` with optional fencing, sanitized reason, `task.cancel` audit; operator safety action works even with Kill Switch ON |
| `public.nexus_claim_task` + `nexus.task_dependencies` gate (additive 0026, PR #491) | Applied in disposable CI only | Not yet on `develop` | Canonical 0008 claim plus dependency satisfaction predicate (`not exists ... dep.status<>'succeeded'`) and `nexus.prevent_dependency_cycles()` trigger (23514) |
| `public.nexus_record_worker_tick` | Not applied in main CI | Applied (0007) | Append-only `worker.tick` audit for every scheduled invocation |
| `public.nexus_set_runtime_controls` | Not applied in main CI | Applied (0004) | Invariant: `worker_enabled` cannot be true while paused, kill-switched, or `max_concurrency<>1`; `daily_budget_usd` must be exactly 0 |
| `public.nexus_validate_worker_token` / `nexus_set_worker_token` | Not applied in main CI | Applied (0005) | SHA-256 hash-only allowlist `nexus.worker_tokens`; 64-hex token; service-role-only |
| `public.nexus_sql_worker_tick()` | Not applied in main CI | Applied (0006), explicitly **retired** | Revoked from `public, anon, authenticated, service_role`; comment says "Retired scheduler candidate: do not schedule this SQL worker" |
| `pg_cron` → `nexus-scheduled-worker` → `nexus-agent-runtime` | Contract only; **source missing from `main`** | Source present (`supabase/functions/nexus-scheduled-worker/index.ts`) | Cron `nexus-edge-worker-tick` `* * * * *`, Vault `nexus_project_url` + `nexus_worker_token`, `x-nexus-worker-token`, service-role POST `worker_tick` |
| `public.nexus_orchestrate` / `nexus_orchestrate_multi` | Not in main | On `develop` branches | **Not present in production** (verified 21 Dec 2026); do not build code assuming they exist |

**Critical source drift (status in this PR):** `main` had no
`supabase/functions/nexus-scheduled-worker/index.ts` (introduced on `develop` in
`f527da5b`, canonical worker transport finalized in `76189bcd`), while production
runs `nexus-scheduled-worker` v14/v15. This PR ports the canonical `76189bcd`
transport (`x-nexus-worker-token` → `nexus_validate_worker_token` → HTTP forward
`worker_tick` to `nexus-agent-runtime`), `supabase/config.toml`
(`verify_jwt=false`), `deno.json`, `test/nexus-scheduled-worker.test.js` and CI
`deno check`. **Exact parity with deployed v15 is NOT verified**: deployed source
could not be fetched without authorized Supabase Management access. `develop`
additionally layers quant/ICT scheduler RPC calls in six later commits
(`c4f88d8f`..`70155d0b`); those are deliberately NOT ported to `main` because
they belong to the active Paper/Quant work stream and are outside Stage 0 scope.
`main` CI previously validated `radar_agent` + a minimal `nexus` fixture instead
of the canonical `nexus` queue chain; this PR applies 0001..0008 + smoke tests
and the Stage 0/cancellation proofs.

## 3. Root cause of unconsumed `system.healthcheck` — re-verified

- **At the 3 Dec #243 baseline:** `nexus-agent-runtime` is a passive HTTP Edge
  Function — it never polls `nexus.tasks` by itself. `cron.job` was empty and
  migration `20261204_0007_nexus_worker_lifecycle_edge_scheduler.sql` (which
  installs the canonical `pg_cron` → `nexus-scheduled-worker` path and the final
  claim/start/heartbeat/finish RPCs) had not yet been installed. A queued
  `system.healthcheck` therefore had no scheduler trigger. Admission is also
  gated by `runtime_controls` (`worker_enabled`, `paused`, `kill_switch`,
  `max_concurrency=1`, `daily_budget_usd=0`, `autonomy_stage=0|1`) and by the
  Stage 0 allowlist `task_type='system.healthcheck' AND autonomy_stage='observe'`.
- **Re-verification against current repository evidence:** after 0007 + Vault
  token + cron installation, `system.healthcheck` **was consumed in production**.
  Task `6a5def18-f885-4275-846b-351dc8c40f41` (read-only Exchange preflight,
  `requested_by=BOS`) succeeded on attempt 1 via Cron → scheduled worker →
  `nexus-agent-runtime`, with `task.claim`, `task.start`, `task.heartbeat`,
  `task.finish` and `worker.tick` audit evidence (`docs/nexus-cron-queue-e2e-20261204.md`).
  Other Cron-driven successes include `quant.analyze`
  `58adc637-3eb2-4df9-aefc-14afbb26a7c3` (4 Dec) and `71786cd7-33e7-41ac-985b-21dee1b52b9d` (5 Dec).
- **Conclusion:** the original "worker never consumes `system.healthcheck`"
  defect is **resolved in production code and evidenced historically**. What
  remains unproven is (a) fresh current-production state, (b) three consecutive
  observed Stage 0 cycles, and (c) `main` source/CI parity with the deployed path.

## 4. Capability matrix

| Status | Items |
|---|---|
| **Sudah diimplementasikan** | Canonical `nexus` queue, lease/fencing, heartbeat, exponential retry + dead-letter, expiration recovery, runtime controls (Rp0, concurrency 1, pause, Kill Switch), service-role-only RPCs, hash-only worker token validation, audit events, `task_effects` idempotency ledger, `nexus-agent-runtime` Edge worker, `pg_cron` schedule contract, owner-scoped overview RPC; `radar_agent` design schema (unused by production) |
| **Sudah diuji** | Local disposable PostgreSQL 18.7: canonical chain 0001→0007 + 9 smoke tests (**18/18 PASS**); lifecycle smoke (expiry, recovery, fencing, retries, dead-letter, kill-switch start race, idempotent effect, privileges); new Stage 0 proof: 3 observed cycles, enqueue idempotency, duplicate/concurrent claim, lease expiry + fencing, kill switch/pause, concurrency 1, real PostgreSQL restart recovery; two-process concurrent claim race (exactly 1 of 2 wins); `npm test` **309 pass / 2 skip / 0 fail** |
| **Terbukti berjalan di runtime** | Historical live evidence (4–21 Dec 2026): `nexus-edge-worker-tick` cron → `nexus-scheduled-worker` → `nexus-agent-runtime` completed `system.healthcheck` `6a5def18...` and `quant.analyze` `58adc637...` / `71786cd7...` with full audit chains; `nexus-agent-runtime` v30 HTTP 200 on 21 Dec. **Fresh live state not re-verified in this session.** |
| **Belum tersedia** | `nexus-scheduled-worker` source on `main`; canonical `nexus` chain in `main` CI before this PR; three consecutive observed production Stage 0 cycles; authenticated NEXUS browser → queue E2E; Divisi 06/07 approved agent registry rows; independent Divisi 01/05 sign-off |
| **Terhambat** | Fresh production confirmation (no authorized Supabase Management credentials in this session; worker token must not be retrieved); production Stage 0 3-cycle pilot (requires BOS approval); main/develop source reconciliation while Paper Trading work is active |

## 5. Stage 0 activation design (proposal — not activated)

- **Controls:** `autonomy_stage=0`, `worker_enabled=true`, `paused=false`,
  `kill_switch=false`, `max_concurrency=1`, `daily_budget_usd=0` (hard Rp0).
- **Allowlist:** `task_type='system.healthcheck'` AND `task.autonomy_stage='observe'`
  only, enforced in `nexus_claim_task` and `nexus-agent-runtime`
  (`ALLOWED_WORKER_TASKS`). No LLM call, no external fetch, no side effect beyond
  `nexus.tasks` state and `nexus.audit_events`.
- **Trigger:** existing `pg_cron` job `nexus-edge-worker-tick` `* * * * *`
  (60s target cadence per #20), bounded to one task per tick by `max_concurrency=1`.
- **Authentication:** Vault-stored `nexus_project_url` + `nexus_worker_token`,
  64-hex token validated server-side by `nexus_validate_worker_token`; no token
  stored in repo, logs, fixtures or task payloads.
- **Minimum proof target:** three consecutive observed successful production
  cycles, each with `task.claim`, `task.start`, `task.heartbeat`, `task.finish`,
  `worker.tick` audit events, `attempt_count=1`, increasing `fencing_token`,
  `output_ref='NEXUS Edge worker healthcheck OK'`, zero non-healthcheck tasks
  claimed, `daily_budget_usd=0`.
- **Stop conditions:** Kill Switch / pause activation, any non-healthcheck claim,
  budget deviation, stale fencing acceptance, or repeated failures. Restore
  fail-closed controls immediately on any stop condition.

## 6. Handoff requirements

### Divisi 01 — Security review (required before any activation)
1. Review Vault secret usage and `x-nexus-worker-token` validation
   (`nexus_validate_worker_token`, hash-only `nexus.worker_tokens`), ensuring no
   token retrieval, logging or repository exposure.
2. Review service-role-only EXECUTE grants on all worker RPCs, `RLS FORCE` on
   `nexus.*`, fixed `search_path`, and `SECURITY DEFINER` boundaries.
3. Review `nexus_set_runtime_controls` invariants (worker cannot be enabled while
   paused/kill-switched/concurrency≠1; budget strictly 0).
4. Review source drift: `main` lacks deployed `nexus-scheduled-worker` source;
   confirm exact deployed function source before approval.
5. Confirm Stage 0 allowlist cannot call LLM, fetch external URLs, trade, order,
   withdraw, mutate RLS/permissions, or raise autonomy stage.

### Divisi 05 — Independent QA (self-review is NOT independent QA)
1. Independently execute `scripts/nexus-stage0-proof.sh` against a disposable
   local PostgreSQL 16/18 (`NEXUS_PROOF_APPLY_CHAIN=1`) and verify exact-head CI
   on the PR (npm, canonical chain + smokes, Stage 0 proof, Gitleaks, Trivy).
2. Verify evidence counts: 3 `worker.tick` successes, 4 completed healthcheck
   cycles (3 normal + 1 restart-recovered), 0 non-healthcheck succeeded tasks,
   ≥2 denied stale-fence writes, kill-switch/pause denials audited, controls
   restored fail-closed.
3. Verify two-session concurrency race yields exactly one claim and real
   PostgreSQL restart recovery preserves task/checkpoint/audit state.
4. Attest production controls, RLS, permissions, secrets, scheduler and trading
   flags were untouched.

## 7. Safety statement

No production deploy, migration, secret, RLS, permission, runtime control, Kill
Switch, autonomy stage, scheduler, worker activation, trading, paper trading,
order, withdrawal or private Binance access was performed. Only isolated branch
code, disposable local PostgreSQL tests and repository documentation were
changed.
