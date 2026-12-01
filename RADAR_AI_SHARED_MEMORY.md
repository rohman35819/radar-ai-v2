# RADAR AI Shared Project Memory

> Compact, curated cross-agent handoff; not a chat archive. Last verified: 28 November 2026.

## Project identity and authority
- Product: RADAR AI V2, repository https://github.com/rohman35819/radar-ai-v2. Umbrella AI/Agent Platform: RADAR NEXUS.
- main is production release truth; develop is integration truth. Use scoped branches and PRs. Verify HEAD, open PRs, CI, deployment and runtime before acting.
- BOS owns the project and is the final authority. Direktur Utama coordinates implementation. Chief Strategy Advisor maintains architecture, priorities and cross-division continuity.
- Do not ask BOS to repeat documented context. Do not claim code, CI, merge, deployment or LIVE behavior without separate evidence.

## Non-negotiable operating rules
- Rp0 hard budget: free-tier only. No paid service, card, overage, paid fallback, or trial that converts to paid.
- Secrets stay server-side. Never commit service-role/model/exchange/GitHub tokens or include them in prompts, logs, browser bundles or memory.
- Live trading and withdrawals OFF. No autonomous financial action. No agent may self-approve, escalate permissions, disable kill switch or alter budget.
- No raw chat transcripts, hidden reasoning, secrets or sensitive personal data in shared memory. Store only distilled, source-backed durable facts and approved decisions.
- Do not claim 24/7/offline autonomy until scheduler, durable queue, worker, permissions, audit, budget, recovery and kill switch are implemented and tested.
- Routine low/medium-risk code work may proceed autonomously when branch, exact-head tests/security, review and rollback gates pass. High-risk production secrets, paid spend, destructive migrations and financial execution remain gated.

## Technical preferences and product priorities
- Prefer Python for quantitative research and TypeScript for platform contracts; retain existing JavaScript app unless migration is justified.
- Quant roadmap: Binance public data first; Bybit removed from dashboard scope. Strategy promotion requires preregistered hypotheses, out-of-sample/walk-forward evidence, costs, risk and independent review. Paper ledger remains gated; live trading OFF.
- RADAR and NEXUS use separate Supabase projects and credentials; communicate through authenticated, versioned APIs, never cross-project direct DB access.
- NEXUS default chat provider is server-pinned OpenRouter Free; no paid fallback. Browser uses publishable key + user JWT only.

## Division ownership
- Divisi 01: Security & Reliability.
- Divisi 03: Risk & Portfolio Controls.
- Divisi 04: Market / Quant Research.
- Divisi 05: QA, Testing & DevOps.
- Divisi 06: Agent Platform & Automation — registry, task admission/queue, orchestrator, worker, scheduler, scoped tools, audit, budget and kill switch.
- Divisi 07: Knowledge & Memory — taxonomy, provenance, curation, approval, retrieval, conflict/supersession, retention and deletion.
- Divisi 08: Executive Office / cross-division coordination.
- Detailed charters: docs/architecture/division-06-agent-platform.md and docs/architecture/division-07-knowledge-memory.md.

## Verified current status — 28 November 2026
- main HEAD at last audit: f38d25a6203ab486d7170369e86874f838af627a. develop HEAD: 313dc358b39b2766340bad797961febee5acbad2. Recheck live before merges.
- NEXUS Supabase project radar-nexus-core (zhvznjcsxrtybqcpbryu), ap-south-1, ACTIVE_HEALTHY on Free.
- NEXUS Edge Functions nexus-chat v4 and nexus-agent-runtime v1 ACTIVE, verify_jwt=true. Ten private nexus.* tables exist with RLS enabled. Conversation/message/task/memory rows were zero at audit; no authenticated provider E2E verified.
- NEXUS chat retrieves approved knowledge_documents using keyword search; it does not yet retrieve memory_records. OPENROUTER_API_KEY presence unverified; missing key returns 503. No model request made in audit.
- nexus-agent-runtime is an active function, not a scheduled worker. No scheduler/continuous worker verified. Its current queue RPC lacks a global pause/kill-switch control row; keep it OFF until D06 adds and tests that gate.
- PR #169 merged NEXUS chat backend/schema into develop as 313dc358. Main dashboard UI PR #172 merged to main as `a6fdbfb`; exact-head CI/security passed. Hostless deployment, public route and authenticated browser E2E remain unverified.
- P1 pure Divisi 06/07 modules and division charters merged to develop as `e841ac38` via PR #173; exact-head npm 248/248, strict TypeScript, Python, disposable PostgreSQL, branch policy, Gitleaks and Trivy passed.
- Supabase Security Advisor warning public.rls_auto_enable() was fixed by revoking EXECUTE from PUBLIC/anon/authenticated; event trigger ensure_rls remains intact. RLS-enabled private nexus.* tables without direct policies are intentional default-deny. Four FK indexes remain a performance follow-up.
- Main release PR #172 is a narrow NEXUS UI release, not a bulk develop merge. No Hostless deployment or browser E2E claimed.

