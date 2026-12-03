# RADAR AI Shared Project Memory

> Compact, curated cross-agent handoff; not a chat archive. Last verified: 3 December 2026.

## Identity and authority
- Product: RADAR AI V2 → V3, repository https://github.com/rohman35819/radar-ai-v2. NEXUS is the internal AI workspace/Agent Platform.
- `main` is production truth; `develop` is integration truth. Use scoped branches and PRs; one writer per branch. Verify exact HEAD, CI, deployment and runtime independently.
- BOS owns final decisions. Direktur Utama coordinates implementation. Chief Strategy Advisor owns strategy, architecture, priorities and cross-division continuity. Do not ask BOS to repeat documented context.

## Non-negotiable controls
- Rp0 incremental spend until revenue and explicit BOS approval: no paid compute/API/provider, card, overage, auto-paid fallback or converting trial.
- Credentials stay server-side. Never commit or expose tokens, API keys, secrets or personal account data.
- Live trading, real order submission and withdrawals remain OFF. No financial action without separate BOS approval and validated controls.
- Do not claim 24/7/offline autonomy unless durable queue, scheduler, workers, permission gateway, audit, budgets, recovery and kill switch are implemented and tested.
- No chat transcripts/reasoning logs in shared memory. Store durable facts, decisions, provenance, verified status and next tasks only.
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
- `develop` HEAD: `4b8988e885b4ffd937b5b46e327b92055d7cc1f3` (Batch36 merged). `main` HEAD remains `b2e8bb9ce2334c454bf89dff9e7b346389dafac4`; do not bulk-merge develop.
- Batch34 PR #265: PCA market-factor SIGNAL + Marchenko-Pastur eigenvariance RISK_FILTER; exact aligned multi-asset returns, >=256 observations and >=3 assets. Exact-head CI 433/433 Node tests plus TypeScript, Python, PostgreSQL, Quant Scientific, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Batch35 PR #267: `hawkes_trade_flow_signal` from actual aggTrade timestamps/aggressor flags. Coarse-grid profile-likelihood exponential Hawkes fit, >=200 trades, >=30 per side, >=30s span, increasing IDs, ordered timestamps, positive finite marks, no >5s future and latest <=180s. Research heuristic only. Exact-head CI 437/437 Node tests plus all type/scientific/security/browser checks PASS.
- Batch36 PR #269: `markov_regime_switching_risk_filter` from rolling 20-return volatility; observed low/high regimes at median; two-state Markov transition matrix with Beta(1,1) smoothing; output next-bar low-volatility safety score. This is NOT a latent HMM. Exact-head CI 440/440 Node tests plus all type/scientific/security/browser checks PASS.
- Coverage **157/228**; **71 remain**. Registry **181** (20 core +161 batch), four helpers outside catalogue. Browser bundle 164,430 bytes; public BTC/ETH fixture 181 registered/134 active; Batch36 raw score 0.0354609929 in this fixture only.
- Five public derivatives evaluators already exist. Perp-spot basis, dated cash-and-carry, liquidation cluster and liquidation distance remain BLOCKED_INPUT until actual synchronized spot/perp history, dated-futures metadata, force-order history and margin/position contracts exist.
- Production main/Hostless/LIVE unchanged/unverified. Live orders/withdrawals and paid resources OFF. No profitability or OOS claim.

## NEXT TASK — Quant Batch39
- Audit Monte Carlo Path Simulation, Antithetic Variates and Quasi-Monte Carlo (Sobol) against the existing Monte Carlo VaR / GBM-touch implementations. Implement only a mathematically distinct, testable variance-reduction estimator using the current return contract; avoid duplicate simulation outputs.
- Keep unsupported OPT, quote+trade, liquidation, TWAP schedule and multi-strategy formulas BLOCKED_INPUT until real input contracts exist. No synthetic proxy for missing market data.
- Update catalogue, coverage audit, issue #238 and all handoffs after each batch. Require exact-head Node/TypeScript/Python/PostgreSQL, Quant Scientific, security and browser-bundle checks before merge.
- No production main/Hostless release, live-money orders/withdrawals, or paid resource without separate BOS approval.

## Quant Trading handoff — Batch37 integrated; Batch38 in review (3 Dec 2026)
- Batch37 HMM is present on `develop` commit `5e9f44bc85f6e42b97958ffa7d5f4a9933b85081`. PR #271 was closed unmerged; do not call it merged. Exact develop push checks: 443/443 Node tests, TypeScript, Python, PostgreSQL, Gitleaks and Trivy PASS; Quant Scientific CI passed on identical source SHA `a811a36b09e41db9ee67970dd710ba036d357925` on the PR branch.
- Batch38 PR #275: https://github.com/rohman35819/radar-ai-v2/pull/275; branch `feat/quant-formula-batch38`, exact head `496fe1a144069683fc882245a9c72f2883ad0be1`. Adds `cir_variance_state_signal` using five-return realized-variance blocks, exact CIR conditional-mean weighted moments and conditional-variance estimation. It outputs recent drift scaled by forecast variance and shrunk for state uncertainty; it is not continuous-time MLE.
- Batch38 exact-head checks PASS: 446/446 Node tests, strict TypeScript, Python offline tests, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle. Public fixture 183 registered /135 active; CIR is null on this BTC/ETH M5 sample because fit guards fail closed.
- Current coverage target: **159/228**, **69 remain**; registry **183** (20 core +163 batch), four helpers outside catalogue. Generated bundle 170,660 bytes, cache `20261203-b38`.
- Production main/Hostless unchanged/unverified. Live trading/orders/withdrawals and paid resources OFF; no profitability or OOS claim.
