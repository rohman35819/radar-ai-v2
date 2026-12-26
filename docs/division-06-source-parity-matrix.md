# Divisi 06 — Source Parity Matrix: `nexus-scheduled-worker` v15 & `nexus-agent-runtime` v30

> Date: 23 December 2026. Issue #243 / PR #491 head `75b332906e205ba6d187947d31a4c8ed1de0a90b`.
> Classification: **IDENTIK (berdasarkan bukti git/deploy)**, **BERBEDA (terbukti dari source repo)**,
> **TIDAK DAPAT DIVERIFIKASI** (tanpa akses read-only Supabase Management yang sah).
> **Tidak ada deploy atau mutasi source production dalam pekerjaan ini.**

## 1. Evidence basis

| Artifact | Evidence |
|---|---|
| `nexus-agent-runtime` v30 | Master context 21 Dec 2026: PR #471 (`472046ca`) merged to `main`; `nexus-agent-runtime` v30 deployed ACTIVE, bundle SHA-256 `bcd2f385757344e22bddafe17dbcb3fb944f0b73a560aec5c7165671a283da6f`, `verify_jwt=true`, shared NEURALESE codec bundled; post-deploy HTTP 200 + 1 legacy Quant task update. `git log main -- supabase/functions/nexus-agent-runtime/index.ts` shows `472046ca` is the latest commit touching that file (no later `main` change). |
| `nexus-scheduled-worker` v14 | `docs/nexus-cron-queue-e2e-20261204.md` (4 Dec): ACTIVE v14, validates 64-hex `x-nexus-worker-token` via `nexus_validate_worker_token`, forwards fixed `worker_tick` to `nexus-agent-runtime` with service-role auth; Cron #857 succeeded. Matches canonical `76189bcd` source. |
| `nexus-scheduled-worker` v15 | `docs/nexus-permanent-project-knowledge.md` (8 Dec): ACTIVE v15. **Deployed source/digest was not fetched.** |
| `main` before PR #491 | `supabase/functions/nexus-scheduled-worker/index.ts` absent; `supabase/config.toml` absent. |
| PR #491 patch | Ports canonical `76189bcd` transport + `supabase/config.toml` + `deno.json` + `test/nexus-scheduled-worker.test.js`. |

## 2. `nexus-agent-runtime` — per file / function

