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

## Verified status snapshot (28–30 Nov 2026; master context is authoritative)
- main `f38d25a`/`5b0c794` era; develop moved on with Quant PRs. Recheck live before any merge.
- NEXUS Supabase `radar-nexus-core` (ap-south-1, Free, ACTIVE_HEALTHY); private `nexus.*` tables are RLS/default-deny. `nexus-chat` v19 ACTIVE, `verify_jwt=true`; free-only provider order NVIDIA Gemma → Gemini → Groq → OpenRouter Free (see master context §165). `nexus-agent-runtime` is not a scheduled worker: keep OFF until runtime-control row, lease/fencing, budget, audit, pause/kill-switch, restart recovery and Rp0 tests pass.
- PR #181 free-provider failover merged and deployed; real authenticated provider response still needs a BOS chat test. PR #189 replaces login with a persistent anonymous session: needs Supabase Anonymous Sign-Ins enabled, JWT stays on, no public exposure. Gitleaks allowlists only the public Supabase key in `public/nexus.js`.
- Prior live defects until hardening verified: `nexus-chat` v4 accepted client-selected paid providers and `nexus-agent-runtime` v1 allowed worker self-approval. `nexus-chat` retrieves approved knowledge_documents only, not memory_records. Supabase `rls_auto_enable()` warning fixed; four FK indexes remain a follow-up.
- NEXUS next: exact-head CI/security, disposable PostgreSQL smoke, BOS authenticated chat test, Hostless/browser E2E, then controlled migration/deploy. Observation/runtime-control/memory-adapter candidates exist but are not production callers.
- Governance: equal AI contributor rights subject to actual permissions; one writer per branch; Grok has dashboard creative autonomy; Rp0 is mandatory until BOS approves spend (see AGENTS.md).


## NEXUS access UX — 28 November 2026
- BOS requests direct NEXUS access without email/password. PR #189 (`feat/nexus-auto-anonymous-session-20261128` → `develop`) replaces the login form with a persistent Supabase anonymous session; JWT verification remains enabled and chat data stays scoped to the Supabase user ID.
- Requires Supabase Auth → Anonymous Sign-Ins enabled. Current connector can inspect the ACTIVE_HEALTHY project and `nexus-chat` v19 (`verify_jwt=true`) but cannot read/change the Auth provider toggle. If disabled, UI fails closed with a setup message; do not disable JWT or expose the chat function publicly.
- Anonymous conversation identity is browser-local; clearing site data or switching devices loses access to that anonymous history. PR CI/browser verification pending.

- CI note for PR #189: first run found stale frontend contract assertions and a Gitleaks false positive on the already-public Supabase publishable key. Test assertions were updated; `.gitleaks.toml` narrowly allowlists that exact key only in `public/nexus.js`. Latest exact-head scans are pending.


## Quant P0 integration — 30 Nov 2026
- PR #206 (M5/pair research) and PR #204 (theoretical BSM Greeks + microstructure) merged to develop with exact-head test/security green. PR #212 `/quant.html` workspace + read-only status API keeps runtime/worker/live flags OFF and research button disabled. Main vs develop diverged (~70 ahead/7 behind); no bulk release. Issue #211 tracks scoped release, manual M5 artifact and OOS validation. No Hostless/LIVE, paper ledger activation, live trading or withdrawal.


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

- 30 Nov 2026 — `feat/quant-formula-batch1` from `origin/develop` dd636da (PR #229 untouched): 33 technical formulas via `registerBatch1Formulas()` with SIGNAL/RISK_FILTER/RET roles; ADX/DMI only gates strength, cross-sectional momentum falls back safely. Engine total 53; registry/counter have no fixed slot cap; canvas still shows one crossfading snippet. Bundle `quant-live.js?v=2`. Real public M5 BTC/ETH fixtures (299 candles each, provenance+checksum) verified offline: 53/53 active, 33/33 batch-1 active; ADX min 0.208 over 44 windows, gate 0.2 retained. Local `npm test` 329/329, Python 60 OK, strict tsc clean. Draft PR #235 exact-head checks all green on head `fb8f152` (test 46459691717, Gitleaks/Trivy 46459691933, scientific-stack 46459691508, branch policy success); no merge/Hostless/LIVE claim. Next: owner review/merge to develop, then Hostless verification.


## Quant Trading handoff — 2 Dec 2026
- PR #235 / branch `feat/quant-formula-batch1`: source now has 92 default engine evaluators (20 core + 72 exact catalogue rows); 156 of the 228 supplied catalogue entries remain pending. Batch 8 added 13 OHLCV volatility/volume/liquidity factors with tests. Exact-head CI is being rerun after fixes; do not infer deployment.
- Formula catalogue and item-by-item readiness: `docs/quant-formula-master-catalog.md`; coverage audit: `docs/quant-formula-coverage-audit.md`. Only real input contracts count: OHLCV is not a substitute for TRADES/OPT/DERIV/historical OB/EQ. Keep SIZING separate, live trading/withdrawals OFF. Browser bundle rebuild and Hostless Build/LIVE verification remain release gates.

- Quant Trading follow-up: Batches 9–18 now register 138 engine evaluators (20 core +118 batch evaluators), including 115 exact catalogue rows out of 228; 113 catalogue rows remain. Three Batch 11 helpers are outside BOS's catalogue and excluded from the numerator. Batch 16 added isolated SIZING outputs; Batch 17 added strategy-EQ drawdown and risk-adjusted metrics. See `docs/quant-formula-master-catalog.md` and `docs/quant-formula-coverage-audit.md` for exact methods and limitations. Exact-head CI for the newest batch is pending; PR #235 remains unmerged and no Hostless Build/LIVE claim is made.
- Paper EQ contract: PaperExecutionEngine maintains a capped (1,000 point) mark-to-market simulated strategy equity curve and QuantTradingView passes it to FormulaInput.equityCurve. Sortino/Omega/Fractional Kelly/Batch 17 EQ metrics require this strategy EQ, never underlying OHLCV proxies. HUD shows SIZING AVG separately; it is a weighted diagnostic across heterogeneous sizing methods, not a single allocation, and does not trigger orders. Live trading and withdrawals OFF.

- Batch 18 added four multi-asset SIZING weights (inverse-vol, risk parity approximation, minimum variance, Markowitz). Requires exact timestamp alignment of current + peer OHLCV; no peer feed = null. SIZING AVG is not an allocation and is not connected to orders.
