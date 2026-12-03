# RADAR AI Shared Project Memory

> Compact, curated cross-agent handoff; not a chat archive. Last verified: 4 December 2026.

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


## Quant Trading handoff — Batch37 and Batch38 merged (3 Dec 2026)
- Batch37 PR #272 merged to develop as 5e9f44bc85f6e42b97958ffa7d5f4a9933b85081; exact-head 443/443 Node tests, TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Batch37 added hidden_markov_regime_risk_filter: two-state Gaussian latent HMM over log absolute returns, deterministic quartile-seeded hard-EM (not Baum-Welch/full MLE), smoothed transitions and log-space forward posterior; label switching resolved by ordered emission centers.
- Batch38 PR #276 merged to develop as 271faab8c5844d5cb69f30ff229668b287049df9; exact-head 446/446 Node tests and all TypeScript/Python/PostgreSQL/scientific/security/branch/browser gates PASS.
- Batch38 added cir_variance_state_signal: non-overlapping five-return variance states, weighted conditional-moment CIR mean fit and residual variance estimate; forecast variance scales recent signed drift. Not continuous-time MLE or proven predictive edge.
- Coverage **159/228**, **69 remain**; registry **183** (20 core +163 batch), four helpers outside catalogue. Generated browser bundle 170,660 bytes; public BTC/ETH M5 fixture 183 registered /135 active; CIR is registered but unavailable because the public sample fails stable CIR fit guards.
- Production main/Hostless unchanged/unverified; live orders/withdrawals and paid resources OFF. No profitability/OOS claim.
- Next Batch39: audit remaining RET catalogue rows for a distinct, mathematically defensible estimator supported by existing candle inputs; avoid duplicates and formula-count padding. Unsupported options, quote+trade, liquidation, TWAP and multi-strategy rows stay BLOCKED_INPUT until real contracts exist.


## 4 Dec 2026 — NEXUS Worker/Scheduler live Stage 0
- PR #281 merged to develop at `76189bcd74c722f81f654a68334013d311d25685`; exact-head tests, Deno, PostgreSQL lifecycle smoke, Gitleaks, Trivy and browser bundle passed.
- Supabase project `radar-nexus-core`: `nexus-agent-runtime` v15 ACTIVE/JWT; `nexus-scheduled-worker` v14 ACTIVE/custom token. Migration `nexus_worker_lifecycle_edge_scheduler_20261204` applied.
- Exactly one active cron job: `nexus-edge-worker-tick` every minute; no SQL worker cron. Vault URL and token validated without revealing values.
- First live Stage 0 healthcheck succeeded (HTTP 200; task `38679209-9765-49ed-86d7-2f6acb81ce1d` succeeded). Second, third and fourth ticks HTTP 200 idle. Four consecutive ticks verified at 20:02–20:05 UTC; one healthcheck succeeded and three idle ticks audited. A live transaction-rollback drill passed kill-switch, lease expiry, stale fencing and recovery; no test rows persisted.
- Runtime remains Stage 0, concurrency 1, USD 0, kill switch off. Live trading/withdrawals OFF. APM is not integrated and automated trading is NOT active.
- Next: test pause/kill-switch and lease recovery in live-safe Stage 0; then integrate APM into canonical worker and test durable restart/fencing.
