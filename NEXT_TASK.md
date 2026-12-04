# RADAR AI V2 — NEXT TASK
Updated: 2026-12-04

## Verified
- NEXUS chat → Task Queue → scheduled worker → Quant Agent is live and verified.
- nexus-quant-agent v2, nexus-agent-runtime v17 and nexus-chat v26 are ACTIVE.
- BTCUSDT H1 quant task succeeded with 186 formulas, 134 evaluated and 127 history-ready after 20-bar warm-up. Result was NO_SIGNAL because risk filter 0.4213 was below 0.60. No order created.
- PR #300 merged: Quant workspace UI dispatches authenticated analysis through NEXUS and renders proposal-only SL/TP or blockers.
- Owner-scoped task status RPC applied and verified; anon/authenticated denied, service_role allowed.
- PR #302 merged: Exchange Hub Testnet-only order adapter and authenticated POST route are present in Hostless LIVE.
- LIVE Quant UI probe passes. LIVE Exchange Hub probe passes: adapter present, environment testnet, enabled=false, ready=false, live orders unsupported, live trading disabled.
- Hostless deployment ID 6b129d4af7463eedb6b93b6a is BUILD_STARTED for commit c4a58ac; expected main commit a1eb03d. Deployment is not yet confirmed complete. PR #307 fixes pending-state classification and adds credential configuration visibility.

## Priority
1. Complete CI/security for PR #307; merge and verify whether Hostless build reaches SUCCESS for the current app code.
2. Verify the adapter's separate Testnet credentials are configured; keep both order gates OFF until end-to-end safety QA.
3. Implement NEXUS → Testnet order-task dispatch with scoped secret, durable idempotent order ledger, audit trail and default-OFF gate.
4. Add position sizing, exposure/daily-loss/drawdown caps, max positions, spread/slippage/fees, kill switch and protective SL/TP1/TP2/TP3 order management.
5. Complete end-to-end Testnet fill/cancel/exit/recovery QA.
6. Live trading and withdrawals remain OFF pending separate BOS approval.

## Stop conditions
- Missing/stale market data, credentials, position state, risk limit, audit persistence, idempotency or kill-switch check blocks order submission.
- Never reuse production read-only Binance credentials as Testnet credentials.
- Never expose secrets or enable withdrawals.
