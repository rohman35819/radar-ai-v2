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
