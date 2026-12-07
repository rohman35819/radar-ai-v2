# RADAR AI Shared Project Memory

> Compact, curated handoff for every AI agent. This is the **only shared cross-agent memory**; it is not a chat archive. Last verified: 7 December 2026.

## Project identity
- Product: RADAR AI V2; repository: https://github.com/rohman35819/radar-ai-v2
- Production branch: `main`; integration: `develop`; task branches use PRs into `develop`.
- Website: https://radar-ai-v2.hostless.app/
- Address the owner as **BOS** only when appropriate. Do not ask BOS to repeat information already documented.

## Non-negotiable memory rule
- Save **no conversations** with BOS or anyone else: no transcripts, chat exports, routine prompts/responses, reasoning logs, or message-by-message histories anywhere in the repository.
- This file alone is the shared AI handoff. Store only distilled durable facts: decisions/rationale, architecture/contracts, approved preferences, verified status, blockers, and next action.
- Rewrite stale status in place; do not append every interaction. Keep this file under 12 KB. Never store credentials, tokens, passwords, sensitive account data or unnecessary personal details.
- Master context and focused docs are for technical specifications, durable engineering decisions and evidence—not conversation archives.
- Every AI must read this file first at session start, then `AGENTS.md` and relevant master-context sections, then verify live GitHub/code/PR/CI/deployment state. Do not claim a new AI automatically reads it unless repository access and startup behavior are configured and verified.
- Agent-native private memory is optional; it does not replace this shared file.

## Working agreement
- Preserve existing features, routes, menus, API contracts, data and workflows.
- Groq/OpenCode and Grok/xAI are distinct tools. Groq/OpenCode follows the shared engineering rules; Grok has a dedicated `GROK.md` charter and must read it at each RADAR session. Both remain subject to the same branch, CI, security, cost and production-safety gates.
- All agents follow branch, test, security, review, documentation and production-safety rules. No task writes directly to `main`.
- Never claim CI, merge, Hostless build or LIVE deployment without checking each separately.
- Explicit BOS approval is required for paid spend/service activation, production credential/access changes, destructive or materially risky production operations, and live trading/withdrawal/financial execution.
- Do not claim always-on/background autonomy unless scheduler, durable queue/state, workers, permissions, audit, budgets, approval gates and kill switch are implemented and verified.

## Verified project handoff — 25 November 2026
- `develop` HEAD: `c9c3a1403b19e5fe52250d0354e03bf7a1af1319`; `main` HEAD: `0f8521a4ab2399f80a102af4e422b2586d32e437` at last check. Re-check before action.
- PR #110 (single shared memory + no-chat-archive policy) merged to `develop` as `c9c3a1403b19e5fe52250d0354e03bf7a1af1319`. Exact-head npm tests, disposable PostgreSQL Agent Platform/queue/memory smoke tests, Gitleaks, Trivy and branch-source policy all passed.
- PR #107 is closed as superseded by #110; do not revive its stale/diverged branch.
- PR #106 (mobile sidebar drawer) remains open and needs rebase/validation against current develop plus Android/iOS/browser QA. Prior Termux report: 5 frontend tests passed and `git diff --check` clean; device QA was not completed.
- PR #108 (cloud-worker hardening) and #109 (master-context status) are merged to `develop`. Exact-head tests, PostgreSQL disposable migration/queue/memory smoke tests, Gitleaks, Trivy and branch-source policy passed for #108.
- Cloud worker hardening exists on `develop`, not yet released to `main`. GitHub Actions worker is periodic (every two hours), not continuous 24/7. It can run without the phone/Termux, but workflow must reach default branch `main` before scheduled runs use the new version.
- Groq provider support is opt-in and OFF by default. Do not configure `GROQ_API_KEY` or enable `GROQ_AUTONOMOUS_ENABLED=1` without BOS explicitly approving after quota/billing review. OpenRouter fallback is pinned to `openrouter/free`.
- PostgreSQL Agent Platform queue/control plane is not activated for production: pause + kill switch defaults, USD 0 budget and restrictive grants remain. No VPS or paid service has been provisioned.
- Hostless Build/LIVE status was not verified by the above GitHub work. Do not infer deployment from a merge.

