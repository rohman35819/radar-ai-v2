# RADAR AI Shared Project Memory

> Compact, curated cross-agent handoff; not a chat archive. Last verified: 3 December 2026.

## Identity and authority
- Product: RADAR AI V2 → V3, repository https://github.com/rohman35819/radar-ai-v2. NEXUS is the internal AI workspace/Agent Platform.
- `main` is production truth; `develop` is integration truth. Use scoped branches and PRs; one writer per branch. Verify exact HEAD, CI, deployment and runtime independently.
- BOS owns the project/final decisions. Direktur Utama coordinates implementation. Chief Strategy Advisor owns strategy, architecture, priorities and cross-division continuity. Do not ask BOS to repeat documented context.

## Non-negotiable controls
- Rp0 incremental spend until revenue and explicit BOS approval: no paid compute/API/provider, card, overage, auto-paid fallback or converting trial.
- Credentials stay server-side. Never commit or expose tokens, API keys, secrets or personal account data.
- Live trading, real order submission and withdrawals remain OFF. No financial action without separate BOS approval and validated controls.
- Do not claim 24/7/offline autonomy unless durable queue, scheduler, workers, permission gateway, audit, budgets, recovery and kill switch are implemented and tested.
- No chat transcripts/reasoning logs in shared memory. Store only durable facts, decisions, provenance, verified status and next tasks.
- No merge/release without exact-head tests, typecheck, security and required scientific/browser checks. Distinguish GitHub code, Hostless Build and LIVE evidence.

## Organization
- Div 01 Security & Reliability; Div 02 UI/UX & Frontend; Div 03 Exchange & Trading; Div 04 AI Intelligence & Research; Div 05 QA/Testing/DevOps.
- Div 06 Agent Platform & Automation: registry, queue, scheduler, orchestrator, worker runtime, scoped tools, approvals, budgets, audit, recovery and kill switch.
- Div 07 Knowledge & Memory: taxonomy, provenance, curation, deduplication, approval, retrieval, conflict/supersession, retention and deletion.
- Div 08 Executive Office / cross-division coordination.
- Charters: `docs/architecture/division-06-agent-platform.md`, `docs/architecture/division-07-knowledge-memory.md`. Charters are not proof of active workers. NEXUS scheduler/worker stays OFF until runtime controls and tests pass.

## Technical decisions
- TypeScript for Quant/Agent Platform contracts; retain existing JS app unless migration is justified. Python remains quantitative research/backtest language.
- NEXUS and RADAR use separate Supabase projects/credentials; integrate through authenticated versioned APIs, not cross-project direct DB access.
- NEXUS provider routing is free-only; no paid fallback. Verify quotas/billing before activation. Binance public data first; Bybit removed from dashboard scope.
- Preserve existing menus/routes/workflows. No secrets in browser bundles. Withdrawals disabled.

## Verified Quant status — 3 December 2026
- `develop` HEAD: `729bdb5ea53fed70bb471bbe4a1c29efd88a865b` (Batch35 merged). `main` HEAD remains `b2e8bb9ce2334c454bf89dff9e7b346389dafac4`; do not bulk-merge develop.
- Batch34 PR #265 merged: PCA market-factor SIGNAL + Marchenko-Pastur eigenvariance RISK_FILTER; exact aligned multi-asset returns, >=256 observations and >=3 valid assets. Exact-head CI 433/433 Node tests plus TypeScript, Python, PostgreSQL, Quant Scientific, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Batch35 PR #267 merged: `hawkes_trade_flow_signal` from actual aggTrade timestamps/aggressor flags. Coarse-grid profile-likelihood exponential Hawkes fit, >=200 trades, >=30 per side, >=30s span, increasing IDs, ordered timestamps, positive finite marks, no >5s future and latest <=180s. It is a research heuristic, not continuous MLE or proof of edge. Exact-head CI 437/437 Node tests plus all type/scientific/security/browser checks PASS.
- Coverage **156/228**; **72 remain**. Registry **180** (20 core +160 batch), four helpers outside catalogue. Browser bundle 162,644 bytes; public BTC/ETH fixture 180 registered/133 active; Hawkes null without trade prints by design.
- Five public derivatives evaluators already exist. Perp-spot basis, dated cash-and-carry, liquidation cluster and liquidation distance remain BLOCKED_INPUT until actual synchronized spot/perp history, dated-futures metadata, force-order history and margin/position contracts exist.
- Production main/Hostless/LIVE unchanged/unverified. Live orders/withdrawals and paid resources OFF. No profitability or OOS claim.

## NEXT TASK — Quant Batch36
- Continue single-asset RET audit. Select only a statistically well-defined estimator supported by existing candle history; otherwise mark PARTIAL/BLOCKED rather than creating a proxy.
- Candidate families to audit: CIR/OU variance-state fit, Markov/HMM regime, Monte Carlo variance reduction. Define assumptions, sample requirements, deterministic reference tests and fail-closed inputs before implementation.
- Keep unsupported OPT, quote+trade, liquidation, TWAP schedule and multi-strategy formulas BLOCKED_INPUT. Update catalog/audit/issue #238 each batch.
- After each batch: tests → exact-head CI/security/scientific/browser → PR → develop. No production release without separate review; no live-money execution.
