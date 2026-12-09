# Hambatan 11 — Risk Engine entry budget

Date: 10 December 2026
Branch: feat/risk-engine-entry-budget-20261210 (based on develop)
Status: IN PROGRESS — isolated deterministic entry-risk gate added; integration and CI pending.

## Scope delivered in this slice

- src/protection/risk-budget.mts adds evaluateEntryRisk, a pure deterministic proposal gate.
- src/protection/index.mts exports the evaluator.
- test/protection-risk-budget.test.js covers sizing, LONG/SHORT SL+TP1/TP2/TP3 geometry, daily loss, exposure, spread, slippage, liquidity, stale data and invalid/missing inputs.
- Sizing is bounded by (1) equity × risk fraction, (2) remaining daily-loss budget after realized loss and open risk, (3) remaining portfolio exposure, and (4) a configured participation cap against 24h quote volume. Quantity rounds down to the supplied exchange step.
- Estimated stop loss includes stop distance plus round-trip fee and expected slippage assumptions. Missing/invalid data, absent protection prices, exceeded caps, or size below venue minimums reject with stable reason codes and no quantity.

## Important boundaries / not yet proven

- This is a pure proposal gate, not an order executor. It does not toggle or read runtime controls and has no exchange/network side effects.
- The gate is not yet wired into ICT → Quant → Proposal Ledger or APM entry admission. Integration must use actual account equity, existing open risk/exposure, exchange filters, current spread, defensible liquidity and timestamped market observations; unavailable account-level data must remain blocked.
- The current Position Manager/Protection Engine has separate exit-protection responsibilities. Existing position protection does not prove this new account-level risk budget is running.
- Caps are supplied as explicit input; no arbitrary global risk percentages are enabled by default in production. Owner-approved risk configuration and authoritative account snapshot remain dependencies.
- paper_trade=false, execute_trade=false, withdraw=false; Kill Switch/autonomy stage unchanged. No production migration, DB write, Edge Function/Hostless deployment, testnet/live order, private account access, paid service or withdrawal.

## Validation required

- Exact-head GitHub Actions: full npm test, strict TypeScript, Deno/Python jobs where configured, Branch Source Policy, Gitleaks and Trivy.
- Independent review of sizing math and daily-loss/exposure semantics.
- Integration contract tests proving that an entry proposal cannot proceed without a successful risk decision and persisted decision reason.
- Runtime proof remains out of scope until separately authorized and supplied with read-only account/market inputs.

## Rollback

Revert this branch's additive risk-budget module, export, test and this document. No existing production state or exchange configuration is changed.
