# RADAR AI V2 — NEXT TASK
Updated: 2026-12-04

## Current verified state
- NEXUS chat → Task Queue → Quant Agent → task result: connected and live-verified.
- Supabase Edge Functions: `nexus-quant-agent` v2 ACTIVE; `nexus-agent-runtime` v17 ACTIVE.
- Quant engine: 186 formulas; rolling warm-up from 20 closed candles; signal/SL/TP proposal gates active.
- Latest BTCUSDT H1 task succeeded: 186 total, 134 evaluated, 127 history-ready; `NO_SIGNAL` due neutral direction and risk filter 0.4213 below 0.60. No order created.
- Quant Agent permissions: proposal-only; private account read, paper trade, execute trade and withdrawals disabled.
- Binance Futures Testnet order adapter and authenticated backend route are implemented on PR #293; tests 241/241 and Trivy/Gitleaks pass.
- PR #293 merge is blocked by required external GitHub app checks still queued. Do not bypass branch protection.
- Hostless Build/LIVE deployment is not yet verified. Dedicated Binance Futures Testnet API credentials and NEXUS-scoped dispatch credentials are not configured/verified.

## Priority order
1. Resolve PR #293 required external checks (Netlify, Render, Northflank, Hostless and Supabase integrations); merge only after all required checks pass.
2. Verify Hostless Build and LIVE version after merge; confirm the Testnet order endpoint is present and remains disabled by default.
3. Add a least-privilege NEXUS → Testnet order dispatch bridge with explicit feature gate, scoped secret, idempotent task/order ledger and audit trail.
4. Add position sizing, exposure limits, daily-loss/drawdown controls, max positions, spread/slippage/fee checks and kill switch.
5. Implement protective stop-loss and TP1/TP2/TP3 orders with partial-fill reconciliation and safe close behavior.
6. Provision separate Binance Futures Testnet credentials; run end-to-end Testnet order, fill, cancel, protective-exit and recovery tests.
7. Independent QA/security review. Live trading and withdrawals remain OFF; no production real-money activation without explicit BOS approval.

## Stop conditions
- Any missing/stale market data, credentials, position state, risk limit, audit write, idempotency check or kill-switch signal blocks order submission.
- Never reuse production read-only Binance credentials as Testnet credentials.
- Never expose secrets or enable withdrawals.
