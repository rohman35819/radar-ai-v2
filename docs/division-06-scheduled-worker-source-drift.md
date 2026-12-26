# Divisi 06 — `nexus-scheduled-worker` Source Drift Inventory & Reconciliation Runbook

> Date: 23 December 2026. Issue #243 / PR #491. Read-only inventory + isolated
> reconciliation patch. **No production deploy, source mutation, secret,
> permission, RLS, scheduler or runtime-control change is authorized here.**

## 1. What could and could not be verified (read-only)

| Source | Verification status |
|---|---|
| Production deployed `nexus-scheduled-worker` v14 | Version/behavior documented in `docs/nexus-cron-queue-e2e-20261204.md` (4 Dec): validates 64-hex `x-nexus-worker-token` via `nexus_validate_worker_token`, forwards `worker_tick` to `nexus-agent-runtime` with service-role auth; Cron #857 succeeded. |
| Production deployed `nexus-scheduled-worker` v15 | Version recorded in `docs/nexus-permanent-project-knowledge.md` (8 Dec). **Exact deployed source was NOT fetched** in this session (no Supabase Management credentials; the worker endpoint requires the private worker token, which must not be retrieved). |
| `main` before PR #491 | File absent (`supabase/functions/nexus-scheduled-worker/index.ts` did not exist); `supabase/config.toml` absent. |
| `develop` (`f564377f`) | File present with quant/ICT scheduler RPC calls layered on top of the canonical transport. |
| Git history origin | `f527da5b` (28 Nov) added token validation + proxy + config + test; `76189bcd` (4 Dec) finalized the fenced Edge worker & canonical scheduler (4-line change to scheduled worker import/timeout behavior); six later commits on `develop` added quant scheduler calls. |

## 2. Source comparison