## Grok onboarding
- `GROK.md` is the dedicated Grok/xAI startup and engineering charter. `AGENTS.md` links it and requires Grok to read it with shared memory and master context at session start.
- Repository docs alone do not force Grok to load them. The Grok project/client must have repository access and a startup/custom instruction to read `GROK.md`; verify this separately before claiming automatic onboarding.
- Grok is xAI's assistant; Groq is a separate inference provider. Groq provider activation remains OFF unless BOS explicitly approves.

## Next actions
1. Keep this shared memory concise and current; every AI contributor must read it first on startup.
2. Rebase/revalidate PR #106 against current develop and complete mobile/browser device QA before merging.
3. Prepare a normal `develop` → `main` release PR for the cloud worker; verify exact-head release checks. Keep Groq disabled.
4. After release, run a controlled manual worker test; later design a least-privilege non-production adapter to the existing PostgreSQL queue before any production activation.

- Top 5 Action Center + Radar Intelligence added on branch `feat/top5-action-center`: transparent scoring from real snapshot fields, mechanical trade plan from observed price history with NOT_ENOUGH_DATA guard, honest capability matrix (whale/smart money/portfolio marked unavailable). 207/207 tests pass; no trading/withdrawal enabled. Browser QA and Hostless verification pending.

- Hostless LIVE verified at v2.3.0 commit `1ed78c5` (build `2fab35ee` per BOS). Public probe: homepage 200, `/top5.js` 200, action/intel menus present. Browser interaction QA still pending.

- Proven routing bug (26 Nov): Cloudflare edge served stale `/app.js` (cf-cache-status HIT, max-age 14400) alongside new index.html, so new menus fell through to System Health. Fix: version dashboard assets `?v=v2.3.1` in index.html and SW precache, shell v15, keeping QA's network-first SW. 211/211 tests pass. Needs release to main + LIVE recheck.
- Second proven bug (26 Nov): `renderAction()` threw `ReferenceError: priceLabel is not defined`, leaving Top 5 page empty even after CDN fix. Added the helper in `public/app.js` and a runtime regression test (`test/top5-runtime.test.js`, 3 tests) that actually executes action/intel renderers. 213/213 tests pass. Needs release + LIVE re-verification.

- 28 Nov: radar-nexus-core Supabase ACTIVE_HEALTHY; nexus-chat v4 + nexus-agent-runtime v1 ACTIVE/JWT. Ten private nexus tables RLS-enabled; zero chat/memory rows. PR #169 merged to develop only; main release isolated in hotfix/nexus-chat-main-release-20261128. Provider key and Hostless LIVE unverified. Edge Function active ≠ scheduled worker; offline autonomy OFF.

- 28 Nov live-function audit found nexus-chat v4 still supports paid providers and defaults to OpenAI; nexus-agent-runtime v1 allows knowledge.approve. PR #175 hardens to OpenRouter Free only and proposal-only worker; until deployed, live versions remain v4/v1. Six approved shared knowledge docs are stored and retrieval-tested. Worker remains unscheduled pending runtime_controls gate.

## 30 Nov 2026 — Exchange Hub hotfix to main (deploy request)
- BOS requested immediate deployment. Narrow `hotfix/exchange-hub-binance-auto` from main-based PR #202 head (not bulk develop merge): Binance-only auto-connect without browser token, Bybit rejected, account rate limit 10/min, SW v16, docs/tests.
- Local `npm test` 221/221 in 30 files. PR to main must pass exact-head checks before merge; Hostless LIVE verified only after merge/deployment. Account route is public to anyone who can open the deployment; BOS accepted for viewing, use read-only keys.
- LIVE follow-up: merge `0795ad4` deployed (`6683a4ca`) and status/HTML verified new, but account looked disconnected because Cloudflare served stale `/trading.js` (`cf-cache-status HIT`, max-age 14400). Fix versions trading.js/css `?v=v2.4.0` + SW shell v17 on `hotfix/exchange-hub-cache-bust`; 221/221 tests pass. Pending merge/deploy, then hard refresh.
- BOS then requested Exchange Hub source in TypeScript only, rebuilt from scratch, priority Binance account connects. Built `src/exchange-hub/{exchanges,routes,trading}.ts` → committed JS artifacts via dependency-free `npm run build:exchange` (Node 24 type erasure); Bybit adapter removed and routes reject it; assets `?v=v2.4.2`, SW v19; npm test 223/223 in 33 files. Branch `hotfix/exchange-hub-ts-rebuild` from main; exact-head CI/deploy pending.
- UI polish in same branch: better back-to-dashboard link, primary balance hero at top, live dot + manual refresh, auto-refresh account 60s / ticker 30s while visible. No fabricated USD value for non-USDT spot assets.

