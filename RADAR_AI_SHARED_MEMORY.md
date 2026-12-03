# RADAR AI Shared Project Memory

> Compact, curated cross-agent handoff; not a chat archive. Last verified: 3 December 2026.

## Identity and authority
- Product: RADAR AI V2 → V3; repository https://github.com/rohman35819/radar-ai-v2. NEXUS is the internal AI workspace/Agent Platform.
- `main` is production truth; `develop` is integration truth. Work on scoped branches and PRs; one writer per branch. Verify exact HEAD, CI, deployment and runtime independently.
- BOS is owner/final authority. Direktur Utama coordinates implementation. Chief Strategy Advisor owns strategy, architecture, priorities and continuity. Do not ask BOS to repeat documented context.

## Non-negotiable controls
- Rp0 incremental spend until revenue and explicit BOS approval: no paid compute/API/provider, card, overage, auto-paid fallback or converting trial.
- Keep credentials server-side; never commit or expose tokens, API keys, secrets or personal account data.
- Live trading, real order submission and withdrawals remain OFF. No financial action without separate BOS approval and validated controls.
- Do not claim 24/7/offline autonomy unless durable queue, scheduler, workers, permission gateway, audit, budgets, recovery and kill switch are implemented and tested.
- No chat transcripts or reasoning logs in shared memory. Store only durable facts, decisions, provenance, verified status and next tasks.
- No merge/release without exact-head tests, typecheck, security and required scientific/browser checks. Distinguish GitHub code, Hostless Build and LIVE evidence.

## Organization
- Div 01 Security & Reliability; Div 02 UI/UX & Frontend; Div 03 Exchange & Trading; Div 04 AI Intelligence & Research; Div 05 QA/Testing/DevOps.
- Div 06 Agent Platform & Automation: registry, queue, scheduler, orchestrator, worker runtime, scoped tools, approvals, budgets, audit, recovery and kill switch.
- Div 07 Knowledge & Memory: taxonomy, provenance, curation, deduplication, approval, retrieval, conflict/supersession, retention and deletion.
- Div 08 Executive Office / cross-division coordination.
- Div 06/07 charters: `docs/architecture/division-06-agent-platform.md`, `docs/architecture/division-07-knowledge-memory.md`. Proposed charters are not proof of active workers. NEXUS worker/scheduler remains OFF until runtime controls and tests pass.

## Technical decisions
- TypeScript for Quant/Agent Platform contracts; retain existing JS app unless migration is justified. Python remains quantitative research/backtest language.
- NEXUS and RADAR use separate Supabase projects/credentials; integrate through authenticated versioned APIs, not cross-project direct DB access.
- Free-only NEXUS model routing; no paid fallback. Provider quotas/billing must be verified before activation.
- Preserve existing menus, routes, workflows and data contracts. No secrets in browser bundles. Withdrawals disabled.

## Verified Quant status — 3 December 2026
- `develop` HEAD: `7a015e6242c95abce24999949d7776b04b40e41b` (Batch34 merged). `main` HEAD remains `b2e8bb9ce2334c454bf89dff9e7b346389dafac4`; do not bulk-merge develop.
- Batch34 PR #265 merged. Exact source head `760cd9d228638286d28710f03dc065998a5bd53c`: 433/433 Node tests; strict TypeScript, Python offline, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Added PCA market-factor SIGNAL and Marchenko-Pastur eigenvariance RISK_FILTER from exact-aligned multi-asset returns. Both require >=256 returns and >=3 assets; fail closed on missing/misaligned/flat/future inputs.
- Coverage **155/228**; **73 remain**. Registry **179** (20 core +159 batch), four helpers outside catalogue. Generated browser bundle 160,570 bytes; public BTC/ETH fixture 179 registered/133 active. Batch34 inactive on two-asset fixture by design.
- Five public derivatives evaluators already exist (funding raw/z-score, OI delta, OI/volume, global long/short). Remaining perp-spot basis, dated cash-and-carry, liquidation cluster and liquidation distance are BLOCKED_INPUT until their real feeds/position contracts exist.
- Production main/Hostless/LIVE are unchanged/unverified. Live orders/withdrawals and paid resources OFF. No profitability or OOS claim.

## NEXT TASK — Quant Batch35
- Audit remaining single-asset RET and timestamped aggTrade catalogue rows; avoid duplicate IDs and partial proxies.
- Evaluate Hawkes self-exciting event model using real aggTrade timestamps and aggressor flags only if an explicit likelihood, stable parameter fit, adequate sample, strict trade IDs, monotonic timestamps, freshness and synthetic reference tests are satisfied.
- Mark unsupported OPT, quote+trade, liquidation, TWAP schedule and multi-strategy formulas BLOCKED_INPUT with explicit dependencies. Keep catalog/audit/issue #238 synchronized.
- After each batch: tests → exact-head CI/security/scientific/browser → PR → develop. No production release without separate review; no live money execution.
