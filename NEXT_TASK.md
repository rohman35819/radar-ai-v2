# RADAR AI V2 — NEXT TASK
Updated: 2026-12-04

## Verified
- NEXUS chat → Task Queue → scheduled worker → Quant Agent is live and verified.
- nexus-quant-agent v2, nexus-agent-runtime v17 and nexus-chat v26 are ACTIVE.
- BTCUSDT H1 task succeeded with 186 formulas, 134 evaluated and 127 history-ready after 20-bar warm-up. Result was NO_SIGNAL because risk filter 0.4213 was below 0.60. No order created.
- PR #300 merged: Quant workspace source dispatches authenticated analysis through NEXUS and renders proposal-only SL/TP or blockers.
- Owner-scoped task status RPC applied and verified; anon/authenticated denied, service_role allowed.
- PR #301 merged: Hostless monitor verifies Quant UI assets and Testnet-only adapter status, and treats non-200 deployment metadata as UNKNOWN.
- PR #302 merged: Exchange Hub source contains Binance Futures Testnet-only adapter and authenticated POST route. Dual gates OFF; separate Testnet credentials required.
- PR #304 merged: Hostless monitor logs sanitized deployment ID/status and deployed-vs-expected commit.
- LIVE Quant UI is verified (page/script HTTP 200; NEXUS dispatch/status markers present). LIVE Exchange Hub status returns HTTP 200 but adapter field is absent. The adapter source is merged, but Hostless deployment is not yet verified.

## Priority
1. Obtain the next Hostless monitor result with deployment ID/status/commit; resolve stale deployment, failed build or API scope issue.
2. Verify LIVE /api/exchanges/status reports exchanges.binance.order_adapter present, environment testnet, live orders disabled.
3. Implement NEXUS → Testnet order-task dispatch with scoped secret, durable idempotent order ledger, audit trail and default-OFF gate.
4. Add position sizing, exposure/daily-loss/drawdown caps, max positions, spread/slippage/fees, kill switch and protective SL/TP1/TP2/TP3 order management.
5. Provision separate Binance Futures Testnet credentials and complete end-to-end Testnet fill/cancel/exit/recovery QA.
6. Live trading and withdrawals remain OFF pending separate BOS approval.

## Stop conditions
- Missing/stale market data, credentials, position state, risk limit, audit persistence, idempotency or kill-switch check blocks order submission.
- Never reuse production read-only Binance credentials as Testnet credentials.
- Never expose secrets or enable withdrawals.