- 4 Dec 2026 — Live NEXUS Quant path verified after PR #298: `nexus-quant-agent` v2 and `nexus-agent-runtime` v17 deployed ACTIVE. Quant task `7613efdd-7e65-49a0-91ec-f3b51b8789d0` succeeded: 186 formulas, 134 evaluated, 127 history-ready after 20-bar warm-up; BTCUSDT H1 correctly returned `NO_SIGNAL` (direction neutral, composite -0.0382, risk filter 0.4213 < 0.60). No order created. Agent capability is proposal-only; execute_trade/paper_trade/withdraw remain false. PR #299 aligns NEXUS chat wording and records source. PR #293 Testnet adapter tests/security pass but merge is blocked by queued required external app checks; Hostless deployment and Testnet credentials not verified. Live trading OFF.

- 4 Dec 2026 — New Quant workspace bridge branch adds authenticated NEXUS `quant_analyze` / `quant_task_status` actions, owner-scoped task status RPC migration, and a UI panel that renders deterministic proposal-only SL/TP or blockers. No order submission. Migration syntax checked in rollback-only transaction; production apply and Edge Function deployment pending CI.

- 4 Dec 2026 — PR #300 merged (main `b0915bdf`); Quant UI now has NEXUS Task Queue dispatch and proposal-only SL/TP rendering. Applied and verified owner-scoped service-role-only `nexus_get_task_status` RPC. Deployed `nexus-chat` v26 ACTIVE with quant dispatch/status actions. Hostless LIVE API readiness/snapshot passed, but deployment commit and Quant UI asset are not yet verified; PR #301 improves metadata diagnostics and adds Quant UI live probe. Exchange adapter PR #293 is diverged/behind main and blocked by queued external checks; rebase onto current main and do not bypass branch protection. No Testnet credentials, no order dispatch, live/withdrawal OFF.

- 4 Dec 2026 — Exchange Order Adapter root cause: Exchange Hub was Binance read-only with GET-only routes; production credentials are read-only. Rebased Testnet-only adapter onto current main in `hotfix/exchange-order-adapter-rebased`: authenticated POST route, server injection, pinned Futures Testnet host, dual default-OFF gates, separate Testnet credentials, USDT 25 default cap (hard max 100), validation and clientOrderId ambiguity recovery. Original PR #293 is diverged; fresh PR/CI required. NEXUS order dispatch, durable order ledger, risk controls, SL/TP brackets and Testnet credentials remain incomplete. Live trading/withdrawals OFF.

- 4 Dec 2026 — PR #302 merged (main b6d3cee): Binance Futures Testnet-only Exchange Order Adapter and authenticated POST route are now in source main. It remains dual-gated OFF with separate Testnet credentials required. Hostless LIVE still reports adapter absent, so deployment is not yet verified. PR #303 adds sanitized deployment metadata logging. NEXUS order-task bridge, durable ledger, risk gate, kill switch, SL/TP brackets and Testnet credentials remain outstanding. Live/withdrawal OFF.

- 4 Dec 2026 — PR #304 merged (main 8584fe2): Hostless monitor logs sanitized deployment metadata. LIVE Quant UI probe passes (page/script HTTP 200, NEXUS actions present); Exchange Hub status HTTP 200 but adapter field absent. PR #302 source is merged, but adapter is not yet deployed/verified on Hostless LIVE. Check next monitor's deployment ID/status/commit. If 401/403, update GitHub Actions HOSTLESS_API_KEY with deployments:read scope without disclosing it.

- 4 Dec 2026 — Hostless LIVE monitor 47321332852 passed all live probes. Quant UI assets and NEXUS bridge are present; Exchange Order Adapter is present, Testnet-only, enabled=false, ready=false, live orders unsupported and live trading disabled. Hostless deployment API reports ID 6b129d4af7463eedb6b93b6a, BUILD_STARTED for commit c4a58ac, while expected main is a1eb03d; wait for final deployment success. PR #307 adds BUILD_STARTED pending classification and credential-configured status. NEXUS order execution, durable ledger, risk gates and protective SL/TP remain outstanding.

