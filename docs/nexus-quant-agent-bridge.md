# NEXUS Quant Agent Bridge

## Purpose
Connect the existing deterministic TypeScript Quant engine to the canonical NEXUS queue without rebuilding the Quant workspace or granting financial permissions.

## Scope
- Agent registry: `Quant Trading Agent`, Division 04, approved for public market reads and deterministic Quant evaluation only; no directional signal is emitted until rolling formula history is persisted and validated.
- Task type: `quant.analyze`, autonomy stage `propose`.
- Market data: Binance USD-M public REST candles, book ticker and depth for BTCUSDT/ETHUSDT only.
- Engine: existing `src/quant/quantEngine.ts` plus formula batches 24–41 bundled into the Edge Function; batches 1–23 are in the engine module.
- Path: explicit NEXUS Chat run command → `nexus_enqueue_task` → one-minute Cron → `nexus-scheduled-worker` → `nexus-agent-runtime` → `nexus-quant-agent`.

## Safety boundary
- Research snapshot only. One-shot execution has no persisted rolling formula history, so it emits `WARMUP_REQUIRED` and no directional signal.
- No private account, balance, position, credential, order endpoint, paper order, testnet order, live order or withdrawal.
- Stage 1 allows proposal-stage knowledge ingestion and the new `quant.analyze` task only; daily budget remains USD 0 and concurrency remains 1.
- This bridge does not connect APM or the Exchange Order Adapter.

## Chat dispatch
Only explicit action commands such as “jalankan analisis Quant Trading” enqueue a task. Ordinary questions mentioning Quant do not dispatch. Defaults: BTCUSDT / H1. Allowed symbols: BTCUSDT, ETHUSDT. Allowed intervals: M5, M15, M30, H1, H4, D1.

## Release gates
- Exact-head Node tests, strict TypeScript, Deno checks, disposable PostgreSQL migration/queue smoke tests, branch policy, Gitleaks and Trivy must pass.
- Deploy `nexus-quant-agent` and updated `nexus-agent-runtime` / `nexus-chat` only after merge and exact-head CI.
- Verify one explicit chat request creates one idempotent task, one worker claim, a successful Quant snapshot and an audit event.
- Do not claim a trading signal or automated order until persisted formula history, paper simulation, independent risk validation and order/fill reconciliation are implemented and tested.


## Production verification — 2026-12-04
- PR #294 merged to `develop` at `f8546a1cfd5969dd2f5d911d16dc00129cb189e8`.
- Migration `nexus_quant_agent_dispatch_20261204` applied successfully.
- Deployed Supabase functions: `nexus-quant-agent` v1 ACTIVE, `nexus-agent-runtime` v16 ACTIVE, `nexus-chat` v24 ACTIVE. Existing scheduler v14 remains active.
- Agent registry and Stage 1 controls verified. Stage 1 is proposal-only, budget USD 0, concurrency 1, no private account or financial execution permissions.
- Production task `5a425a93-1535-4da1-a6a0-95bb9bc5841b` completed successfully for BTCUSDT/H1. Audit records confirm claim, start, heartbeat and finish.
- Result: 186 formulas registered, 134 evaluated, 52 unavailable; `WARMUP_REQUIRED`. No directional signal or order was emitted.
- The real authenticated NEXUS Chat UI dispatch still requires a BOS session check; the queue-to-engine path is verified.
- Next engineering milestone: persist rolling formula history, then connect the paper simulator and risk gates. Do not enable testnet/live order paths until paper validation and independent risk checks pass.
