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

1. **Authorized read-only fetch** (requires BOS-granted Supabase Management read
   access; no secret/token retrieval): fetch deployed source of
   `nexus-scheduled-worker` v15 and `nexus-agent-runtime` v30; compute SHA-256
   and diff against PR #491's `index.ts` and `main`'s `index.ts`.
2. **If identical or only cosmetic:** document exact digests in Issue #243 and
   keep PR #491 as the source-of-truth reconciliation on `main`.
3. **If functional delta exists:** create a separate narrow PR adapting the
   reconciled source to the deployed contract, with Deno type-check, unit tests
   and Divisi 01 + Divisi 05 review. Do **not** deploy automatically.
4. **Before any deploy:** obtain explicit BOS approval for deploy order
   (`nexus-scheduled-worker` only if changed, alongside `nexus-agent-runtime`
   if shared code changes), verify `verify_jwt=false` custom-auth contract and
   Vault token hash unchanged, and keep Kill Switch / autonomy stage untouched.
5. **Rollback:** revert the function to the previously recorded active version
   via Supabase version history; no DB migration or grant rollback is required
   for the transport-only patch.

## 5. Safety statement

No deployed source was read or modified. No Vault secret, worker token, RLS
policy, permission, cron schedule, Kill Switch, autonomy stage, trading or
private Binance access was touched. Reconciliation exists only as reviewable
source/tests on branch `hotfix/issue243-nexus-queue-reconcile`.
