# RADAR AI V2 — NEXT TASK
Updated: 2026-12-04

## Verified
- NEXUS chat → Task Queue → scheduled worker → Quant Agent is live and verified.
- `nexus-quant-agent` v2, `nexus-agent-runtime` v17 and `nexus-chat` v26 are ACTIVE.
- BTCUSDT H1 quant task succeeded with 186 formulas, 134 evaluated and 127 history-ready after 20-bar warm-up. Result was `NO_SIGNAL` because risk filter 0.4213 was below 0.60. No order created.
- PR #300 merged: Quant workspace source now dispatches analysis through NEXUS and renders proposal-only SL/TP or blockers.
- Owner-scoped task status RPC applied and verified; anon/authenticated denied, service_role allowed.
- PR #301 merged: Hostless monitor reports API metadata errors as UNKNOWN, verifies Quant UI assets and verifies a Testnet-only adapter with live orders disabled.
- Exchange Order Adapter source is now rebased on current main in `hotfix/exchange-order-adapter-rebased`. Original PR #293 is obsolete/diverged; new PR and fresh CI required.
- Hostless LIVE commit, Quant UI asset and adapter presence still need exact verification. Testnet credentials are not configured.

## Priority
1. Complete CI/security for the rebased Exchange Order Adapter branch; create fresh PR from current main.
2. Resolve required external GitHub app check runs (Netlify, Render, Northflank, Hostless, Supabase) if they remain queued; do not bypass branch protection.
3. Merge only after required checks pass; verify Hostless deployment metadata, Quant UI asset and adapter status via LIVE monitor.
4. Implement least-privilege NEXUS → Testnet order dispatch with scoped secret, durable idempotent order ledger, audit trail and default-OFF gate.
5. Add position sizing, exposure/daily-loss/drawdown caps, max positions, spread/slippage/fees, kill switch and protective SL/TP1/TP2/TP3 order management.
6. Provision separate Binance Futures Testnet credentials and complete end-to-end Testnet fill/cancel/exit/recovery QA.
7. Live trading and withdrawals remain OFF pending separate BOS approval.

## Stop conditions
- Missing/stale market data, credentials, position state, risk limit, audit persistence, idempotency or kill-switch check blocks order submission.
- Never reuse production read-only Binance credentials as Testnet credentials.
- Never expose secrets or enable withdrawals.
