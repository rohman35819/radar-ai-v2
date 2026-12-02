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


## Quant Trading handoff — 3 Dec 2026
- PR #241 / branch `feat/quant-formula-batch24` is the consolidated Batch 1–24 Quant proposal to `develop`; PR #235 and #240 are closed as superseded. Do not merge older overlapping PRs.
- Exact catalogue coverage: 138/228; 90 remain. Engine registry: 162 (20 core +142 batch); four helper formulas remain outside the catalogue.
- Batch 24 adds Vasicek AR(1) return signal, Merton normal-jump risk filter, and Kou asymmetric double-exponential jump risk filter. Strict timestamp/sample guards and dedicated tests added.
- Browser bundle rebuilt with pinned esbuild 0.25.12, committed on PR #240; cache-bust is `?v=20261202-b24`. Earlier CI caught stale public-report/cache-bust assertions; fixes committed at head `868ca28aeea0d5931aba798b1bc12f6ace4b3c69`. Exact-head CI for PR #241 is not yet complete; Hostless Build/LIVE unverified.
- Live trading and withdrawals remain OFF. Research estimators require walk-forward/OOS calibration; missing special data inputs remain blocked, never proxied silently.
- Next: verify exact-head CI/review, then scoped develop integration and a separate Quant-only release path to main; continue implementing the remaining 90 in batches.

- 3 Dec: PR #241 Batch24 rejects non-finite evaluation time/future candles; regression added. Code/tests `57dc450`/`9bf0712`; docs `000038d`/`f6a6c92`. Head `f6a6c92`; Actions checks/runs 0, merge blocked. Coverage 138/228 (90 pending); no LIVE; trading/withdrawals OFF.


## Quant Trading handoff — 3 Dec 2026 (Batch31)
- Current `develop` HEAD at last verification: `21ecc30350b90c5ebcc7d1802aad120fffa020f5`; production `main` remains `b2e8bb9ce2334c454bf89dff9e7b346389dafac4`.
- PR #241 and #245–#250 merged through Batch30; coverage **149/228**, 79 remain before Batch31. PR #251 / `feat/quant-formula-batch31` adds `cppi_sizing`; target coverage **150/228**, 78 remain; PR is open, not merged.
- CPPI requires strategy equity and explicit `cppiFloorFraction` + `cppiMultiplier`; both default 0, so evaluator is disabled until BOS supplies parameters. No live order path.
- CI workflows regenerate Quant bundle/report before tests and synchronize generated artifacts. Current branch head after artifact sync: `3dd415aea5da7cd94eebba72bd89938ab585bab0`; bundle 150,209 bytes includes `cppi_sizing`.
- `npm test` passed 420/420 plus strict TypeScript, Python offline tests and disposable PostgreSQL integration on prior source commit `6efd54c18de4c36873bf20ee2ccce401726b2ce6`. Exact-head validation on `3dd415a...` is pending; security run on that SHA is `action_required` (no jobs). Do not merge until exact-head checks/security verified.
- Issue #238 title now tracks 78 remaining. Live trading, order submission, withdrawals and paid resources remain OFF. No Hostless/main/LIVE deployment claim.
- Next: verify fresh checks on latest branch head, resolve action-required security workflow if needed, merge #251 only after green gates, then Batch32. Validate strategies with fees/slippage and walk-forward/OOS; no profit guarantees.


## Quant Trading handoff — Batch31 merged (3 Dec 2026)
- PR #258 merged to `develop` as `0d2d75a5eb811e13d6d2493dbb93bfcff1f9df76`; PR #251 closed as superseded after rebasing on latest develop.
- Exact-head `04d4df0a40a30b365bf17a55fe8e88b5697d2ead`: 420/420 Node tests, TypeScript, Python offline tests, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle PASS.
- CPPI `cppi_sizing` added. `cppiFloorFraction`/`cppiMultiplier` default 0; it stays disabled until BOS configures parameters. Requires strategy EQ; no price proxy.
- Coverage **150/228**, **78 remaining**; registry **174** (20 core +154 batch), four helper evaluators excluded from catalogue count.
- Generated browser bundle and report synchronized. Main/Hostless/LIVE unchanged; live trading/orders/withdrawals and paid resources OFF.
- Next Batch32 candidate: Transfer Entropy on exact aligned `peerCandles`; use finite-sample/null correction and synthetic causality tests. Re-audit pending rows and inputs before implementing.