| File / function | `main` HEAD (PR #491) | Deployed v30 evidence | Class |
|---|---|---|---|
| `supabase/functions/nexus-agent-runtime/index.ts` — entry auth `authorization === "Bearer " + service` | Present, last modified `472046ca` | Deployed from `472046ca` as v30; `verify_jwt=true` | **IDENTIK (bukti git/deploy)** |
| `recordTick()` → `nexus_record_worker_tick` | Present | v30 post-deploy HTTP 200 + historical `worker.tick` audit | **IDENTIK (bukti git/deploy)** |
| `action=ingest`, `action=retrieve`, `action=enqueue` | Present (allowlist `system.healthcheck`, `knowledge.ingest`, `quant.analyze`) | Unchanged since PR #175 hardening; v30 deployed from same `main` line | **IDENTIK (bukti git/deploy)** |
| `action=worker_tick` → `nexus_claim_task` → `nexus_start_task` | Present, 90s lease, `worker_id` default `nexus-edge-worker` | v30 post-deploy request processed one legacy Quant task update | **IDENTIK (bukti git/deploy)** |
| `task.task_type === "system.healthcheck"` (plain text / `exchange_preflight`) | Present, no LLM, no external fetch for plain healthcheck | Historically succeeded on `6a5def18…` (v18, 4 Dec); not re-run after v30 | **IDENTIK (source record) / runtime v30 belum diuji untuk healthcheck** |
| `task.task_type === "knowledge.ingest"` → `nexus_ingest_knowledge_task` | Present, proposal-only + `task_effects` idempotency | Unchanged since `0007`/PR #175 | **IDENTIK (bukti git/deploy)** |
| `task.task_type === "quant.analyze"` + `decodeNeurales` N1 | Present (`472046ca`, `v === "N1"`, `authenticatedSource: "nexus"`, `expectedDestination: "division:04"`) | PR #471 deployed v30 with shared codec bundled | **IDENTIK (bukti git/deploy)** |
| `supabase/functions/_shared/neurales/index.mjs` | Present | Bundled in v30/v36 (documented SHA `bcd2f385…` / `8e02d8ac…`) | **IDENTIK (bukti git/deploy)** |
| Byte-level digest recomputation of deployed v30 bundle | Not available locally | Only documented SHA in master context | **TIDAK DAPAT DIVERIFIKASI** |

## 3. `nexus-scheduled-worker` — per file / function

| File / function | PR #491 canonical patch (`76189bcd`) | `develop` head `f564377f` | Production v14/v15 | Class |
|---|---|---|---|---|
| `Deno.serve`: `POST` only (405) | Present | Present | v14 documented POST | **IDENTIK (v14) / v15 tidak dapat diverifikasi** |
| `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` config guard (503) | Present | Present | v14 documented | **IDENTIK (v14) / v15 tidak dapat diverifikasi** |
| `x-nexus-worker-token` 64-hex regex → `nexus_validate_worker_token` (401) | Present | Present | v14/v15 documented token auth | **IDENTIK (v14) / v15 tidak dapat diverifikasi** |
| Upstream `POST /functions/v1/nexus-agent-runtime` with service-role headers, `{action:"worker_tick", worker_id:"nexus-cron-worker"}` | Present, `AbortSignal.timeout(30_000)` | `{..., allow_routine:true}`, `90_000` | v14 documented fixed `worker_tick`; v15 unknown | **IDENTIK (v14) / BERBEDA vs develop / v15 tidak dapat diverifikasi** |
| Response passthrough / `502 worker_upstream_unavailable` | Present | Present + quant scheduler headers + `503 quant_scheduler_unavailable` | v14 passthrough; v15 unknown | **IDENTIK (v14) / BERBEDA vs develop / v15 tidak dapat diverifikasi** |
| `db.rpc("nexus_enqueue_due_ict_scan_tasks")` | Absent (deliberate) | Present | Not documented in production v14/v15 | **BERBEDA vs develop** |
| `db.rpc("nexus_enqueue_due_quant_tasks")` | Absent (deliberate) | Present | Not documented in production v14/v15 | **BERBEDA vs develop** |
| `db.rpc("nexus_enqueue_due_ict_quant_tasks")` | Absent (deliberate) | Present | Not documented in production v14/v15 | **BERBEDA vs develop** |
| `supabase/config.toml` `[functions.nexus-scheduled-worker] verify_jwt=false` | Present | Present | Required by Vault/pg_net custom-token Cron contract (inferred from historical Cron success) | **IDENTIK (kontrak) / flag langsung tidak diverifikasi** |
| Deployed v15 exact source & SHA-256 | N/A | N/A | Not fetched | **TIDAK DAPAT DIVERIFIKASI** |

## 4. Differences origin and risk summary

| Difference | Origin | Risk | Disposition |
|---|---|---|---|
| `main` lacked scheduled-worker source | `f527da5b`/`76189bcd` landed on `develop` only | Deployed v14/v15 not reviewable from `main`; CI could not type-check it | Closed by PR #491 canonical port; v15 exact parity still gated on operator read-only fetch |
| `allow_routine:true`, 90s upstream timeout | Later `develop` quant worker commits | Broadens task surface beyond Stage 0; would interfere with Paper/Quant stream | Deliberately NOT ported to `main` |
| 3 `nexus_enqueue_due_*` RPC calls + `503` scheduler-unavailable guard | `c4f88d8f`, `dce37637`, `e8e03e6e`, `9146e932`, `70155d0b` (6 commits on `develop`) | Parallel scheduler behavior; depends on migrations not in production 21 Dec baseline | Deliberately NOT ported; belongs to separate Quant/Paper workstream |
| Possible v14→v15 delta | Unknown | Exact parity of deployed v15 cannot be attested without fetch | Operator read-only fetch runbook in `docs/division-06-scheduled-worker-source-drift.md` |

## 5. Required operator verification before ANY deploy/activation

1. Fetch deployed source of `nexus-scheduled-worker` v15 and `nexus-agent-runtime` v30 with authorized read-only Supabase Management access; compute SHA-256 and diff against PR #491 and `main`.
2. Record exact digests and any functional delta in Issue #243 / PR #491.
3. Obtain Divisi 01 PASS + Divisi 05 PASS + explicit BOS deployment approval.
4. Only then consider deploy per runbook (backup, post-deploy validation, rollback).

**No claim of byte-level source parity is made in this document.**
