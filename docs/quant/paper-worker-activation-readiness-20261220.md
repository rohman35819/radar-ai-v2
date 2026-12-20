# Paper Trading worker activation readiness — 20 December 2026

Status: **BLOCKED**, awaiting one explicit BOS decision: activate the already-tested enqueue/worker path in production. No activation was performed.

## What changed since the last report

**Hostless proxy depth residual is RESOLVED.** The live app had been deployed at commit `55d2af78` (main), whose `lib/quant-binance-proxy.js` allowlist was `[5,10,20,50]`; PR #449 (`4624c6dd0eac7e7089fea664634e7b3c1b2d18c9`) added `100` on develop but was never deployed. Audit run `50606741519` proved the current key has `apps:read, apps:write, deployments:read, deployments:write, logs:read` and that the deployed commit was `55d2af78` with `fix_deployed=false`. BOS had already authorized this proxy deploy.

- Triggered `POST /v1/apps/radar-ai-v2/deployments` with pinned commit `4624c6dd…` → deployment `6b279de7c2f94e7c3d8cc643`, status `DEPLOYMENT_SUCCESSFUL` (runs `50606850363`, `50606961057`, `50607159678`).
- Post-deploy audit `50607388997`: `latest_deployment_id=6b279de7c2f94e7c3d8cc643`, `commit=4624c6dd…`, `fix_deployed=true`.
- Live probes: `limit=5/10/20/50/100 → HTTP 200`, `limit=500 → HTTP 400`; klines/bookTicker/exchangeInfo → HTTP 200. `DEPTH_100_STILL_REJECTED` is gone.

## Worker readiness evidence (disposable only)

- Focused tests: `paper-worker-fault-injection`, `paper-mvp`, `paper-durable-store`, `paper-real-signal-proof` — **35/35 pass**, covering crash-before-commit, finalize retry, lease/fencing, pause/Kill Switch, restart recovery and replay idempotency.
- `npm test`: **844 tests / 842 pass / 0 fail / 2 skipped**.
- Disposable PostgreSQL 16 full migration chain applied; `20261216_0024_paper_mvp_worker_account_monitor_smoke.sql` and `20261218_0024_paper_trading_learning_smoke.sql` both `BEGIN/DO/ROLLBACK` PASS.
- `scripts/ict-quant-risk-ledger-proof.mjs` on disposable DB: **`ICT_RISK_LEDGER_PROOF PASS`** with real public BTCUSDT W1 klines (checksum `299-944b…`), linking ICT `SIGNAL_READY` → fenced task → risk-sized decision.
- Production ledger bridge is deployed and verified (0021/0022/0023, RLS forced, service-role-only RPCs, `ledger_rows=0`); NEXUS read action and both Edge Functions are ACTIVE with JWT verification.

## Real signal status after proxy fix

Fresh 25-combination real-data scan (`docs/quant/quant-gate-evidence-20261220.json`): **0 `SIGNAL_READY`**. `DIRECTION_NOT_CONFIRMED` 25/25; `RISK_FILTER_REJECTED` 22/25. Three combinations (BNBUSDT M5, SOLUSDT M15, XRPUSDT M15) now **pass** the 0.60 risk gate but still fail the 0.65 direction gate (composite −0.227, +0.073, +0.025). This confirms the risk gate is attainable; the remaining strategy blocker is directional consensus, not data or proxy parsing.

Production scanner still shows real ICT `SIGNAL_READY` rows, but bridge tasks/decisions remain 0 because enqueue/worker is intentionally OFF.

## The one remaining decision required from BOS

Explicit authorization to activate the **already-tested** production enqueue/worker path only:

1. call `nexus_enqueue_due_ict_quant_tasks` on the deployed bridge;
2. enable the agent-runtime worker path and the DB gate using the audited PR #433 migration (`20261216_0024_paper_mvp_worker_account_monitor.sql`);
3. keep `paper_trade`, `execute_trade`, `withdraw`, live execution, orders, Testnet, Kill Switch, Autonomy Stage and thresholds 0.65/0.60 unchanged;
4. preserve the dual opt-in (`paper_worker_enabled` + `NEXUS_PAPER_WORKER_ENABLED`) and the fenced lease/fencing-token design;
5. roll back by disabling the two flags and, if required, applying the tested 0023 rollback — no ledger data deletion.

Until that decision is given, Paper Trading remains **BLOCKED**; this document does not activate anything. Rp0.
