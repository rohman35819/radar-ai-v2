# RADAR AI V2 — NEXT TASK
Updated: 2026-12-04

## Verified
- NEXUS chat → durable Task Queue → scheduled worker → Quant Agent is live and verified.
- Supabase `nexus-quant-agent` v2 and `nexus-agent-runtime` v17 are ACTIVE.
- BTCUSDT H1 task succeeded with 186 formulas, 134 evaluated, 127 history-ready after 20-bar warm-up. Result was `NO_SIGNAL` due neutral direction and risk filter 0.4213 below 0.60. No order created.
- Quant Agent capability is proposal-only; private account, paper trade, execute trade and withdrawal remain disabled.
- PR #293 contains Testnet-only order adapter; tests/security pass, but required external app checks remain queued and merge is blocked.
- PR #300 branch adds Quant UI → NEXUS task dispatch, owner-scoped task status RPC, and proposal-only rendering. CI and deployment pending.

## Priority
1. Complete CI/security for PR #300; apply the additive task-status migration and deploy NEXUS chat function.
2. Merge PR #300 when all required checks pass; verify Quant workspace dispatch through UI.
3. Resolve required external GitHub app checks for PR #293 (Netlify, Render, Northflank, Hostless, Supabase); do not bypass branch protection.
4. Merge adapter PR #293 only after required checks; verify Hostless Build and LIVE.
5. Build the least-privilege NEXUS → Testnet order bridge with scoped secret, idempotent order ledger, audit trail and default-OFF feature gate.
6. Add portfolio sizing, exposure/daily-loss/drawdown caps, max positions, spread/slippage/fees, kill switch and protective SL/TP1/TP2/TP3 order management.
7. Provision separate Binance Futures Testnet credentials and complete end-to-end Testnet fill/cancel/exit/recovery QA.
8. Live trading and withdrawals remain OFF pending separate BOS approval and release gates.

## Stop conditions
- Missing/stale data, position state, credentials, risk limit, audit persistence, idempotency or kill-switch check blocks order submission.
- Never reuse production read-only Binance credentials as Testnet credentials.
- Never expose secrets or enable withdrawals.
