# RADAR AI V2 — NEXT TASK
Updated: 2026-12-04

## Verified
- NEXUS chat → Task Queue → scheduled worker → Quant Agent is live and verified.
- `nexus-quant-agent` v2 ACTIVE; `nexus-agent-runtime` v17 ACTIVE; `nexus-chat` v26 ACTIVE.
- BTCUSDT H1 task succeeded: 186 formulas, 134 evaluated, 127 history-ready after 20-bar warm-up. Result `NO_SIGNAL` because direction was neutral and risk filter 0.4213 below 0.60. No order created.
- Quant Agent capability is proposal-only; private account, paper trade, execute trade and withdrawal remain disabled.
- PR #300 merged. Quant workspace UI source now dispatches authenticated analysis via NEXUS Task Queue and renders proposal-only SL/TP or blockers.
- Owner-scoped task status RPC migration applied and verified; anon/authenticated execution denied, service_role allowed.
- Hostless LIVE readiness and snapshot/provider probes passed after main update, but deployment metadata and Quant UI asset are not yet verified. PR #301 adds explicit metadata HTTP status and a LIVE UI asset check.
- Binance Futures Testnet order adapter is implemented on old PR #293 branch; tests/security passed, but branch is diverged/behind main and external GitHub app checks are queued.

## Priority
1. Complete CI/security for PR #301, merge it, and verify Hostless deployment metadata plus Quant UI asset on LIVE.
2. Recreate/rebase the Exchange Order Adapter PR from current main; resolve the queued required external GitHub app checks (Netlify, Render, Northflank, Hostless, Supabase). Do not bypass branch protection.
3. Merge adapter only after required checks pass; verify Hostless Build and LIVE commit.
4. Implement least-privilege NEXUS → Testnet order dispatch with scoped secret, durable idempotent order ledger, audit trail and default-OFF gate.
5. Add position sizing, exposure/daily-loss/drawdown caps, max positions, spread/slippage/fees, kill switch and protective SL/TP1/TP2/TP3 order management.
6. Provision separate Binance Futures Testnet credentials and complete end-to-end Testnet fill/cancel/exit/recovery QA.
7. Live trading and withdrawals remain OFF pending separate BOS approval.

## Stop conditions
- Missing/stale market data, credentials, position state, risk limit, audit persistence, idempotency or kill-switch check blocks order submission.
- Never reuse production read-only Binance credentials as Testnet credentials.
- Never expose secrets or enable withdrawals.