- P2 observation contract candidate is on feat/nexus-observation-contract-p2; Binance-only market-observation.v1 → market-observation-input.v1 → OBSERVE_ONLY shadow pipeline. No production caller or scheduler; exact-head CI/security pending.

- 28 Nov security audit: live nexus-chat v4 still accepted client-selected paid providers (default OpenAI) despite UI sending OpenRouter Free; nexus-agent-runtime v1 allowed knowledge.approve via worker. Branch fix/nexus-free-only-provider-approval-gate pins OpenRouter Free only and removes worker approval. Until deployment verified, live versions remain v4/v1; no paid provider should be used.

## P2 candidate branch feat/nexus-runtime-controls-memory-adapter adds NEXUS default-disabled runtime controls, a claim guard, memory schema adapter and chat v6 scoped retrieval. Migration is not deployed; worker remains OFF.

Immediate next actions
1. Complete exact-head CI/security and deploy NEXUS free-only provider / no-self-approval hardening.
2. Run exact-head CI and disposable PostgreSQL smoke for NEXUS runtime_controls + memory adapter; apply migration only after pass, seed source-backed project memories, then deploy chat v6.
3. Verify Hostless deployment and authenticated browser E2E for the main NEXUS chat UI.
4. Verify OpenRouter Free secret presence without revealing its value; seed only source-backed approved project knowledge.
5. Keep NEXUS worker unscheduled until D06 control row, lease/fencing, budget, audit, pause/kill-switch, restart recovery and Rp0 acceptance tests pass.

- Governance: Grok and future AI agents have equal project-level contributor rights subject to actual permissions; one writer per branch/worktree. Grok has dashboard creative autonomy within preserved-feature/security/QA gates. Rp0/free-only is mandatory until BOS explicitly approves paid spend; see AGENTS.md.

- NEXUS scheduled-worker transport candidate: custom 256-bit token validated against private SHA-256 hash, cron proxy forwards only worker_tick; pg_cron/pg_net + Vault provisioning remains post-merge, no schedule active yet.

- NEXUS SQL worker candidate: cron-only deterministic tick every 5 minutes when pg_cron exists; Stage 0 healthcheck, Stage 1 proposal-only knowledge ingest; no LLM, external calls or approval. Exact-head CI and production activation pending.

- 28 Nov: NEXUS provider fallback PR #181 merged to develop as 0f53c2dc0273504a8351b461418eeb09f9469653 and deployed to radar-nexus-core nexus-chat v19 (ACTIVE/JWT). Free-only order NVIDIA Gemma 4 → Gemini 3.8 Flash → Groq GPT-OSS 20B → OpenRouter Free; skips missing keys and falls through on quota/auth/network/5xx/empty failures. Mistral and Cloudflare intentionally excluded for Rp0 uncertainty. CI/security passed; real authenticated provider response still needs BOS chat test. See master context §165 and docs/nexus-free-provider-fallback.md.


## NEXUS access UX — 28 November 2026
- BOS requests direct NEXUS access without email/password. PR #189 (`feat/nexus-auto-anonymous-session-20261128` → `develop`) replaces the login form with a persistent Supabase anonymous session; JWT verification remains enabled and chat data stays scoped to the Supabase user ID.
- Requires Supabase Auth → Anonymous Sign-Ins enabled. Current connector can inspect the ACTIVE_HEALTHY project and `nexus-chat` v19 (`verify_jwt=true`) but cannot read/change the Auth provider toggle. If disabled, UI fails closed with a setup message; do not disable JWT or expose the chat function publicly.
- Anonymous conversation identity is browser-local; clearing site data or switching devices loses access to that anonymous history. PR CI/browser verification pending.

- CI note for PR #189: first run found stale frontend contract assertions and a Gitleaks false positive on the already-public Supabase publishable key. Test assertions were updated; `.gitleaks.toml` narrowly allowlists that exact key only in `public/nexus.js`. Latest exact-head scans are pending.


## 30 Nov 2026 — Quant P0 integration
- PR #206 merged to develop: `5754ca9f8db61499bcec2cd3c24017dc385998b5`; merge-head tests `46396106191` and security `46396106179` passed; scientific CI `46395855497` passed. Manual Binance M5 artifact not run.
- PR #204 is follow-up for theoretical BSM Greeks + microstructure definitions; sync to latest develop, rerun exact CI/security, then merge. Research-only, no signal/order wiring.
- Main `5b0c79421e8173de62ae5c4c2a8ccca2e63d89b1`; develop ahead 69/behind 7 with unrelated scope. No bulk release/hotfix. Manual workflow not on default main. No Hostless Build/LIVE or live trading.


## 30 Nov 2026 — Quant P0
- PR #206 M5/pair research and PR #204 theoretical Greeks/microstructure merged to develop; exact merge-head tests/security passed (#206: `46396106191`/`46396106179`; #204: `46396809861`/`46396809826`).
- PR #212 dashboard Quant workspace + read-only status API, research button disabled and all runtime/worker/live flags OFF. Exact tests `46397041573` and security `46397040447` passed; PR was Draft at last check.
- Main vs develop: 70 ahead/7 behind, 180 files. Issue #211 tracks scoped release, manual BTC/ETH M5 artifact and OOS validation. No Hostless deploy or live trading.


