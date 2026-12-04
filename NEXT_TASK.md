# RADAR AI V2 — NEXT TASK
Updated: 2026-12-04

## Verified
- NEXUS chat → Task Queue → scheduled worker → Quant Agent is live and verified.
- nexus-quant-agent v2, nexus-agent-runtime v17 and nexus-chat v26 are ACTIVE.
- BTCUSDT H1 quant task succeeded with 186 formulas, 134 evaluated and 127 history-ready after 20-bar warm-up. Result was NO_SIGNAL because risk filter 0.4213 was below 0.60. No order created.
- PR #300 merged: Quant workspace source dispatches authenticated analysis through NEXUS and renders proposal-only SL/TP or blockers.
- Owner-scoped task status RPC applied and verified; anon/authenticated denied, service_role allowed.
- PR #301 merged: Hostless monitor verifies Quant UI assets and Testnet-only adapter status, and treats non-200 deployment metadata as UNKNOWN.
- PR #302 merged: Exchange Hub contains Binance Futures Testnet-only adapter and authenticated POST route. Dual gates OFF; separate Testnet credentials required.
- Hostless LIVE currently detects Quant workspace UI but still reports Exchange Order Adapter absent. Hostless deployment metadata failure reason is not yet visible; PR #303 adds sanitized status/commit logging.

## Priority
1. Complete CI/security for PR #303, merge it, and inspect the exact Hostless deployment status/commit.
2. Resolve Hostless build/deploy or API permission issue; verify LIVE /api/exchanges/status reports adapter present, Testnet-only, live disabled.
3. Implement NEXUS → Testnet order-task dispatch with scoped secret, durable idempotent order ledger, audit trail and default-OFF gate.
4. Add position sizing, exposure/daily-loss/drawdown caps, max positions, spread/slippage/fees, kill switch and protective SL/TP1/TP2/TP3 order management.
5. Provision separate Binance Futures Testnet credentials and complete end-to-end Testnet fill/cancel/exit/recovery QA.
6. Live trading and withdrawals remain OFF pending separate BOS approval.

## Stop conditions
- Missing/stale market data, credentials, position state, risk limit, audit persistence, idempotency or kill-switch check blocks order submission.
- Never reuse production read-only Binance credentials as Testnet credentials.
- Never expose secrets or enable withdrawals.