- 4 Dec 2026 — PR #308 merged main `0311a11e`. NEXUS read-only Exchange preflight UI now wired; 265/265 tests and Trivy/Gitleaks passed. Supabase migration `nexus_exchange_preflight_status_20261204` applied; `nexus-agent-runtime` v18 and `nexus-chat` v27 ACTIVE. Cron task `6a5def18-f885-4275-846b-351dc8c40f41` succeeded with claim/start/heartbeat/finish audit. Binance Testnet adapter present but `configured=false`, `enabled=false`, `ready=false`; live orders/trading OFF, withdrawals prohibited. Division03 connection is read-only preflight; no separate Division03 agent registry entry or authenticated browser E2E yet. No order submitted.

- 5 Dec 2026 — P1 NEXUS Quant routing hotfix PR #321 merged main (merge commit `4ab4b5f`). Exact-head CI 274/274; Branch Source Policy, Trivy and Gitleaks passed. Deployed `nexus-chat` v28, `nexus-agent-runtime` v19, `nexus-quant-agent` v3 ACTIVE/JWT. Root cause was broad automation intent matching and silent BTCUSDT/H1 defaults; parser now requires exact symbol/timeframe and supports confirmation "coba,". Quant Agent now loads requested USDT perpetual candles. Corrective ACTUSDT/M15 task `71786cd7-33e7-41ac-985b-21dee1b52b9d` succeeded via Cron with exact input; result NO_SIGNAL/NEUTRAL, risk/liquidity rejected, no trade plan/order. In-page polling works only while chat page remains open; no push delivery. Browser chat E2E and durable result persistence remain NEXT. Live trading OFF, withdrawals prohibited.

- 7 Dec 2026 — NEXUS false platform-wide `UNAVAILABLE` message traced to `nexus_agent_platform_overview`: its production RPC requires exactly one distinct conversation owner, but the database has two anonymous-session owners. The platform tables still contain one registered agent, eight task records and one runtime-controls row. Hotfix branch `hotfix/nexus-platform-status-truthful-20261207` changes chat fallback to `PARTIAL / ACCESS_SCOPE_BLOCKED` with a sanitized diagnostic, adds a prompt rule not to generalize registry read failures or ask BOS to name a division, and adds regression tests. No database permissions/owner guard changed; no production DB migration or Edge Function deploy yet. Exact-head CI pending. Next: validate/merge hotfix, deploy `nexus-chat`, then resolve owner-session mapping and durable anonymous-session persistence under explicit access controls.
- 7 Dec 2026 — BOS supplied a transcript at 23:10:20Z where NEXUS v29 still said all systems `UNAVAILABLE` and claimed no work was done. Root cause: `public.nexus_agent_platform_overview` global exactly-one-owner guard rejects multiple anonymous session owners with 42501; this is registry scope failure, not platform outage. PR #354 merged main as `13c5e43bf7c4346fba214bf0df2b3be727a5fd47`; deterministic `guardPlatformClaims` now replaces unsupported broad outage/no-work claims when snapshot is PARTIAL. Exact-head CI 280/280, disposable Postgres smoke checks, branch policy, Gitleaks, Trivy passed. Supabase `nexus-chat` v30 ACTIVE/JWT; deployed source verified includes guard import and invocation before persistence. No DB/RLS/permission/Hostless/trading changes. Root registry access issue remains; do not weaken owner guard or expose cross-owner data. User transcript predates v30 deploy; browser click-through pending. NEXT: ask BOS to refresh NEXUS and repeat status question, then plan secure owner-session mapping/scoped platform summary.

- 8 Dec 2026 — NEXUS registry outage-message root cause fixed in production. PR #356 was merged by BOS as `665e85d`; live `nexus-chat` v31 already called the new scoped RPC but Supabase lacked it (HTTP 404/PGRST202). Applied migration `20261207_0011` to `radar-nexus-core` (version `20261207230218`) and reloaded PostgREST. SQL RPC verified; anon/authenticated EXECUTE denied, service_role only; legacy global owner guard unchanged. RPC returns global non-sensitive registry/runtime metadata plus caller-only task/audit data. Authenticated BOS chat E2E still pending. Actual registry: only Division 04 approved; 03/06/07 are not confirmed registered agents. No orders/trading/withdrawals.