## Quant workspace strategy integration — 30 Nov 2026
- Added a strategy registry in `/quant.html` that maps existing Python modules: M5 breakout, statistical arbitrage/pairs, PCA factors, advanced quant models, and cost-aware strategy/backtest engine.
- Added a server-side theoretical Black–Scholes–Merton Greeks calculator using the existing `lib/options-greeks.js` through `GET /api/quant/greeks`; includes input validation and clear theoretical-model provenance.
- Added market microstructure reference (bid/ask, spread, depth, liquidity, VWAP, slippage, market impact). No live book data is claimed.
- Runtime boundary unchanged: Python job runner, durable artifacts, event stream, paper ledger, worker, scheduler, order submission, withdrawals and live execution remain OFF. Research run control remains disabled.
- Deployment: strategy integration PR pending; current deployed dashboard commit `1bcbf41ae0630e80f1f4d2a76b3901b07e7c97fe` does not yet include this follow-up.
- Next: run exact-head CI/security, validate Greeks API and mobile UI, then deploy to RADAR AI V2 Development. Next engineering slice is bounded Python job runner + persistent job/artifact history.

## 30 Nov 2026 — Realtime quant canvas module (branch feat/quant-realtime-canvas)
- New isolated modules on branch `feat/quant-realtime-canvas` from `origin/develop` `558e709`: `src/quant/quantEngine.ts` (20 plugin formulas, rolling Z-Score → composite alpha), `src/quant/quantFeeder.ts` (Binance public futures OHLCV/bookTicker/depth + paper-only isolated TP/SL engine), `src/quant/QuantTradingView.tsx` (canvas core/world map/aura/lightning + scanner panel). `tsconfig.json` includes `src/**/*.tsx`.
- Wired to a separate canvas host on `/quant.html` via bundled browser ESM; existing menus, tabs, Formula Lab, Greeks calculator and status API are untouched. Paper-only: no keys, no order path, no live trading.
- Wired to `/quant.html` additive host `#quant-live-host` via bundled ESM `public/quant-live.js`; CSP-safe proxy `GET /api/quant/binance` allowlists 3 public endpoints/5 symbols/6 intervals, no credentials. Fail-closed OFFLINE/DEGRADED banner and `DATA_STALE` entry rejection; no lightning while scanning.
- Core rendering refined: sphere shows one smoothly crossfading formula snippet (2.6 s cycle) + active/total counter instead of all labels; every formula is still aggregated into `compositeAlphaScore`. Registry panel lists formulas with live scores and a safe metric+weight plugin form; no user-code evaluation.
- Verification: strict `tsc` clean, `npm test` 321/321, Python suite pass, exact-head PR #229 checks SUCCESS. PR is DRAFT, not merged/deployed. Hostless LIVE and real browser Binance fetch unverified; live trading/withdrawals OFF.
- Review prep (no scope change): `docs/quant-realtime-canvas-review.md` = PR summary + browser checklist + code review focus; `docs/quant-realtime-canvas-hostless-checklist.md` = post-merge Hostless checks with empty evidence fields. Next: owner review, browser verification, scoped merge, then Hostless checklist.


## 2 Dec 2026 — QuantFormulaEngine specification handoff
- Canonical detailed spec: `docs/quant/QUANT_FORMULA_ENGINE_43_ALGORITHMS.md` (43 algorithms A1–G7; 228 formula scope; seven audit corrections; execution order; defaults; 10 mandatory tests; ChatGPT/Grok handoff).
- Source artifact: https://claude.ai/artifact/K3aWPmeisaiYUznhqS7zXW ; version 1.1. All default values are initial values and require walk-forward out-of-sample calibration.
- Spec documentation is not implementation evidence. Track each formula separately as SPECIFIED / IMPLEMENTED / TESTED / CALIBRATED_OOS / ENABLED. Next: PR to develop, then inventory current Quant Trading code against the full formula catalog and implement gaps in tested slices. No live trading enablement.


## QuantFormulaEngine audit handoff — 2 Dec 2026
- Canonical specification: `docs/quant/QUANT_FORMULA_ENGINE_43_ALGORITHMS.md` (43 algorithms, 228 formula scope, v1.1 corrections).
- Coverage control: `docs/quant/QUANT_FORMULA_COVERAGE_MATRIX.md`. Algorithm-level status is SPECIFIED; implementation, test, OOS calibration and runtime states remain NOT_AUDITED until evidence is inspected. Expand into 228 explicit formula rows during code audit; do not invent formula IDs or infer implementation from documentation.
- PR #236 → `develop`, head `553e5006549cfa97ad78a1e92d8859e78c7a730d`; test workflow in progress, security queued at last check. No merge/deployment claimed.
- Source DOCX content is preserved as a repository Markdown transcription; original binary DOCX is not yet attached.