| Aspect | Production v14/v15 (documented) | Canonical `76189bcd` (ported to `main` in PR #491) | `develop` head `f564377f` |
|---|---|---|---|
| HTTP method | POST only (405 otherwise) | POST only | POST only |
| Auth | 64-hex `x-nexus-worker-token`, `nexus_validate_worker_token` RPC | Same | Same |
| Config | `verify_jwt=false` with custom token auth | `supabase/config.toml` `[functions.nexus-scheduled-worker] verify_jwt=false` | Same |
| Upstream | `POST /functions/v1/nexus-agent-runtime`, service-role Bearer + apikey, body `{action:"worker_tick", worker_id:"nexus-cron-worker"}` | Same, `AbortSignal.timeout(30_000)` | Same forward plus `{allow_routine:true}` and 90s timeout |
| Enqueue side effects | None (cron only triggers drain of existing queue) | None | Calls `nexus_enqueue_due_ict_scan_tasks`, `nexus_enqueue_due_quant_tasks`, `nexus_enqueue_due_ict_quant_tasks`; returns 503 `quant_scheduler_unavailable` if any fail |
| Client JSON body | Ignored (no `req.json()`) | Ignored | Ignored |
| Error handling | 401 unauthorized, 502 upstream unavailable, passthrough upstream status/body | Same | Same + 503 quant scheduler failure |

### Origin, function, risk and dependencies of each difference

| Difference | Origin commit(s) | Function | Risk | Dependency |
|---|---|---|---|---|
| Missing source on `main` | `main` lane only carried selective hotfixes; `f527da5b`/`76189bcd` landed via `develop` | Scheduler transport | Deployed function cannot be reproduced or code-reviewed from `main`; CI cannot type-check it | `supabase/config.toml`, `deno.json`, `test/nexus-scheduled-worker.test.js`, `public.nexus_validate_worker_token` |
| `allow_routine:true`, 90s timeout | Later `develop` quant worker commits | Allow routine quant tasks in 50-symbol bounded cycles | **Do NOT port to Stage 0**: broadens worker task surface beyond `system.healthcheck` and extends upstream timeout | Quant scheduler migrations `20261207_0016`..`20261216_0023` |
| `nexus_enqueue_due_*` RPC calls | `c4f88d8f`, `dce37637`, `e8e03e6e`, `9146e932`, `70155d0b` | Event-driven quant/ICT task enqueue on every cron tick | Belongs to active Paper/Quant work stream; porting would create parallel scheduler behavior and interfere with Paper Trading | Quant/ICT RPCs not present in production per 21 Dec baseline |
| Possible v14→v15 delta | Unknown (deployed source not fetched) | Unknown | Exact parity with deployed v15 cannot be attested; authorized read-only fetch required before deploy | Supabase Management read permission |

## 3. Reconciliation patch prepared (PR #491, isolated, not deployed)

- `supabase/functions/nexus-scheduled-worker/index.ts` from canonical `76189bcd`:
  minimal token-authenticated transport, fixed 30s upstream timeout, no client
  action parsing, no quant scheduler calls.
- `supabase/config.toml`: `verify_jwt=false` for custom token auth (required by
  `pg_cron`/`pg_net` Vault header).
- `supabase/functions/nexus-scheduled-worker/deno.json`: strict TypeScript config.
- `test/nexus-scheduled-worker.test.js`: verifies token validation, fixed
  `worker_tick` forwarding, no arbitrary `req.json()` action, explicit
  `verify_jwt=false`.
- `.github/workflows/test.yml`: `deno check` on the reconciled function.

## 4. Runbook for authorized verification / reconciliation (BOS-gated)

Reference: `docs/division-06-source-parity-matrix.md` for per-file/function
classification (IDENTIK / BERBEDA / TIDAK DAPAT DIVERIFIKASI).

### 4.1 Approval gate (mandatory, all four before any production mutation)
1. Authorized read-only Supabase Management access granted by BOS (no secret,
   service-role key or worker token shared via chat).
2. Divisi 01 Security review **PASS** on exact commit SHA.
3. Divisi 05 Independent QA **PASS** on exact commit SHA.
4. Explicit BOS approval naming the exact deploy action and target version(s).

### 4.2 Backup (before any deploy, operator only)
1. Record current deployed version numbers and bundle SHA-256 for
   `nexus-scheduled-worker` (v15) and `nexus-agent-runtime` (v30) from Supabase
   Dashboard → Edge Functions → Version History (no secret values).
2. Export current `nexus.runtime_controls` row and `cron.job` entry for
   `nexus-edge-worker-tick` as a read-only before-snapshot (store outside repo).
3. Record current `nexus.worker_tokens.enabled` and `token_hash` prefix only —
   **never** read or export the plain token (stored only in Vault).
4. Confirm Supabase Edge Function version history retains the prior version for
   one-click rollback.

### 4.3 Verification (read-only, no side effect)
1. **Authorized read-only fetch** (requires BOS-granted Supabase Management read
   access; no secret/token retrieval): fetch deployed source of
   `nexus-scheduled-worker` v15 and `nexus-agent-runtime` v30; compute SHA-256
   and diff against PR #491's `index.ts` and `main`'s `index.ts`.
2. If identical or only cosmetic: document exact digests in Issue #243 and keep
   PR #491 as the source-of-truth reconciliation on `main`.
3. If a functional delta exists: create a separate narrow PR adapting the
   reconciled source to the deployed contract, with Deno type-check, unit tests
   and Divisi 01 + Divisi 05 review. Do **not** deploy automatically.

### 4.4 Deploy guardrails (only after §4.1–§4.3)
- Deploy order: `nexus-agent-runtime` first if its shared code changed, then
  `nexus-scheduled-worker`; if only `nexus-scheduled-worker` differs, deploy
  that function alone with `verify_jwt=false` custom-auth contract intact.
- Do **not** change Vault secrets, `nexus.worker_tokens`, RLS, permissions,
  `cron.job`, Kill Switch, autonomy stage, `daily_budget_usd`, or trading flags.

### 4.5 Post-deploy validation (read-only evidence)
1. Confirm deployed versions ACTIVE with expected SHA-256 and
   `verify_jwt=true` for `nexus-agent-runtime`, `verify_jwt=false` custom auth
   for `nexus-scheduled-worker`.
2. Fetch deployed source again and compute SHA-256 to confirm no bundle drift.
3. Observe at least one scheduled `worker.tick` audit event via
   `nexus.audit_events` (no token retrieval); confirm HTTP 200 from Cron and
   zero `503 quant_scheduler_unavailable` or `502 worker_upstream_unavailable`.
4. Confirm `nexus.runtime_controls` equals the §4.2 before-snapshot (zero config
   drift) and no trading/order/withdrawal/private Binance side effect occurred.
5. Record exact versions, digests, timestamps and audit IDs in Issue #243.

### 4.6 Rollback
1. Restore the previously recorded active version via Supabase Edge Function
   version history (`nexus-scheduled-worker` v15 and/or `nexus-agent-runtime`
   v30); verify ACTIVE status and digest against §4.2 snapshot.
2. Confirm runtime controls, cron, RLS, grants and Vault token hash unchanged.
3. Do not reverse `nexus.tasks`/`nexus.audit_events` data; transport rollback is
   metadata-safe. Record rollback evidence in Issue #243.

## 5. Safety statement

No deployed source was read or modified. No Vault secret, worker token, RLS
policy, permission, cron schedule, Kill Switch, autonomy stage, trading or
private Binance access was touched. Reconciliation exists only as reviewable
source/tests on branch `hotfix/issue243-nexus-queue-reconcile`.
