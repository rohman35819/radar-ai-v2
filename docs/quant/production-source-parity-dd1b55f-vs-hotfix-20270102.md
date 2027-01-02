# Production Source Parity & Compatibility Audit — `dd1b55f` vs `main` vs Hotfix `00e3c97e` vs Reconciled `56887299`

**Read-only audit, 2 January 2027. Rp0; no deploy, no production change.** Execution provenance: deployed `nexus-agent-runtime` exact file SHA256 `184008458e7dcdc3...` matches develop `dd1b55f103e4a5fba8ff2716ac1c86777cdbf963` per §323 / deployment workflow `52898119411`.

## 1. Executive conclusion
| Candidate source | Deployed-function preservation | Verdict |
|---|---|---|
| `main` `4acade62` / PR #525 hotfix `00e3c97e` | **NO — CRITICAL REGRESSION** | `nexus-agent-runtime` 332 lines vs production 809; 3 vs 9 task types; 10 vs 25 RPCs; deletes `quant.universe_scan`, `paper.cycle`, `paper.monitor`, `division.*`, `orchestration.handoff`, `division-executors.mjs`, `task-evaluation.mjs`, paper modules, formula history persistence, W1. **Must NOT be deployed over production.** |
| Reconciled `fix/prod-runtime-quant-retry-20270102` `56887299` (PR #526) | **YES — exact deployed base + targeted fix** | Based on `dd1b55f`; preserves all 9 task types, 25 RPCs, 4 module imports, 300-candle fetch, formula history CAS, W1, benchmark selection; adds only bounded retry and reason-code propagation. |

## 2. File-level inventory (SHA256 prefix)
| File | Production `dd1b55f` | `main` `4acade62` | PR #525 `00e3c97e` | Reconciled `56887299` |
|---|---|---|---|---|
| `supabase/functions/nexus-agent-runtime/index.ts` | `184008458e7dcdc3` (809 ln) | `0679d3af26c0f2b1` (313 ln) | `0265f545015967d4` (332 ln) | `d8a1b83ebeb55793` |
| `supabase/functions/nexus-agent-runtime/quant-output.js` | **ABSENT** | `6213b7754d` (37 ln) | `5fa48ce87a` (45 ln) | **ABSENT** (preserved) |
| `supabase/functions/nexus-agent-runtime/division-executors.mjs` | `18ef0c816f` (217 ln) | **ABSENT** | **ABSENT** | `18ef0c816f` (unchanged) |
| `supabase/functions/nexus-agent-runtime/task-evaluation.mjs` | `dfddcc6202` (27 ln) | **ABSENT** | **ABSENT** | `dfddcc6202` (unchanged) |
| `supabase/functions/nexus-agent-runtime/deno.json` | **ABSENT** (`supabase/functions/deno.json` used) | `e3075b87a9` | `e3075b87a9` | **ABSENT** (preserved) |
| `supabase/functions/nexus-quant-agent/index.ts` | `0e33f96c28526031` (253 ln) | `d08fedab7b8b4812` (185 ln) | `2620c8b1b1f3115d` (114 ln) | `08a6fc56c65d6393` |
| `supabase/functions/nexus-quant-agent/signal.js` | `cacb80884e` (152 ln, tick-size + expiry) | `5eeac7da9d` (79 ln) | `5eeac7da9d` | `cacb80884e` (unchanged) |
| `supabase/functions/nexus-quant-agent/quant/quantEngine.ts` | `99b0862c5f` (5517 ln) | `3d0b29ca19` (5468 ln) | `3d0b29ca19` | `99b0862c5f` (unchanged) |
| `supabase/functions/nexus-quant-agent/quant/futures-fetch.ts` | **ABSENT** | **ABSENT** | `9918617777` | `97ef462e98dac216` |
| `supabase/functions/nexus-chat/index.ts` | `92cdf8cff3` (306 ln) | `4ccd3c2c8d` (383 ln) | `4ccd3c2c8d` | `92cdf8cff3` (unchanged) |
| `supabase/functions/nexus-scheduled-worker/index.ts` | `751d3e14be` (84 ln) | **ABSENT** | **ABSENT** | `751d3e14be` (unchanged) |
| `supabase/functions/_shared/neurales/index.mjs` | **ABSENT** | `7a607f6261` | `7a607f6261` | **ABSENT** (preserved) |
| Identical in all three | `ict.js` `34217d2c77`, `universe.js` `db65764717`, `futures-source.mts` `6fdbab020a`, `benchmark-input.mts` `60a6696cf8` | | | |

## 3. Function & capability inventory — `nexus-agent-runtime`
**Production `dd1b55f` (9 task types):** `system.healthcheck`, `knowledge.ingest`, `quant.analyze`, `quant.universe_scan`, `division.audit`, `division.research`, `orchestration.handoff`, `paper.cycle` (opt-in), `paper.monitor` (opt-in).
**PR #525 / `main` (3 task types):** `system.healthcheck`, `knowledge.ingest`, `quant.analyze`. **6 task types would be lost.**

**Production RPC set (25):** `nexus_agent_message_send`, `nexus_claim_task`, `nexus_division_health_internal`, `nexus_enqueue_paper_proposal`, `nexus_enqueue_routine_health`, `nexus_enqueue_task`, `nexus_escalate`, `nexus_finish_task`, `nexus_heartbeat_task`, `nexus_ingest_knowledge`, `nexus_ingest_knowledge_task`, `nexus_memory_stats`, `nexus_orchestrator_agent_id`, `nexus_paper_mvp_get_proposal`, `nexus_paper_mvp_monitor_cycle`, `nexus_paper_mvp_open_plan_with_fill`, `nexus_paper_mvp_open_plans`, `nexus_record_ict_quant_decision`, `nexus_record_task_evaluation`, `nexus_record_worker_tick`, `nexus_retrieve_division_memory`, `nexus_retrieve_knowledge`, `nexus_save_task_result`, `nexus_start_task`, `nexus_store_ict_universe_scan`.
**PR #525 / `main` (10):** subset above; **15 production RPC call sites would be lost.**

**Production imports (9):** `../../../src/paper/{decision-sizing,mvp-config,proposal-source}.mts`, `../nexus-quant-agent/{ict.js,universe.js,quant/futures-source.mts}`, `./division-executors.mjs`, `./task-evaluation.mjs`, `npm:@supabase/supabase-js@2.49.1`. `main` imports only `../_shared/neurales/index.mjs`, `./quant-output.js`, supabase-js.
**Env vars:** production uses `RADAR_BINANCE_FUTURES_BASE`, `RADAR_BINANCE_FUTURES_MODE`, `NEXUS_PAPER_WORKER_ENABLED` (absent from production by design), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`; `main` uses only the last two.

## 4. Function & capability inventory — `nexus-quant-agent`
| Capability | Production `dd1b55f` | PR #525 / `main` | Reconciled `56887299` |
|---|---|---|---|
| `CANDLE_FETCH_LIMIT` | **300** (Batch42 requires ≥257 closed candles) | 250 (breaks Batch42 parity) | **300 preserved** |
| DB rolling formula history CAS (`nexus_load_quant_formula_history`, `nexus_save_quant_formula_history`) | YES | NO | **YES preserved** |
| `selectExternalBenchmark` (self-exclusion) | YES | NO (self-correlation) | **YES preserved** |
| `/fapi/v1/exchangeInfo` + PRICE_FILTER `tickSize` | YES | NO | **YES preserved** |
| `W1` support + `intervalMs` map | YES (`604800000`) | ALLOWED_TIMEFRAMES lacks W1 in quant-agent | **YES preserved** |
| `signal.js` tick rounding + proposal expiry | YES | NO | **YES preserved** |
| Bounded retry/reason codes | NO (12s×3 ≈37s > 25s worker) | YES (8s×3 ≤30s, 35s worker) | **YES applied** |

## 5. Migration dependency analysis
- **Shared core (both branches, through `0023`):** `20261127_0001`–`0003`, `20261128_0002`–`0006`, `20261204_0007`–`0008`, `20261205_0009`–`0010`, `20261206_0009`–`0010`, `20261207_0011`–`0017`, `20261208_0018`–`0020`, `20261209_0021`, `20261214_0022`, `20261216_0023`.
- **Develop / production-only additions:** `20261211_0011_paper_mvp_staged_exits.sql` (expanded), `20261216_0024_paper_mvp_worker_account_monitor.sql`, `20261218_0024_paper_trading_learning.sql`, `20261219_ledger_bridge_*`, `20261220_paper_worker_*`, `20261221_0026_quant_universe_scan_results.sql`, `0027`, `0028`. Read-only audit `53250674117` confirms these tables exist in production (`paper_mvp_*`, `quant_universe_scan_results`, `quant_research_evaluations`, `quant_formula_history`).
- **Our fixes require ZERO new migrations, zero RLS/grant/permission changes.** Reconciled branch runs the same schema as production; PR #525 adds only a disposable-test SQL smoke.

## 6. Additional compatibility risks discovered (not modified)
1. **NEURALESE N1 mismatch:** production `nexus-chat` v36 (deployed from `472046ca`, `main`) encodes `v="N1"` `REQ/TASK.SUBMIT` envelopes, while `dd1b55f`'s `nexus-agent-runtime` has no NEURALESE decoder (`_shared/neurales` deleted on develop). N1-enqueued `quant.analyze` tasks would be parsed as plain JSON and rejected (`quant_symbol_missing_or_invalid`). Legacy JSON scheduler tasks are unaffected. Verify deployed `nexus-chat` source before any N1 task submission.
2. **Division 04 division-task lease bug (fixed in reconciled `56887299`):** `dd1b55f` called `nexus-quant-agent` with `{symbol, timeframe}` only, while `nexus-quant-agent` requires `task_id`, `worker`, `fencing_token` → `QUANT_TASK_LEASE_REQUIRED`. Reconciled branch passes the live lease.
3. **`quant_result_too_large` risk:** deployed detail includes `diagnostics` + `market` with a 1900-char cap; observed real BTC M5 detail ~1,260 chars, safe at current depth=100/ticker sizes. Monitor if order-book formatting changes.

## 7. Proof of preservation
`test/quant-agent-execution.test.js` PROD-05 on reconciled branch `56887299` asserts presence of all 9 task types, all 25 RPCs, all 4 module imports, `CANDLE_FETCH_LIMIT=300`, history RPCs, `selectExternalBenchmark`, W1, and no order/withdrawal path. Exact-head CI `53250489956`: 874 pass / 0 fail / 4 skip, `deno check` on all 4 Edge functions PASS, Gitleaks/Trivy PASS.