## Quant Trading handoff — Batch32 in progress (3 Dec 2026)
- Branch `feat/quant-formula-batch32`, based on develop after Batch31 and docs PR #259. Adds `transfer_entropy_directional_signal` (SIGNAL) from exact timestamp-aligned peer/target returns.
- Method: four equal-frequency states per complete return series; bidirectional conditional mutual information (I(Y_t;X_{t-1}\mid Y_{t-1})); subtract 24 deterministic circular-shift null surrogates; leading-series latest return gives bounded [-1,1] heuristic.
- Requires >=256 returns, exact timestamp equality, timeframe spacing, positive finite closes, no future data. Missing/misaligned/irregular/flat/short data fails closed. Not proof of causality/predictive edge.
- Target coverage **151/228**, **77 remaining**; registry **175** (20 core +155 batch). Generated bundle/report and exact-head CI pending.
- Live trading/orders/withdrawals and paid resources OFF. Next: run all CI/security/browser gates; merge only if exact-head green.


## Quant Trading handoff — Batch32 merged (3 Dec 2026)
- PR #261 merged to `develop` as `e28581c018323dab6bfe834175f414852ca4a23a`.
- Exact-head `e46d9d09dfc1d8bbd070bd9601257c2d23a071d7`: 425/425 Node tests, TypeScript, Python, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Added `transfer_entropy_directional_signal`: exact-aligned peer/target returns, bidirectional conditional mutual information, 24 circular-shift null surrogates, bounded directional heuristic; not p-value/causal proof.
- Coverage **151/228**, **77 remain**; registry **175** (20 core +155 batch). Public fixture report 175 registered/132 active; Batch32 active with raw score 1.0 on historical BTC/ETH M5 sample (not performance evidence).
- Generated browser bundle/report synchronized. Main/Hostless/LIVE unchanged; live trading/orders/withdrawals and paid resources OFF.
- Next Batch33 candidate: Ledoit-Wolf shrinkage covariance or Copula Tail Dependence using exact aligned peer returns; audit method/input contracts before implementing.


## Quant Trading handoff — Batch33 in progress (3 Dec 2026)
- Branch `feat/quant-formula-batch33`, based on develop after Batch32. Adds `ledoit_wolf_covariance_reliability_filter` and `copula_tail_dependence_risk_filter` (both RISK_FILTER).
- Ledoit-Wolf uses exact aligned multi-asset returns, centered covariance and fourth cross-moments; emits 1 - shrinkage. Requires >=256 returns and >=3 assets.
- Copula tail filter uses smoothed lower/upper 10% joint-tail dependence and emits 1 - worst-tail dependence. Requires >=256 returns and >=2 assets.
- Strict exact timestamps/timeframe spacing, positive finite closes, no future data; invalid/short/flat/misaligned inputs fail closed.
- Target coverage **153/228**, **75 remaining**; registry **177**. Generated browser bundle/report and exact-head CI pending.
- Live trading/orders/withdrawals and paid resources OFF. Merge only after full CI/security/browser pass.


## Quant Trading handoff — Batch33 merged (3 Dec 2026)
- PR #263 merged to `develop` as `3c5d7ef1371c27270673d05ed878b02a0f888581`.
- Exact-head `9ab6f72d72242c72a9cc503f4eb0f4892a37f858`: 429/429 Node tests, TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, browser bundle and branch policy PASS.
- Added Ledoit-Wolf covariance reliability and empirical Copula Tail Dependence from exact-aligned peer returns. Strict data checks; no price proxies.
- Coverage **153/228**, **75 remain**; registry **177** (20 core +157 batch). Public fixture 177 registered/133 active; Copula active (raw0.2140), Ledoit-Wolf blocked on 2-asset fixture because it requires 3 assets.
- Generated browser bundle/report synchronized. Main/Hostless/LIVE unchanged; live trading/orders/withdrawals and paid resources OFF.
- Next Batch34: inspect derivatives contract and existing Batch20 formulas; only add distinct missing OI/funding/long-short metrics. No duplicate evaluators.


## Quant Trading handoff — Batch34 in progress (3 Dec 2026)
- Branch `feat/quant-formula-batch34`, based on develop after Batch33. Adds `pca_market_factor_signal` and `marchenko_pastur_denoising_risk_filter` from exact-aligned multi-asset returns.
- PCA uses standardized correlation matrix, symmetric Jacobi eigenvectors and latest PC shock; MP uses eigenvariance above (1+sqrt(p/n))² noise edge. Both require >=256 returns and >=3 aligned assets.
- Exact timestamp equality, timeframe spacing, positive finite closes, no future data; flat peers excluded, insufficient assets fail closed.
- Target coverage **155/228**, **73 remaining**; registry **179**. Generated browser bundle/report and exact-head CI pending.
- Live trading/orders/withdrawals and paid resources OFF. Merge only after all CI/security/browser gates pass.
