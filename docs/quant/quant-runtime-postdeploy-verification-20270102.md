# Post-Deploy READ-ONLY Verification Runbook — Reconciled Quant Runtime (`56887299`)

**Operator-only, NOT EXECUTED. No secret value in chat/docs.** Execute only after explicit BOS approval and dispatch of `.github/workflows/deploy-quant-runtime-reconciled-20270102.yml` (`workflow_dispatch`, `BOS_APPROVED_DEPLOY_QUANT_RUNTIME_20270102`).

## 1. Deploy gate prerequisites (workflow `gate` job)
- Pinned SHA `56887299b46deda204c1cd6ce1cc5f961f7471d0` exact.
- SHA256: `nexus-agent-runtime/index.ts` `d8a1b83e...`, `nexus-quant-agent/index.ts` `08a6fc56...`, `quant/futures-fetch.ts` `97ef462e...`.
- All exact-head checks SUCCESS (`test`, Gitleaks, Trivy, Branch source policy).
- Preservation assertions: 7 core task types present, `CANDLE_FETCH_LIMIT=300`, history CAS RPCs, `selectExternalBenchmark`, `QUANT_AGENT_TIMEOUT_MS=35000`, reason-code propagation; no hardcoded `fapi.binance.com`, no order/withdrawal path.

## 2. Read-only live state checks (operator)
1. `GET https://api.supabase.com/v1/projects/$PROJECT_REF/functions` — verify `nexus-agent-runtime` and `nexus-quant-agent`: `status=ACTIVE`, `verify_jwt=true`, `updated_at` newer than baseline (`1798689750430` for runtime).
2. SELECT-only SQL on `radar-nexus-core` (same guards as `docs/quant/audit-quant-agent-execution-readonly-20270102.sql`):
   - `runtime_controls`: `worker_enabled=true`, `paused=false`, `kill_switch=false`, `autonomy_stage=1`, `daily_budget_usd=0`, `max_concurrency=1` (unchanged).
   - `nexus.tasks` recent 30 min: new `quant.analyze` successes on attempt 1; any failure `output_ref` now carries `quant_agent_execution_failed:<CODE>` (never generic-only); `task_type_not_allowed` absent.
   - `nexus.audit_events` `worker.tick` failure details include specific reason codes.
3. Public read-only proof (no credentials): `node --no-warnings scripts/quant-agent-execution-proof.mjs BTCUSDT M5` — expect `quant.analyze:` JSON with `NO_SIGNAL`/`NEUTRAL` at unchanged 0.65/0.60 and all safety flags false.

## 3. Pass / fail criteria
| Check | PASS | FAIL → action |
|---|---|---|
| Functions | Both ACTIVE, verify_jwt=true | Stop; rollback to `dd1b55f` sources via BOS-authorized redeploy |
| Safety controls | Unchanged, budget 0, no new agent approval | Stop; revert |
| Fresh `quant.analyze` | Success attempt 1 or explicit `quant_agent_execution_failed:<CODE>` on transient source failure | Investigate specific code; do not relabel failure as success |
| Genuine signal | Only `SIGNAL_READY` with score ≥0.65 AND risk ≥0.60 AND fresh/spread/liquidity pass | Keep SIGNAL VALIDATION BLOCKED; no threshold change |

## 4. Rollback (BOS-authorized only)
Redeploy exact previous sources from `dd1b55f103e4a5fba8ff2716ac1c86777cdbf963` (`nexus-agent-runtime` SHA256 `18400845...`, `nexus-quant-agent` SHA256 `0e33f96c...`). No DB migration, permission, RLS or secret change to reverse.
