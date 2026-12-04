# NEXUS Cron → Edge Worker → Task Queue → Quant Agent E2E
Date: 2026-12-04
Project: radar-nexus-core
Supabase project ref: zhvznjcsxrtybqcpbryu
Repository: rohman35819/radar-ai-v2

## Live architecture verified

1. Supabase Cron job `nexus-edge-worker-tick` runs every minute (`* * * * *`).
2. Cron uses Vault references `nexus_project_url` and `nexus_worker_token` to POST to `/functions/v1/nexus-scheduled-worker`. Secret values were not read or logged.
3. `nexus-scheduled-worker` is ACTIVE v14, validates the 64-character hex worker token via `nexus_validate_worker_token`, then forwards to `nexus-agent-runtime` with the service-role authorization.
4. `nexus-agent-runtime` is ACTIVE v16 and processes `nexus.tasks` using claim/start/heartbeat/finish RPCs, leases, fencing tokens and audit events.
5. `nexus-quant-agent` is ACTIVE v1 and reads public Binance USD-M market data only.
6. NEXUS Chat is ACTIVE v24. Its source contains the authenticated chat path that detects explicit Quant-analysis requests, calls `nexus_enqueue_task` with a deterministic idempotency key, and attempts an immediate worker tick; if immediate dispatch is unavailable, it leaves the task queued for Cron.

## Runtime controls observed

- worker_enabled=true
- paused=false
- kill_switch=false
- autonomy_stage=1
- max_concurrency=1
- daily_budget_usd=0

Approved Quant Trading Agent (Division 04) capability manifest:
- read_public_market=true
- run_quant_engine=true
- read_private_account=false
- propose_signal=false
- paper_trade=false
- execute_trade=false
- withdraw=false

No exchange order or withdrawal capability is granted.

## Cron-driven end-to-end test

A bounded read-only task was enqueued through the same database RPC used by NEXUS Chat:

- Task ID: `58adc637-3eb2-4df9-aefc-14afbb26a7c3`
- Type: `quant.analyze`
- Input: BTCUSDT / H1
- Requested by: `system.integration-test`
- Idempotency key: `nexus-cron-queue-e2e-20261204-1018`
- Cron run: #857, started 2026-12-04 10:18:00 UTC, succeeded.
- Task claim: 2026-12-04 10:18:01 UTC, attempt 1, fencing token 1.
- Task start: succeeded.
- Heartbeat: succeeded.
- Finish: succeeded at 2026-12-04 10:18:02 UTC.
- Final task status: `succeeded`.
- Audit events: `task.claim`, `task.start`, `task.heartbeat`, `task.finish`.

Quant output summary:
- formula_count=186
- evaluated_count=134
- signal_state=WARMUP_REQUIRED
- as_of=2026-12-04T10:00:00Z
- no directional signal emitted
- no order created

This verifies the live Cron → scheduled Edge Worker → runtime → persistent task queue → approved Quant Agent → finalization/audit path for one read-only Quant task.

## Important scope limits

- The Cron-to-worker-to-queue-to-Quant-Agent pipeline has one verified end-to-end Cron-driven task completion.
- NEXUS Chat v24 source wiring to the queue is verified by inspection, but this audit did not execute a chat request through a live authenticated browser session. Do not label the chat UI-to-queue path independently E2E-tested until that test is run.
- This does not establish 24/7 multi-agent autonomy, paper trading, live trading, exchange order adapter connectivity, or withdrawal capability.
- One task is not the required three-cycle pilot. Additional isolated failure/recovery tests are still required.
- Do not raise autonomy stage, enable trading, add paid resources, or change secrets/permissions without the applicable approval gates.

## Next engineering gates

1. Run authenticated NEXUS Chat → enqueue → Cron completion test using a BOS-owned test request; verify the conversation response includes the real task ID/status and never reports a signal as an order.
2. Divisi 06: isolated tests for duplicate ticks, concurrent claims, lease expiry/reclaim, stale fencing, retry/dead-letter, kill switch and audit atomicity.
3. Divisi 05 independently validates runtime controls and failure behavior.
4. Divisi 01 reviews Vault, worker-token validation, service-role forwarding and least privilege.
5. Only after the above, request approval for a bounded three-task Stage 0/1 observation pilot. Keep execute_trade=false and withdraw=false.
