# Divisi 06 — Source Parity Verification Checklist (v15 / v30)

> Issue #243 / PR #491 / exact commit `3bf66baf7a89206d93d0972e9fd5335808b9ba06`.
> Operator-run with `docs/division-06-supabase-readonly-access-procedure.md`.
> **Current execution status: NOT EXECUTED on production** (no authorized
> read-only Management access in this session). No secret/token requested via chat.

## 1. Checklist to be completed by authorized operator

| # | Check | Evidence required | Result (operator fills) |
|---|---|---|---|
| 1 | Read-only Management token created outside chat, scoped to `radar-nexus-core`, no write/service-role/Vault-decrypt scope | Token name, scope summary, timestamp (NO token value) | _NOT EXECUTED_ |
| 2 | Deployed `nexus-scheduled-worker` version + `verify_jwt` + bundle SHA-256 | Version, flag, SHA-256 | _NOT EXECUTED_ |
| 3 | Deployed `nexus-scheduled-worker` source vs `supabase/functions/nexus-scheduled-worker/index.ts` (canonical `76189bcd`) | Diff summary + verdict IDENTIK / BERBEDA / TIDAK DAPAT DIVERIFIKASI | _NOT EXECUTED_ |
| 4 | Deployed `nexus-agent-runtime` version + `verify_jwt` + bundle SHA-256 | Expected v30 / `verify_jwt=true` / documented `bcd2f385…` | _NOT EXECUTED_ |
| 5 | Deployed `nexus-agent-runtime` source + `_shared/neurales/index.mjs` vs `main` `472046ca` | Diff summary + verdict | _NOT EXECUTED_ |
| 6 | `nexus.runtime_controls` snapshot vs baseline (stage, kill switch, worker_enabled, paused, concurrency, Rp0) | Read-only SQL output + CONFIG_DRIFT / OK | _NOT EXECUTED_ |
| 7 | `cron.job` `nexus-edge-worker-tick` (`* * * * *`, active) | Read-only SQL output (requires `pg_cron`) | _NOT EXECUTED_ |
| 8 | Queue snapshot (`nexus.tasks` by status/type), active leases `<=1`, audit chain | Read-only SQL output + event IDs | _NOT EXECUTED_ |
| 9 | Zero config change / zero task or audit mutation caused by verification | Before=after counts + no unexpected audit events | _NOT EXECUTED_ |
| 10 | Management token revoked after verification | Revocation timestamp | _NOT EXECUTED_ |

## 2. Current pre-verification findings (from repository evidence only)

| Target | Classification | Basis |
|---|---|---|
| `nexus-agent-runtime` v30 vs `main` `472046ca` | **IDENTIK (git/deploy record)** | `472046ca` is the latest `main` commit modifying `index.ts`; master context 21 Dec records v30 deployed from that line with bundle SHA `bcd2f385…`, `verify_jwt=true`, shared codec bundled, HTTP 200 + 1 legacy Quant task update |
| `nexus-agent-runtime` v30 byte-level digest | **TIDAK DAPAT DIVERIFIKASI** | SHA recorded in docs, not recomputed from deployed source in this session |
| `nexus-scheduled-worker` v14 vs canonical `76189bcd` | **IDENTIK (documented behavior)** | `docs/nexus-cron-queue-e2e-20261204.md`: 64-hex token validation, fixed `worker_tick` forward, Cron #857 succeeded |
| `nexus-scheduled-worker` v15 exact source | **TIDAK DAPAT DIVERIFIKASI** | Version recorded in `docs/nexus-permanent-project-knowledge.md`; deployed source/digest not fetched |
| `develop` quant scheduler layer (6 commits) | **BERBEDA (deliberate)** | `allow_routine:true`, 90s timeout, 3 `nexus_enqueue_due_*` RPC calls; not ported to `main` to avoid parallel scheduling and Paper Trading interference |

## 3. Disposable validation of the verification queries (25 Dec 2026)

- Canonical `nexus` 0001..0008 + 0011 applied to disposable PostgreSQL 18.7.
- §3.1, §3.3, §3.4, §3.5, §3.6 executed cleanly with **zero writes**
  (before=after: `tasks=0`, `audit_events=1`, `runtime_controls=1`).
- §3.2 (`cron.job`) requires `pg_cron`, unavailable in plain disposable PG;
  operator-only on `radar-nexus-core`.

## 4. Gate before pilot / deploy

All 10 checklist rows must be resolved (no unresolved BERBEDA on security-relevant
functions), Divisi 01 PASS, Divisi 05 PASS, and explicit BOS approval.
**Until then: source parity v15/v30 = NOT VERIFIED at byte level; production
pilot = PENDING.**
