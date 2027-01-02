# Root Cause Analysis — `quant_agent_execution_failed` (`quant.analyze` BTC M5, Master Context §323)

**Scope:** isolated hotfix branch `hotfix/quant-agent-execution-failed-20270102` from `main` `4acade62`. Rp0; no production deploy, merge, migration, secret, permission, Kill Switch, Autonomy Stage, strategy or threshold change. `paper_trade=false`, `execute_trade=false`, `withdraw=false` unchanged; Quant Gate `0.65/0.60` unchanged.

## Evidence (read-only)
- `docs/quant/quant-gate-deployment-verification-20261231.md` (§323): after `nexus-agent-runtime` deploy from develop `dd1b55f` at `2026-12-31T04:02:30Z`, BTCUSDT M5 `quant.analyze` (`55963f8b...`, `77b2828a...`) failed 3 attempts → `dead_letter` with `quant_agent_execution_failed`; transient `task_type_not_allowed` occurred during rollout but was resolved on `75e69acd...`.
- SELECT-only production diagnostic `docs/quant/audit-quant-agent-execution-readonly-20270102.sql` (Actions run `53247518230`, 2 Jan 2027):
  - `worker.tick` failures: `quant_agent_execution_failed` ×54 (last `2026-12-31T11:45:05Z`), `binance_public_market_unavailable` ×5 (last `2027-01-01T14:21:02Z`). **0 new `quant_agent_execution_failed` after 31 Dec 11:45Z.**
  - `quant.analyze` dead_letters in 48h: 14 `quant_agent_execution_failed` (last `2026-12-31T05:29:05Z`), 4 `task_deadline_expired`; `quant_analyze_succeeded_48h=1109`.
  - 20 most recent BTCUSDT M5 tasks all `succeeded` on attempt 1; `nexus.quant_formula_history` BTCUSDT M5 revision 548, `last_bar_as_of=2027-01-02T04:15:00+00:00`.
  - No `task_type_not_allowed` in recent failures. That rollout-only allowlist error is a separate cause and is **not** part of `quant_agent_execution_failed`.
- Public proxy `GET https://radar-ai-v2.hostless.app/api/quant/binance` for BTCUSDT/ETHUSDT M5 `klines?limit=250`, `bookTicker`, `depth` returned HTTP 200 (249 closed candles, 0 gaps), proving valid M5 input is processed correctly when public data is healthy.

## Root cause
The M5 dead_letter incident was a **transient upstream public-data/retry-budget failure amplified by diagnostic loss**, not a deterministic M5 candle or gate defect:

1. `nexus-agent-runtime/index.ts` called `/functions/v1/nexus-quant-agent` with `AbortSignal.timeout(25000)` and collapsed **every** non-OK / malformed / timed-out response into one generic `quant_agent_execution_failed` (`await upstream.json().catch(() => ({}))`). The upstream `error` code was discarded, so audit only recorded the generic label (confirmed: all 54 worker.tick failure details were the identical string).
2. `nexus-quant-agent/index.ts` `fetchJson()` retried 429/5xx up to 3 times with `12000ms` per attempt and 250/500ms backoff: worst case ~37s > the caller's 25s timeout, and sub-second backoff cannot clear the public proxy's 60s per-IP 120 req/min rate limit (`server.js` `quantBinanceLimited`). Cron runs `quant.analyze` (BTC/ETH M5), `quant.universe_scan` (~31 proxy requests/task) and ICT scans through the same shared egress IP, so bursts produced 429/502/timeout → HTTP 503 → worker generic failure.
3. Canonical queue retry (`attempt_count<3`, 15s/30s backoff) re-ran during the same rate-limit/backlog window; `task_deadline_expired` (15 min) also removed queued tasks during rollout. After three failures, `nexus_finish_task` moved the task to `dead_letter`. In the deployed develop runtime, optimistic `nexus.quant_formula_history` revision conflicts (`QUANT_HISTORY_SAVE_FAILED`) are another collapsed 503 source.

## Fix (minimal, fail-closed)
- Extracted `supabase/functions/nexus-quant-agent/quant/futures-fetch.ts`: bounded `fetchJson` (8s per attempt, 2 retries, `Retry-After` capped to 3s, deterministic `PUBLIC_MARKET_DATA_TIMEOUT` / `PUBLIC_MARKET_DATA_UNAVAILABLE` codes, total budget 30s) plus unchanged `parseCandles`/`parseTicker`/`parseOrderBook` validation.
- `supabase/functions/nexus-quant-agent/index.ts`: imports the shared helpers and propagates known reason codes instead of masking them as `QUANT_ANALYSIS_FAILED`.
- `supabase/functions/nexus-agent-runtime/index.ts`: `QUANT_AGENT_TIMEOUT_MS = 35000` (> 30s downstream budget, < 90s lease), distinguishes `QUANT_AGENT_TIMEOUT` / `QUANT_AGENT_UNREACHABLE`, and preserves sanitized upstream reason as `quant_agent_execution_failed:<CODE>` in task error/audit. Fatal failures are never reported as `succeeded`.
- `supabase/functions/nexus-agent-runtime/quant-output.js`: binds output to the task's `symbol`/`timeframe` and requires a valid `snapshot`; keeps strict safety and size checks.
- CI exact-head coverage adds `deno check` for `nexus-quant-agent` and canonical `nexus` 0001..0008 queue chain + `20270102_quant_analyze_retry_idempotency_smoke.sql` on disposable PostgreSQL.

## Verification
- `npm test` with `RADAR_TEST_PG_URL` (disposable PostgreSQL 18.7): 316 pass / 0 fail / 2 skip (318 total), including 7 new `test/quant-agent-execution.test.js` regressions.
- Real public read-only `quant.analyze` proof (`scripts/quant-agent-execution-proof.mjs BTCUSDT M5`): 186 formulas, 133 evaluated, 128 history-ready, warmup 20; `NO_SIGNAL` / `NEUTRAL`, score `-0.2461` (< 0.65), risk `0.5255` (< 0.60), blockers `DIRECTION_NOT_CONFIRMED`, `RISK_FILTER_REJECTED`, `trade_plan=null`, all safety flags false.

## Residual blockers
- Production still runs `nexus-agent-runtime` deployed from develop `dd1b55f` (different source from `main`). Applying this `main` hotfix and reconciling deployed source requires explicit BOS approval; no deploy was performed.
- No genuine `ACCEPTED` signal at unchanged 0.65/0.60 and no production virtual-position E2E exist. Status: **ENGINE FIXED — SIGNAL VALIDATION BLOCKED**.
