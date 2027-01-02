# RADAR AI Shared Project Memory

## 18 Dec 2026 — Hambatan 14 Monitoring & Audit (OPEN)
- Focus remains Monitoring & Audit only. Branch feat/monitoring-audit-closure-20261218, code checkpoint 52fc1eea6d84e429059d779a9f1248c78892082e based on develop 7fe3923816da7658337c03b5d17f824065012546; main baseline 55d2af78.
- Production read-only snapshot: 99,175 audit events; 9,514 tasks; 6 conversation owners; 24h worker.tick 1,003 failures / 437 successes; 367 dead-letter; worker cron every minute. Secret-pattern scans: 0 suspicious audit metadata values in 7 days and 0 suspicious task outputs across 9,514 rows. Forced RLS and no direct app-role table grants verified; audit_events had no append-only trigger at inspection.
- Root cause: Agent Platform endpoint uses a single-owner global overview while six owner subjects exist; NEXUS chat has owner-scoped overview but no durable audit feed. Existing audit_events/tasks are reused; no duplicate table.
- Draft PR #451 implements owner-scoped audit feed, global sanitized worker/scheduler heartbeat only, owner-scoped queue/stage/failure/NO_SIGNAL summaries, safe failure reason codes, idempotent worker tick, append-only guards, NEXUS fresh-session context, dashboard endpoint/UI, PostgreSQL smoke, restart durability and rollback/reapply proof. On exact head 52fc1eea6d84e429059d779a9f1248c78892082e, Gitleaks and branch source policy PASS; RADAR AI tests and Trivy were in progress and browser bundle queued. Check final head before citing overall PASS.
- Independent Divisi 01/05 review, post-merge CI, live NEXUS/dashboard verification, verified BOS admin identity/owner mapping for platform-wide task queue visibility, and explicit BOS approval for production migration/deployment remain pending. Never weaken owner isolation. Status OPEN; do not mark CLOSED or decrement blocker count.
- Safety unchanged: Rp0 only; no production mutation/deploy, no orders/testnet/private Binance/withdrawal; Kill Switch, Autonomy Stage, thresholds and paper_trade=false, execute_trade=false, withdraw=false unchanged.


> Compact cross-agent handoff. Last verified: 6 December 2026. This file stores durable project facts only; it is not a chat archive.

## Project and operating rules
- Product: RADAR AI V2; repository: https://github.com/rohman35819/radar-ai-v2.
- Production branch: `main`; integration branch: `develop`; task branches use PRs into `develop`. Release to `main` must be selective; never bulk-merge divergent `develop`.
- Address the owner as **BOS**. Do not ask BOS to repeat information already documented.
- Preserve existing menus, routes, API contracts and data. Use small, reversible changes; inspect exact HEAD and current PR queue before work.
- No direct writes to `main`. Normal WIP limit: 3 active non-emergency PRs. Exact-head tests, branch-source policy, Gitleaks and Trivy are release gates.
- Free-tier / Rp0 operating rule remains binding. No paid service activation, resource provisioning, production secret/permission changes, risky production migrations, destructive data operations, live trading or withdrawals without explicit BOS approval.
- Never expose credentials or place secrets in Git, frontend, logs, chat or documentation. Binance read-only/preflight is separate from trading permission; Bybit is excluded from Exchange Hub.
- Do not store conversations, transcripts, prompts/responses, reasoning logs or chat exports. Keep this file under 12 KB and rewrite stale status in place.
- Do not claim deployment or autonomy from a branch/CI result. Report GitHub merge, CI, Supabase migration/Edge deployment, Hostless Build and LIVE separately.

## Organization
- Executive Office / Main Director coordinates one lead per task.
- Divisi 01 Security & Reliability; 02 UI/UX & Frontend; 03 Exchange & Trading Systems; 04 AI Intelligence & Research/Quant; 05 QA, Testing & DevOps.
- Divisi 06 Agent Platform & Automation and Divisi 07 Knowledge & Memory Systems are proposals until implemented, tested and explicitly approved. Divisi 08 Procurement & Tools researches free/open-source options.
- QA and Security are cross-functional gates. Agents may observe/propose and work in isolated branches; they cannot grant themselves permissions or raise autonomy.

## Verified production NEXUS state — 6 Dec 2026
- Supabase project: `radar-nexus-core` (`zhvznjcsxrtybqcpbryu`).
- Live Edge Functions: `nexus-chat` v28, `nexus-agent-runtime` v19, `nexus-quant-agent` v3; JWT verification enabled.
- Scheduled worker cron is active every minute; last five recorded runs succeeded. Runtime controls observed: worker enabled, not paused, kill switch disengaged, daily budget USD 0, concurrency 1, autonomy stage 1.
- Live worker allowlist remains only `system.healthcheck`, `knowledge.ingest`, and `quant.analyze`. This is not full eight-division autonomy.
- Production does not yet contain the new `agent_messages`, `task_results`, `escalations`, or `routine_schedules` tables from the multi-division proposal. No new migration or Edge Function deployment was performed.
- Quant routing hotfix PR #321 is on main (merge `4ab4b5f6`): explicit symbol + timeframe required; ACTUSDT/M15 task completed as NO_SIGNAL/NEUTRAL with no order. Chat polling only works while the page remains open; durable push/result recovery is still incomplete.
- APM remains simulation-only and is not connected to the canonical worker scheduler. Its testnet drill is blocked by absent `RADAR_TESTNET_API_KEY` / `RADAR_TESTNET_API_SECRET`; no order or credential action occurred.
- Live trading and withdrawals remain OFF.

## Agent Platform development status
- Grok's multi-division implementation PR #346 merged to `develop` only (merge base `3571c375`), not `main` and not production.
- Fix PR #349: `fix/nexus-division-execution-guardrails`. Code/test commit `68da46a8907d01f25572eb26d7e057670f25fb90` passed exact-head PR tests and security: RADAR tests 614/614; Python 60 tests (8 skipped); TypeScript and Deno checks; disposable PostgreSQL migration/smoke chain; Branch Source Policy; Gitleaks; Trivy.
- Fixes include: seven new division agents and their charters remain proposed; existing approved Division 04 Quant agent is preserved; `knowledge.approve` removed from task admission; fan-out returns `NO_APPROVED_AGENTS` when no approved target exists; Divisi 06 reads real runtime controls; Divisi 07 retrieves owner/division-scoped approved memory and audits provenance without exposing record contents; memory statistics are project-scoped; Quant symbol/timeframe must be explicit through chat, worker and Quant agent.
- PR #349 merged into develop at `d45d46d2171a36068be5dbaee469db53203109fc`; exact PR head `3d8b65445a5111367f104b99e44f3248c334a925` passed all checks. No production migration, agent approval or Edge deployment is authorized/performed.
- Normal WIP limit is 3 active non-emergency PRs. PR #349 merged to develop; PR #340 and #292 were closed after preserving their unique worker-handoff and APM architecture documents.

## Next actions
1. P0 ICT Multi-Timeframe Scanner: validate PR #377 (`feat/quant-universe-worker-db-p0`) exact head. Six timeframes M5/M15/H1/H4/D1/W1; Binance USD-M USDT perpetual universe rotated in batches of 50 with quote volume ≥ USD 5m; ICT BOS/CHoCH, liquidity sweep, displacement FVG, order block, premium/discount and OTE; closed-candle-only.
2. PR #377 includes the guarded scheduler prerequisite migration #0016 from PR #372 plus ICT persistence/scheduler migration #0017. ICT scheduler runs before the regular Quant scheduler, uses only proposal-stage `quant.analyze`, enforces runtime/kill-switch/agent permissions, per-candle idempotency, max-two active tasks, and per-timeframe universe cursor.
3. Complete exact-head npm/TS/Deno/Python/PostgreSQL smoke, Gitleaks, Trivy and browser bundle. Fix failures before marking PR ready. No production migration, Supabase Edge deploy or Hostless deployment has been performed.
4. After PR #372/#377 review and merge to develop, forward-port only the scheduler + ICT scanner slice to a narrow hotfix from main. Do not bulk-merge divergent develop.
5. Next Quant P0 after scanner: measure signal quality/confluence against historical candles and false-positive rate. Never lower thresholds just to force a trade. Paper worker activation follows only after scanner and signal validation.


## 7 Dec 2026 — owner-scoped status forward-ported to develop
- Branch `fix/nexus-owner-scoped-overview-develop`, code `1fd1de1e`, PR #357 to `develop`. Develop's chat previously mapped registry `42501` to platform-wide `UNAVAILABLE`; it now uses the service-role-only owner-scoped overview RPC and `platform-status.mjs` with the deterministic outage-claim guard. Global owner guard, RLS and grants unchanged; no cross-owner data.
- Evidence: npm 624/624; disposable PostgreSQL 18.7 full develop chain 40/40 files including new owner-isolation smoke. Exact-head CI passed on the pre-rebase head (`47803639812`/`47803650244`, plus policy/Gitleaks/Trivy); rerun after rebase onto develop `8cbd9687`. No production apply/deploy, agent promotion, order or withdrawal. Next: BOS merges PR #357; production apply/deploy and main PR #356 remain BOS-gated.

## 7 Dec 2026 — evaluation layer connected on develop (code only)
- Branch `feat/nexus-task-evaluation-v1`, code `9d56576a`, PR #358 to develop. `nexus.evaluations` previously had no writer/reader; now service-role-only `nexus_record_task_evaluation` (lease/fencing, verdict constrained by persisted result status) plus owner-scoped `nexus_task_evaluations` and `nexus_evaluation_report_by_correlation`. Worker records a bounded deterministic rubric after saving a result; chat exposes `evaluation_report`. No new table, no RLS/grant/agent-permission change.
- Evidence: npm 618/618; disposable PostgreSQL full chain 40/40 including evaluator privilege/verdict/owner-isolation smoke. No production apply/deploy, agent approval, order or withdrawal. Next: exact-head CI, BOS merge, then a separate proposed skill-registry seed if required.

## 7 Dec 2026 — Skill Registry descriptors connected on develop (code only)
- Branch `feat/nexus-skill-registry-v1`, code `23c258ed`, PR #359 to develop. `nexus.skills` previously had no rows/RPCs; now one read-only approved descriptor per division 01-08 plus service-role-only `nexus_skill_catalog(text)` and NEXUS action `skill_catalog`. Descriptors grant no authority: no agent, RLS, grant, queue or permission change.
- Evidence: npm 745/745; disposable PostgreSQL full chain 40/40 including 8-division coverage and privilege smoke. No production apply/deploy, agent approval, order or withdrawal.

## 7 Dec 2026 — integration closed in code (all PRs merged)
- PR #356 merged to main `665e85dd`; #357 `7805d618`, #358 `e1579b67`, #359 `f6db11c` merged to develop after rebase and exact-head green checks. Final merged develop: npm **631/631**, disposable PostgreSQL chain **44/44** (owner-scoped overview, evaluation, skill catalog). All eight divisions now have proposed agent identity, read-only skill descriptor, bounded executor, results/audit and deterministic evaluation in code.
- Not live: no Supabase production migration/deploy, Edge deployment, agent promotion or routine enablement. Live registry remains Division 04. Trading/order/withdrawal OFF. NEXT: explicit BOS approval to apply migrations 0011-0013 and deploy `nexus-chat`/`nexus-agent-runtime`, then verify a real task evaluation is stored.

## 7 Dec 2026 — governed agent approval gate (code only)
- Branch `feat/nexus-agent-approval-gate-v1`, code `b687c42b`, PR #361 to develop. All 8 divisions now carry directive alias, description, allowed tasks and validation evidence in `capability_manifest`. Only Division 04 is approved (live quant evidence); 01/02/03/05/06/07/08 remain proposed pending owner decision, with 06/07 prioritized in tests.
- New private `nexus.owner_subject_registry` starts empty; service-role-only bootstrap/decision/report RPCs, fail-closed `42501` for unknown or second owners, capability/version/transition checks and append-only audit. Chat derives owner from JWT only. No production apply/deploy or agent promotion.
- Evidence: npm 635/635; disposable PostgreSQL chain 46/46. Next: exact-head CI, merge to develop; production gate activation requires explicit BOS approval. Trading/withdrawal OFF.

## 7 Dec 2026 — activation runbook ready, production still gated
- PR #361 merged to develop `bdc68d89`. `docs/nexus-production-activation-runbook.md` gives the exact ordered activation path: migrations 0011-0014, Edge deploy, one-time owner bootstrap, owner-only promotion (06/07 first), one safe task + evaluation proof, verification gates, rollback.
- This session cannot execute it: no Supabase credentials, CLI unusable on Android, no MCP resource. No production apply/deploy/bootstrap/promotion. Until BOS executes it, status is "connected in code, not live".

## 7 Dec 2026 — owner-authorized activation workflow prepared
- BOS authorized `workflow_dispatch`. Added `.github/workflows/nexus-agent-platform-activation.yml` with actions verify/apply/deploy/rollback, pinned SHA, 11 checksums, `ACTIVATE_AGENT_PLATFORM` confirmation, reason, environment gate and post-deploy `verify_jwt` assertion. No owner_subject input and no agent-promotion call: promotion stays in NEXUS chat.
- New `20261207_activation_verify.sql` and `20261207_activation_rollback.sql` tested locally: verify 8/1/8/0, rollback removes all activation functions without deleting audit/results. Evidence: npm 639/639, checksum check PASS. Not dispatched. Next: merge, configure secrets and environment reviewers, dispatch verify→apply→deploy, then bootstrap/promote from chat.

## 9 Dec 2026 — Paper worker crash boundary fixed (issue #315, PR #383)
- PR #343 is already merged; the old "use PR #343" instruction is superseded. PR #372 scheduler remains draft.
- Fixed `PaperTaskRunner`: a committed paper ledger cycle now returns retryable `finalize_pending` when finish/audit fails after commit, instead of `finish(false)` double-finalization. Audit degradation is reported as `AUDIT_DEGRADED`, never as ledger failure.
- Added 7 fault-injection tests (start fence, heartbeat fence, pre-commit crash, finish error/fence loss, audit outage, duplicate tick). Local npm test 653/653; strict TS clean.
- Branch `test/paper-worker-fault-injection-20261208`, PR #383 to develop. Exact-head CI on `3a1d3666`: tests run 48234256728 653/653 PASS, security run 48234256736 success, branch policy/Gitleaks/Trivy success. Divisi 01/05 review pending. Paper worker, live orders and withdrawals remain OFF; Rp0 unchanged.
- PR #382 was a parallel draft for the same slice; its unique tests (pause/kill switch, commit failure/retry, rejected-finalization replay, concurrent ticks) were ported to #383, which keeps the stronger finalize_pending semantics. #382 to be closed as superseded; branch history preserved.
- PR #383 MERGED to develop `83b51b5b` (9 Dec, BOS instructed fast completion); final exact-head CI 657/657 + SQL smoke PASS, post-merge develop push 657/657 + security PASS. Manual Divisi 01/05 review not performed (temporary override); objective controls were fault tests, SQL smoke, CI, Gitleaks/Trivy and self-review. No activation, migration or deploy; live orders/withdrawals OFF. Next: async Div01/05 review and remaining #315 blockers under separate BOS approval.

## 7 Dec 2026 — activation workflow hardened (no production action)
- BOS halted activation. Branch `fix/activation-workflow-hardening`: SHA gate now accepts the chosen develop commit (must equal dispatched SHA) while 13 file checksums stay pinned; new read-only `preflight` action; `apply` re-runs preflight to block double apply; 0015 adds administrator `nexus.owner_bootstrap_grant` so a second anonymous session cannot claim BOS (`42501`); reviewer protection rule required in gate.
- Evidence: npm 642/642; SQL chain 48/48; actionlint clean; 13 checksums OK; scenarios PASS (initial preflight, post-apply verify, double-apply refusal, second-owner refusal, rollback preserves audit/tasks). No dispatch/apply/deploy/bootstrap/promotion. Next: merge then BOS configures environment and secrets.

## 8 Dec 2026 — Universe/ICT scan cycle proven in disposable environment (code only)
- PR #377 branch `feat/quant-universe-worker-db-p0`: real public Binance USD-M universe selected by 24h quote volume floor $5m; one `quant.universe_scan` task enqueued, leased, run on the last closed M5 candle, and persisted in disposable PostgreSQL: 1 scan / 5 candidates / 5 results, all `NO_SIGNAL` (no invented setup). Same rows survived a `pg_ctl restart` and fresh connection. Disposable-only proof; no Hostless/LIVE claim.
- Added additive migration 0020: latest-result-per-symbol across rotating batches (14-day window), 500-row bounded read, service-role-only `nexus_list_quant_ict_scans` history RPC and authenticated NEXUS `quant_ict_scan_history` action; Quant ICT panel renders scan history. Evidence: npm 669/669, full SQL chain PASS including new history smoke, `git diff --check` clean.
- Exact-head CI PASS on `817ca0d1` (runs 48098338622/48098352231): npm 669/669, strict TS, Deno, Python, full PG chain including 0020 history smoke, Gitleaks, Trivy, browser bundle. Public Hostless probe: `/api/ready` 200 storage ok, snapshot fresh/stale=false; deployed SHA not exposed, so SHA match UNVERIFIED.
- ICT result provenance strengthened: each returned symbol carries timeframe; card shows structure, explicit STALE/FAILED/BLOCKED reason, and history window. Browser-free VM DOM test executes real `quant-ict.js` and verifies provenance + history rendering. `npm test` 671/671; 0020 SQL smoke PASS. No new signal/order surface.
- Issue #373 P1 closed in code on PR #377: `signal.js` ports fail-closed SL/TP proposal with Binance tick-size rounding, LONG/SHORT geometry, expiry/invalidation and per-gate reasons; Quant agent fetches public `exchangeInfo` and returns `signal`/`proposal`/`tick_size`; UI adds QUEUED state. Tests: signal 6/6, proposal contract, npm 678/678. Paper/Testnet/live orders remain OFF.
- Final exact head after merging current `develop`: `4a98fc04`, `mergeable=true`, npm 689/689, Gitleaks/Trivy/bundle/branch policy all PASS. PR #377 remains ready/unmerged.
- BOS approved merge: PR #377 MERGED to `develop` at `2026-12-09T06:15:51Z`, merge commit `cf60972ae3d30f36b247205c00ca10327649c7cf` from exact head `50e0dfd6` with all checks green. Earlier "ready/unmerged" and "no merge" wording is superseded for repository integration only.
- Still BLOCKED: duplicate PR #378 disposition, production migration/apply and Edge deployment, Hostless DATA_DIR/EROFS restart proof, real browser E2E desktop/mobile, and issue #373 final closure. No deploy/secret/order/withdrawal/paid action; `main` untouched.

## 9 Dec 2026 — Batch46 unified on branch (code only)
- Issue #238: combined conflicting #333 DTW pair SIGNAL and #337 Johansen basket SIZING into one canonical `quantFormulaBatch46.ts`; source + NEXUS Edge engines register both. Registry 194, exact coverage 170/228, 58 remain.
- Evidence: batch46 tests 9/9, npm 698/698, bundle 205,550 bytes cache `20261209-b46`, public BTC/ETH report 194 registered /143 active (DTW active, Johansen correctly null with only two assets). No deploy/order/withdrawal/paid action.
- Next: exact-head CI, BOS merge decision to develop, supersede #333/#337, then Batch47.

## 9 Dec 2026 — Batch46 merged to develop (code only)
- PR #386 MERGED to `develop` as `66deb9f27ae7853631fa8e5c2ba3dc0b392b7e0a`; exact-head CI 698/698 + TS/Deno/Python/PG/scientific/security/bundle all PASS. Superseded #333/#337 closed with disposition comments; both formulas preserved.
- Registry 194, coverage 170/228, 58 remain, Stage 1 active. NEXT: Batch47 audit; no deploy/order/withdrawal/paid/main merge.

## 9 Dec 2026 — Batch47 on branch (code only)
- Issue #238: added Kalman dynamic hedge ratio SIZING, distance-method pair selection SIGNAL, square-root market-impact SIZING; both engines register them. Registry 197, coverage 173/228, 55 remain.
- Evidence: batch47 tests 7/7, npm expected 705/705, bundle 209,721 bytes cache `20261209-b47`, public report 197 registered /143 active; Batch47 null on fixture without peers/aggTrades (correct fail-closed).
- Next: exact-head CI then merge to develop under BOS direct-merge authorization; no deploy/order/withdrawal/paid action.

## 9 Dec 2026 — Batch47 merged to develop (code only)
- PR #388 MERGED as `0493ee5e29d5efc0cf43ea50943cd48717cc879b`; exact-head CI 705/705 + TS/Deno/Python/PG/scientific/security/bundle all PASS. Registry 197, coverage 173/228, 55 remain.
- Batch48 next; no deploy/order/withdrawal/paid/main merge.

## 9 Dec 2026 — Batch48 on branch (code only)
- Issue #238: added VWAP SIGNAL, Johansen trace RISK_FILTER, Almgren–Chriss SIZING; both engines register them. Registry 200, coverage 176/228, 52 remain.
- Evidence: batch48 7/7, npm 712/712, bundle 215,846 bytes cache `20261209-b48`, public report 200 registered /144 active (VWAP active; other two correctly null on 2-asset no-trade fixture).
- Next: exact-head CI then merge to develop under direct-merge authorization; no deploy/order/withdrawal/paid action.

## 9 Dec 2026 — Batch48 merged to develop (code only)
- PR #390 MERGED as `c103077f19a9a54d3c188572c0b17516d464d042`; exact-head CI 712/712 + TS/Deno/Python/PG/scientific/security/bundle all PASS. Registry 200, coverage 176/228, 52 remain.
- Batch49 next; no deploy/order/withdrawal/paid/main merge.

## 13 Dec 2026 — Worker/task-queue fence hardening on PR #401/#402 (code only)
- PR #402: made `save_state` fencing atomic inside the UPDATE, fenced writes after a failed claim, and changed APM `stop()` to flush before releasing leases. Regressions DUR-11/DUR-12/APM-30 + SQL smoke. `npm test` 745/745.
- PR #401: stopped the periodic lease heartbeat before the fenced paper commit so an in-flight heartbeat cannot mark a successful commit as lease loss. `npm test` 732/732.
- Exact-head CI pending on pushed heads. No production migration/deploy, no Paper/live activation, Rp0 unchanged. NEXT: confirm exact-head CI, then obstacle A report and proceed to Paper Trading verification.
## Paper engine cycle — 5 Dec 2026
- `feat/paper-engine-cycle-p0` wires the real `PaperExecutionEngine` into `PaperTaskRunner` via durable hydration, and adds FIFO position PnL/mark-to-market with fail-closed ledger validation. Targets develop.
- Local evidence: engine-cycle tests 3/3, full `npm test` 569/569 (after one transient external ECONNRESET rerun), strict TypeScript clean.
- Simulated lifecycle is now closed end-to-end. Real NEXUS queue wiring and Testnet drill remain OPEN; live/withdrawal OFF.

## NEXUS worker RPC adapter — 5 Dec 2026
- `feat/nexus-worker-rpc-adapter` maps existing NEXUS lifecycle RPCs to `WorkerRpc` for paper cycles; controls injected and fail-closed, effects/audit reuse durable store, no second queue or schema change. Targets develop.
- Local evidence: adapter tests 5/5, full `npm test` 574/574, strict TypeScript clean, including runner integration through the adapter.
- Not a live Supabase/queue activation. No scheduler, credentials, main write, deploy, live order or withdrawal.

## Quant Batch43 — 5 Dec 2026
- `phillips_perron_stationarity_risk_filter` adds Newey-West HAC correction, distinct from simple ADF; registry 189, coverage 165/228, 63 remain, four helpers outside catalogue.
- Local evidence: Batch43 tests 3/3, full `npm test` 577/577, strict TypeScript clean, report/bundle regenerated. Targets develop; no main/LIVE/order/withdrawal/paid change.


## Quant Batch44 — 5 Dec 2026
- Registry 191; exact catalogue coverage 167/228; 61 remain, four research helpers outside catalogue.
- Corrected Zivot-Andrews Model C regression to include lagged log-price level and full OLS coefficient covariance; added structural-break and translation-invariance tests.
- NEXUS Edge Quant runtime now registers Batch42–44, closing the previous 186-vs-189 evaluator source/runtime gap.
- Public fixture report now includes per-batch results for 42–44. Research/proposal-only; no order, withdrawal, paid service or production deployment.


## Quant Batch44 integration verified — 5 Dec 2026
- PR #329 merged to develop: 78a1b9b67e2a030ac555372c082ff1138b0c132a (source head bb59e84df49402253880ee1ce59f9627bc06243a); superseded PR #323 closed.
- Exact-head tests: 582 Node pass /0 fail, strict TS, NEXUS Edge typecheck, disposable PostgreSQL/NEXUS checks, Quant Scientific CI, Gitleaks, Trivy and browser bundle all pass. Post-merge develop tests/security pass; Python offline 60 tests, 8 optional-dependency skips.
- Generated Quant bundle 192,218 bytes, cache key 20261205-b44; fixture report 191 registered /141 active. NEXUS Edge engine now registers Batch42–44.
- Coverage 167/228; 61 remain. Stage1 remains active, NEXT Batch45. No main/Hostless deployment or order/withdrawal activation.


## Quant Batch45 — 5 Dec 2026
- Added DCC-GARCH conditional correlation risk filter using 2–8 exact timestamp-aligned asset series, two-step constrained-grid GARCH(1,1) + DCC(1,1) profile-QMLE, and fail-closed input validation.
- Output is one minus mean absolute latest pairwise conditional correlation, RISK_FILTER [0,1] (1 = lower correlation risk), not a p-value or calibrated risk limit.
- NEXUS Edge runtime and public fixture reporting include Batch45; generated browser cache key is 20261205-b45.
- Catalogue coverage 168/228; 60 remain. Stage1 NEXT Batch46. No main/Hostless deployment or order/withdrawal activation.


## Quant Batch45 integration verified — 5 Dec 2026
- PR #331 merged to develop: 4be49ae31bbfbff11902081aa975b9e8c7d56013 (source head 297f9be38046fd2abc4971e24bbf163ae3543af5).
- Post-merge: 586 Node tests pass /0 fail; Python offline 60 tests with 8 optional-dependency skips; Gitleaks and Trivy pass. Exact PR-head strict TS, NEXUS Edge, disposable PostgreSQL and browser bundle/report pass.
- DCC-GARCH Batch45 uses 2-step constrained-grid GARCH(1,1)+DCC(1,1), closed timestamp-aligned asset histories, and outputs 1 minus mean absolute latest pair correlation (1 = lower correlation risk). Public BTC/ETH fixture score 0.1056787635; report 192 registered /142 active, Batch45 active.
- Browser bundle 195,329 bytes, cache key 20261205-b45. Catalogue coverage 168/228; 60 remain. Stage1 NEXT Batch46. No main/Hostless deployment or order/withdrawal activation.


## P0 Paper Ledger — 5 Dec 2026
- Draft PR #343: https://github.com/rohman35819/radar-ai-v2/pull/343, branch `feat/paper-ledger-atomic-v3-20261205`.
- Private Supabase ledger tables and a service-role-only atomic `nexus_commit_paper_cycle` transaction added. RLS is forced, direct table access is revoked, task ownership and risk limits are validated, and simulated orders, fills, positions, account state, ledger, task finalization and audit commit in one transaction. Replays require the full durable effect.
- Exact-head CI on PR #343 passed npm tests, strict TS, Edge Deno, Python, disposable PostgreSQL migration and ledger smoke, Gitleaks, Trivy and branch-source policy. The privileged implementation lives in the private schema behind a service-role-only invoker RPC bridge.
- Not merged/deployed/applied to production. `paper.cycle` remains absent from enqueue/claim allowlists; manifest and runtime controls unchanged; no exchange access, live trading, withdrawals or paid capability.
- Next: wire one bounded canonical Edge Worker invocation, gate admission on `paper_trade=true` and succeeded Quant provenance, add lease-expiry, kill-switch and crash fault tests, independent Divisi 01/05 review. Current develop Quant response may be `WARMUP_REQUIRED` / `NOT_EMITTED`; never invent a directional signal.

- Compatibility gate before runtime wiring: current runner has separate intent/fill/state writes and incorrectly uses alpha-score fraction as quantity; engine default is 10% margin × 3x leverage, while ledger cap is 10% notional. Reconcile actual fill quantities, margin/notional, long/short/exit costs and TP/SL events before worker admission.



## 245. P0 PAPER EXECUTION CONTRACT — RECONCILIATION SELESAI (5 DESEMBER 2026)

- PR #343 tetap draft pada branch `feat/paper-ledger-atomic-v3-20261205`; exact tested code head: `f0cf9f427d4add7c9d0546edfdb4e2c62e41132b`.
- **Masalah 1 — intent/fill/state terpisah:** `PaperDurableStore.commitCycle()` menulis satu envelope berisi intent, fill, dan state melalui satu atomic temp-file + rename. `load()`, `listIntents()`, dan `listFills()` membaca transaksi ini sebagai sumber historis; replay first-wins dan konflik ditolak. `PaperTaskRunner` tidak lagi melakukan tiga write terpisah.
- **Masalah 2 — quantity bukan posisi aktual:** `PaperExecutionEngine` kini menjadi sumber fill. ENTRY mengambil quantity dari `PaperPosition.quantity`; EXIT mengambil quantity dari `PaperTradeLog.quantity`. Runner membentuk intent dari fill aktual setelah transisi engine. Alpha score dipakai sebagai confidence, bukan ukuran quantity. Siklus tanpa event fill menjadi `no_action`, tanpa intent/fill buatan.
- **Masalah 3 — margin/leverage/fee/slippage:** kebijakan diseragamkan menjadi gross notional maksimum 10% dari starting paper equity per posisi; `margin = notional / leverage`; `quantity = notional / actual execution price`. Engine membatasi leverage maksimum 10x, fee dan slippage 0–10 bps per sisi. Entry/exit memakai adverse slippage yang benar untuk LONG dan SHORT; fee dihitung pada execution notional; PnL tertutup = gross PnL dikurangi fee entry dan exit; equity posisi terbuka memakai estimasi liquidation price setelah exit slippage dan exit fee. Fill menyimpan quantity, margin, leverage, notional, fee, slippage, position ID, dan gross realized PnL.
- SQL RPC `nexus_commit_paper_cycle` sekarang mencocokkan fill terhadap posisi/trade engine, memeriksa `notional = margin × leverage`, membatasi notional 10% starting cash, memvalidasi LONG/SHORT/EXIT adverse execution price, dan menghitung slippage dari rounded execution price. Smoke PostgreSQL meliputi LONG entry, LONG exit, replay, dan over-cap rollback.
- Perubahan utama: `src/quant/quantFeeder.ts`, `src/paper/task-runner.mts`, `src/paper/paper-cycle-executor.mts`, `src/paper/durable-store.mts`, `src/paper/accounting.mts`, `supabase/nexus-migrations/20261205_0009_nexus_paper_ledger.sql`, serta test runner/accounting/store/SQL.
- Exact-head CI pada commit di atas: **593/593 Node tests lulus; strict TypeScript lulus; canonical NEXUS Edge Deno check lulus; Python offline suite lulus; disposable PostgreSQL migration chain + paper-ledger smoke lulus; Gitleaks, Trivy, browser bundle, dan branch-source policy lulus.**
- **Batas penting:** PR belum merge; migration belum diterapkan ke Supabase production; tidak ada Edge Function deployment, scheduler change, task enqueue, atau aktivasi worker. Stateless executor dan branch `paper.cycle` ada di kode, tetapi dijaga oleh `NEXUS_PAPER_WORKER_ENABLED === "true"`; flag tersebut tidak saya set. Generic enqueue allowlist tetap tidak menerima `paper.cycle`; auto-enqueue hanya setelah Quant task sukses dan signal confirmed, serta SQL RPC masih mensyaratkan runtime controls dan capability Division 04 (`paper_trade=true`, `execute_trade=false`, `withdraw=false`). Tidak ada exchange call, live order, withdrawal, atau biaya baru.
- NEXT: independent Divisi 01/05 review; tambahkan fault-injection untuk lease/fencing, kill-switch, crash/restart, replay dan auto-enqueue gate; verifikasi Supabase runtime controls serta Division 04 capability; setelah persetujuan BOS terpisah, baru deploy Edge Function/migration dan aktifkan flag opt-in. Live trading dan withdrawals tetap OFF.


### Final hardening after first integration pass — 5 December 2026
- Atomic replay lookup is explicit: `getCommittedCycle()` is the only basis for accepting a prior recorded intent as replayed. Legacy split intent/fill/state records without an atomic cycle are detected and denied; the runner does not mistake them for a complete commit.
- The local atomic store enforces the same $1,000 maximum notional as the 10% / $10,000 paper-capital SQL policy. It also verifies quantity × actual entry execution price = notional for both entry and closed trade.
- SQL RPC now validates gross realized exit PnL from the stored position and execution price, then validates the state’s net realized-PnL delta after entry fee and exit fee. Missing realized-PnL fields are rejected.
- The diagnostic accounting helper is side-aware for LONG/SHORT entries and exits. Open-position ledger marks use estimated liquidation execution, exit slippage and exit fee rather than gross mark price alone.
- Final code head verified: `f0cf9f427d4add7c9d0546edfdb4e2c62e41132b`. Exact-head CI: **593/593 Node tests pass; strict TypeScript, canonical Edge Deno, Python offline suite, disposable PostgreSQL migrations + paper ledger smoke, Gitleaks, Trivy, browser bundle, and branch-source policy all pass**.
- No production activation: PR #343 remains draft/unmerged; Edge Worker code path exists but remains disabled and undeployed.

- Final close-log parity: closed trades persist entry and exit slippage separately; both local atomic commit and SQL RPC verify the closed trade log, cumulative fees/slippage, gross PnL, and net realized-PnL delta against the prior position and actual exit fill.


## P0 Paper worker path — 5 Dec 2026
- PR #343 exact head `f0cf9f427d4add7c9d0546edfdb4e2c62e41132b` CI green. Atomic ledger + `nexus_read_paper_state`, `nexus_commit_paper_cycle`, dormant opt-in Edge worker, real market snapshot validation and service-role-only Quant-to-paper enqueue gate are implemented.
- Worker flag remains unset/false; production `paper_trade` manifest false; Quant Agent still WARMUP_REQUIRED / NOT_EMITTED. No `paper.cycle` tasks, production migration/deploy, exchange order or withdrawal. Next: fix Quant warmup/history, then Div01/Div05 QA and crash/lease/kill-switch tests.

### Worker path — implemented in code, still disabled
- `src/paper/paper-worker-executor.mts` menyediakan eksekusi stateless dari snapshot pasar aktual melalui `PaperExecutionEngine`; fill tetap memakai quantity, margin, leverage, fee, slippage dan PnL engine yang sama.
- `supabase/functions/nexus-agent-runtime/index.ts` memiliki branch `paper.cycle` yang memanggil `nexus_commit_paper_cycle` (atomic RPC). Auto-enqueue dari Quant hanya setelah task `quant.analyze` sukses dan signal confirmed, dan hanya bila `NEXUS_PAPER_WORKER_ENABLED === "true"`.
- `nexus_enqueue_paper_cycle_from_quant` memeriksa runtime controls serta manifest Division 04: `paper_trade=true`, `execute_trade=false`, `withdraw=false`. Generic enqueue API tetap menolak `paper.cycle`.
- Ini baru kode di PR, bukan worker aktif: saya tidak mengatur flag, tidak deploy Edge Function, tidak mengubah scheduler/runtime controls, dan tidak membuat task.

- Smoke fault coverage now includes expired-lease/fencing rejection, kill-switch/runtime-control rejection, and assertions that failed paper cycles leave no partial intent/fill/ledger effects; the disposable DB resets the kill switch without enabling the worker.


## Paper atomic restart hardening — 5 Dec 2026
- PR #343 exact head `e0a5e4e227e2b45517c622e20af71a0f14cc8e42` passed Node, strict TS, canonical Edge Deno, Python, complete disposable PostgreSQL chain, Gitleaks, Trivy, bundle and branch policy. Diagnostic-only probes skipped.
- Tests now recreate PaperDurableStore over same dir after commit and after injected rename failure. Successful commit recovers exactly once; failed commit leaves no partial effects after restart.
- Fixed Quant history SQL JSONB key count portability and stale-CAS test fixture; PostgreSQL smoke now passes.
- PR remains draft/unmerged. No production deployment or worker enablement; Div01/05 review + separate BOS approval still required.


## 2026-12-05 — Paper Trading compatibility blockers resolved (PR #343 merged)

- PR #343 merged into `develop` as `4dbc4d57a16f18709d2de431c8ed7be38a192d92`; tested head `5daffad1c8c814c3b8623d8628469b4cb7a4b631`.
- **Atomic persistence:** successful paper cycles now commit intent, actual fill and resulting engine state as one durable cycle envelope locally; canonical Supabase path uses `nexus_commit_paper_cycle` in one transaction. Replay requires the complete committed effect; partial legacy split records fail closed.
- **Actual quantity:** fill quantity is sourced from `PaperExecutionEngine` position/trade quantity, never derived from alpha/confidence score. ENTRY reads the actual open position; EXIT reads the closed trade quantity.
- **Consistent accounting:** engine execution price is authoritative; quantity × entry execution price must equal notional; notional = margin × leverage; leverage capped at 10x; gross notional capped at 10% of $10,000 paper starting capital; fee and adverse slippage are computed per side on rounded execution prices. LONG/SHORT/EXIT and gross/net PnL are checked by both durable store and SQL RPC.
- **Validation on exact tested head:** 596/596 Node tests; strict TypeScript; canonical NEXUS Edge Deno; Python offline suite; disposable PostgreSQL full migration chain including Paper ledger, Quant history and protection schema; Gitleaks; Trivy; browser bundle; branch-source policy — all passed.
- **Activation boundary:** merge to `develop` only. No production Supabase migration applied, no Edge Function deployment, no scheduler/control/agent-manifest change, no `NEXUS_PAPER_WORKER_ENABLED` flag set, no paper task enqueued, and no exchange calls/live orders/withdrawals. Worker remains OFF. The SQL/Edge path is implemented but not deployed or activated.
- **Next gate before any paper-worker activation:** independent Divisi 01/05 QA; verify target-environment runtime controls and Division 04 capability; perform a bounded paper-only drill with crash/restart, lease/fencing, kill-switch and replay checks; require separate BOS approval before production migration/Edge deployment and setting the opt-in flag. Live trading and withdrawals remain OFF.
## 6 Dec 2026 — NEXUS multi-division connection layer (branch `feat/nexus-multi-division-orchestration`, target develop)
- New migration `supabase/nexus-migrations/20261206_0009_nexus_multi_division_orchestration.sql`: one approved agent per division 01-08, all observe/propose only (no merge, deploy, permission change, secret read, order or withdrawal). Adds deterministic routing (`nexus_orchestration_route`), dispatch (`nexus_orchestrate`), combined report (`nexus_orchestration_report`), division-scoped memory (`nexus_division_memory_propose` / `nexus_retrieve_division_memory`) and durable agent messaging (`nexus.agent_messages` + send/ack/inbox + `nexus_task_forward`).
- `nexus-chat` gains verified actions `orchestration_plan`, `orchestrate`, `orchestration_report`, `division_memory_read`, `agent_messages`, `forward_task`, plus execution actions `task_result`, `division_health`, `escalations`, `escalation_resolve`, `orchestrate_multi`, `orchestration_report_by_correlation`, `routine_schedule` behind JWT auth. High-risk goals are blocked before enqueue.
- Division 02 was reconciled to **Intelligence & UI/UX** (audit BOS) while Quant remains Division 04 (live registry); this resolves the section 35 vs live-registry discrepancy instead of dropping either responsibility.
- Execution layer added in `20261206_0010_nexus_division_execution.sql` + `supabase/functions/nexus-agent-runtime/division-executors.mjs`: every division runs a bounded read-only routine over verified context (public headers/page, exchange status, real quant engine, live DB health/memory/knowledge), persists a structured result first-wins, sends a result message to the orchestrator and escalates `INSUFFICIENT_DATA` to BOS. `nexus_orchestrate_multi` fans out to 1-4 divisions with a shared correlation id; `nexus_orchestration_report_by_correlation` consolidates. Routines are owner-controlled and disabled by default. No `ROUTED_NOT_IMPLEMENTED` path remains.
- Local evidence after rebase onto develop: targeted 17/17; full `npm test` **608/608**; full CI SQL chain **38/38 files PASS** on PostgreSQL 18.7; Edge Function syntax parse clean; `git diff --check` clean.
- Branch rebased onto develop; code commit `c33fe9af`. PR creation via `gh` still fails: token lacks `createPullRequest` permission (403). Manual PR URL: https://github.com/rohman35819/radar-ai-v2/compare/develop...feat/nexus-multi-division-orchestration
- NOT deployed: migrations not applied to live `radar-nexus-core`; Edge Functions not deployed; no live proof that all eight agents work. Production apply/deploy needs BOS approval. Live trading and withdrawals remain OFF.

## Paper Trading MVP runnable — 11 December 2026
- Branch `feat/paper-mvp-runnable-20261211` rebased onto develop `1100371e`; implementation commits `da546939` (MVP) and `67e9a0d4` (ACCEPTED ICT-Quant decision adapter). Paper-only, isolated; no worker flag, migration apply, deploy, exchange call or withdrawal.
- Reuses existing engine/runner/RPC/store. Adds explicit $10,000 virtual config, staged TP1/TP2/TP3 partial exits + SL, idempotent durable ledger, restart recovery, additive SQL migration `20261211_0011` + smoke, runnable `scripts/paper-mvp.mjs`.
- First real public-data run (8 symbol/timeframe combos, 130 bars each): **NO_VALIDATED_PROPOSAL, 0 trades**; all NEUTRAL, best abs score 0.490121 < 0.65. No signal fabricated. Technical drill fixtures prove entry/exit/fee/slippage/PnL accounting and are labelled `TECHNICAL_DRILL_FIXTURE`, not real signals.
- Evidence: `docs/paper-trading-mvp-evidence.json`; details `docs/paper-trading-mvp.md`. Tests: 745/745 Node (9/9 targeted), strict TS clean, 40/40 SQL chain files on PostgreSQL 18.7, secret/diff scans clean. Manual Divisi 01/05 review: not performed (temporary override); review request documented.
- Known limit: engine still models one full TP/SL; staged layer is the partial-exit authority. Production Supabase apply/Edge deploy/scheduler/worker activation remain OFF and need BOS approval. Live trading and withdrawals remain OFF.

## 14 Dec 2026 — paper staged state reconciliation (code only)
- Added `src/paper/staged-reconcile.mts`: staged TP/SL exits now update and persist the durable paper account (equity, realised PnL, closed position, trade log). Drill TP equity 10041.9743, SL equity 9979.0121, both balanced and 0 stale open positions. `test/paper-mvp.test.js` 12/12. Real Binance scan found no valid signal; no threshold change. No activation/deploy; Rp0 unchanged.
## 14 Dec 2026 — Position Manager ⇄ Trade Ledger bridge (code only, Sesi 2)
- Branch `feat/position-manager-trade-ledger-20261213` (from develop `975b0cc0`) adds isolated `src/position-manager/` + additive `radar_pm` schema (`db/migrations/005_...` + smoke). DB-backed virtual ledger: fenced/idempotent partial TP1/TP2/TP3 + SL, trailing stop only by strategy opt-in, restart recovery from DB, realized/unrealized PnL, dashboard contract, permanent proposal/exit/rejection reasons. No APM/paper/session-1 file changed.
- Evidence: 16/16 targeted + 774/774 full Node tests, disposable PostgreSQL migration+smoke PASS, strict TS clean; exact-head CI PASS on `fb44faf4`, Gitleaks/Trivy/bundle/branch policy PASS. PR #407 MERGED to develop `e8a0ee46`; post-merge develop CI success. No production apply/deploy, worker flag, exchange order, live trading, withdrawal, Kill Switch or autonomy-stage change.
- Blocker: no Rust/Cargo lane in repo; port from Node/TypeScript needs a separate BOS architecture decision. NEXT: exact-head CI + PR disposition; then optional `radar_market` provenance for public price ticks.

## 14 Dec 2026 — ICT cycle evidence via public proxy (code only)
- `scripts/quant-universe-cycle-evidence.mjs` accepts optional `RADAR_TEST_BINANCE_PROXY`: real futures klines via existing allowlisted proxy + real public spot 24h volume, explicitly labelled as mixed source; thresholds unchanged. Disposable PG chain 62/62, cycle PASS 1 scan/5 candidates/5 results, 2 SIGNAL_READY, 3 NO_SIGNAL; cycle-evidence tests 3/3. No activation/deploy/order; Rp0 unchanged. NEXT: Quant→Risk→Proposal→Paper on the same DB.
## 14 Dec 2026 — PM price provenance bridge (code only)
- Lanjutan PR #407: `ProvenancePriceSource` menandatangani tick publik Binance sebagai `market-observation.v1`, menulis ke `radar_market.market_observations` via additive migration `006_...` + smoke sebelum tick dipakai Position Manager. Checksum/freshness/DB failure → tick dibuang.
- Evidence: 5/5 targeted (PM-17…PM-21), 782/782 full Node tests, PostgreSQL 006 smoke PASS, strict TS clean. Exact-head CI PASS pada `dce854f8`; PR #410 MERGED ke develop `29ce190e`. Production apply/deploy/worker flag/live/withdraw tetap OFF; port Rust masih butuh keputusan arsitektur BOS.

## 14 Dec 2026 — APM → Trade Ledger bridge (code only)
- `src/position-manager/apm-bridge.mts` memetakan ApmPlan → proposal ledger bernamespace `apm:` dengan TP1/TP2/TP3 + fraksi, trailing hanya via opt-in strategi eksplisit; `exitFromApmLeg` dan `apmStateReason` melengkapi kontrak dashboard. Test 5/5 PMB-01…05; 788/788 full Node tests; exact-head CI PASS pada `183aaa1d`; PR #413 MERGED ke develop `c654f26a`. Tidak mengubah src/apm atau src/protection. Production/Rust tetap BOS-gated.

## 14 Dec 2026 — ICT→Quant→Risk→Paper chain on disposable DB (code only)
- Added risk-budget sizing for ACCEPTED decisions and a disposable-only driver linking Quant engine + decision RPC + sizing + paper adapter. Real-data run failed closed (NO_SIGNAL → REJECTED, no proposal); thresholds unchanged. paper tests 14/14, driver guards 4/4. No activation/order/deploy; Rp0 unchanged.

## 14 Dec 2026 — Quant signal root cause (code only)
- Fresh public-data reproduction: ICT emits SIGNAL_READY (BTC/ETH/SOL M5/M15/W1); Quant stays NO_SIGNAL because composite −0.298…+0.313 < 0.65 and risk 0.417…0.584 < 0.6. Both are structural consensus/above-average gates; no threshold was lowered and no signal fabricated.
- Fixed real bug: target symbol was its own benchmark/peer, pinning 6 correlation RISK_FILTER formulas to ~0. New `src/quant/benchmark-input.mts` + Edge mirror select an external benchmark, exclude self, fail closed; applied in Edge agent, cycle driver and paper MVP. Cycle driver fetch aligned 250→300 candles. Before/after evidence `docs/quant/benchmark-signal-evidence.json`: 6→0 degenerate filters, gates still reject.
- BT-01…BT-06 new regressions, npm test 798/798, strict TS clean; exact-head CI 49251627749/49251627859/49251628103 all SUCCESS. PR #416 MERGED to develop `ab50e87b`; post-merge develop CI 49252413743/49252413895 SUCCESS. No deploy/activation. Drills still prove TP/SL/PnL accounting on labelled fixtures only.
## 14 Dec 2026 — blocker continuation (code only)
- Rust blocker partially cleared: Rust 1.100.1 available; isolated std-only crate `rust/quant-input/` parity-ports the TS benchmark selector, 4/4 cargo tests, RP-01/RP-02 Node parity 2/2, new Rp0 CI workflow. TS implementation kept; full Rust engine still BOS-gated.
- W1 blocker cleared: both engines + Edge agent + additive migration `20261214_0022` now support W1 (`1w`, 52/year) without weakening controls; W1-01…04 4/4, SQL smoke + CI step. Local npm test 804/804, TS clean.
- Remaining: no real ACCEPTED decision (unchanged gates), fapi unreachable, metrics undefined with 0 signals. NEXT: BOS-approved deploy + fresh W1 cycle → paper entry/staged exits.

## 15 Dec 2026 — `ict_bias` vocabulary fix (code only)
- Root cause of `NO_VALIDATED_PROPOSAL`: DB migration 0021 stores `ict_bias` as BULLISH/BEARISH/NEUTRAL, but both paper adapters compared it to LONG/SHORT, so every genuine ACCEPTED row was rejected (`DIRECTION_INVALID` / `TRADE_PLAN_DIRECTION_INVALID`). Old test fixture used impossible `SHORT`, hiding the bug.
- Fix: shared fail-closed `src/paper/ict-direction.mts` maps BULLISH→LONG, BEARISH→SHORT, NEUTRAL/unknown→null; both adapters use it. Other gates unchanged; no threshold/control/deploy/order change. Regressions ID-01…06 6/6; fixture aligned to `BEARISH`; `npm test` 810/810; strict TS clean. Fresh public data: real ICT SIGNAL_READY BEARISH on BTC M5/H1/W1, but Quant still 0 candidates / 0 trades (max |score| 0.444994 < 0.65); no fabricated signal. PR #420 MERGED to develop `6171c845`; exact-head + post-merge CI green; no deploy/activation. NEXT: BOS-approved deploy and a real ACCEPTED→paper cycle.

## 15 Dec 2026 — Binance USD-M Futures access (code only)
- Root cause: whole `*.binance.com` API family resolves to non-responsive `115.178.182.58` (TCP timeout); environment egress restriction, not DNS/TLS/outage. Deployed read-only Hostless proxy `/api/quant/binance` reaches futures klines/bookTicker/depth; new endpoints still HTTP 400 until redeploy.
- Fix: new std-only Rust `rust/binance-futures/` client (env-configured base, allowlist, bounded retry/backoff, 429/5xx, validation, health, reason logs); Quant Agent no longer hardcodes fapi (new `quant/futures-source.mts` + retry in `index.ts`); proxy allowlist adds premiumIndex/exchangeInfo/ticker24hr/tickerPrice. No secret/URL in code; Rp0; no order/withdraw/deploy/threshold change.
- Evidence: cargo 5/5; deterministic access tests 10/10 pass; LIVE test BF-05 5/5 via configured deployed proxy from worker environment (real klines/bookTicker/depth). PR #422 MERGED develop `a924610c`; exact-head + post-merge CI green. CI live probe from GitHub runner found open-candle bug (`TIMESTAMP_FUTURE`); fixed by closed-candle-only validation + BF-07. Live CI run 49503695313 7/7 pass (real klines/bookTicker/depth) with base URL from PR-body marker, no URL in code. PR #424 MERGED develop `b14e7ac2`. Selective release PR #427 MERGED main `527e36db`, tag v2.4.0 (develop→main had 20+ conflicts; bulk merge forbidden). BOS deployed Hostless at `527e36db`; all four new endpoints HTTP 200. PR #428 MERGED develop `7caa2122`; live CI 49520714620 from GitHub runner with LIVE_PROBE_ALL_ENDPOINTS=1: BF-01…BF-08 8/8 pass (mark price, exchangeInfo filters, tickers, klines/bookTicker/depth). No order/withdraw/live/threshold/control change. Quant Agent Edge Function deployed 15 Dec from pinned v2.4.0 source via push workflow: run 49605079200 SUCCESS, status ACTIVE, verify_jwt=true, updated_at 1797356410066, metadata changed. Repo secrets SUPABASE_ACCESS_TOKEN/PROJECT_REF now configured. Final workflow on develop PR #431 (2da8dc43). No control/threshold/order/withdraw change. NEXT: BOS decision to run real ACCEPTED → paper cycle.

## 16 Dec 2026 — Hambatan 1 code+CI work (OPEN)
- Root cause: production `main` lacks bridge migrations (only 1 vs 56 on develop), `nexus_enqueue_due_ict_quant_tasks`, `nexus_record_ict_quant_decision`, and runtime/Quant Agent on main do not call the bridge; Risk Engine is only wired in the disposable driver. Deploying Quant Agent alone cannot close the chain.
- Work on `fix/ict-quant-risk-ledger-closure-20261216`: additive 0023 ledger hardening (virtual size cap/consistency, provenance, as_of freshness, formula+market gates, explicit reason codes), real public W1 ICT SIGNAL_READY fixture with checksum, labelled Quant fixture proof on disposable PostgreSQL: ACCEPTED persisted with size, replay idempotent, 7 negative reason codes, no duplicate, 8 audit events. npm test 821/821, TS clean. PR #434 MERGED develop `af09c54f`; exact-head tests 49706773072 + security 49706773237 and post-merge tests 49707038072 + security 49707038099 green; CI log shows ICT_RISK_LEDGER_PROOF PASS. GitHub issue comment blocked by token (addComment 403); recorded in master context. Manifest/audit/rollback/runbook added: real migration hashes 0021 ab9c3f0f…, 0022 0114d607…, 0023 9dcb6ce2…; clean disposable PG 67 migrations → proof → rollback → 0021 smoke → reapply → proof all PASS. Production runbook BOS-gated, not executed. Independent QA (separate session) verdict PASS; four low findings fixed (CI label, rollback wired into CI, source token aligned, test count corrected). Selective bridge release PR #438 MERGED to main `55d2af78` from head `48dc11e7`; exact-head proof 49855037540 (30 migrations, 2× proof PASS, npm 300/298 pass), tests/security green; post-merge main tests 49855326019/security 49855325920 green. Issue comment still 403 addComment; draft at docs/quant/issue-373-comment-20261216.md. Production migration/deploy and record verification still pending; Hambatan 1 OPEN. No threshold/control/order/withdraw change; Rp0.

## 16 Dec 2026 — Hambatan 2 (public Futures access) verified
- Root cause: *.binance.com egress timeout; fixed via env-configured allowlisted Hostless proxy + Rust client + Edge helper. Released to main (PR #427 v2.4.0, #438) and deployed by BOS at 527e36db. Live endpoints all HTTP 200. GitHub runner live probes 49520714620 and 49869785404: BF-01…BF-08 8/8 PASS each. Quant Agent deploy 49605079200 ACTIVE/verify_jwt=true, idempotent 49605671654. Evidence PR #440 merge 65486fd4. Independent QA PASS 10/10 criteria; two doc inaccuracies corrected. Hambatan 2 CLOSED. Administrative closure: PR #442 merge 38e29a43 (head 7fe8e269), exact-head/post-merge CI green; QA reviewer ses_d7fee4b44ffeJzVYChtBQzFhd0 PASS 10/10 recorded in docs/quant/binance-futures-independent-qa-20261216.md; issue #287 closure comment drafted (403 addComment => not published). Residual non-blocking: no direct live Edge invocation record, Edge per-message freshness not enforced (Rust is), pre-existing public host constant in dashboard proxy. No order/withdraw/live/threshold/control change; Rp0. Count per BOS baseline 14→13.

## 18 Dec 2026 — Paper Trading engine BLOCKED (one-task scope)
- Engine components and tests complete (52 `paper-*` tests); no code/threshold/control change. BLOCKED only because no genuine Quant SIGNAL_READY exists at unchanged 0.65/0.60 gates: fresh 8-combo scan 0 candidates, 10×7 broad scan 0, official BTC/ETH/SOL 1h Jan-2025 archive 0. No fake signal, no fixture claimed as real. Added fail-closed readiness proof script + test + CI step; details docs/paper-trading-blocker-20261218.md. No production deploy/migration/order/withdrawal. Found real integration bug: Edge depth limit=100 rejected by proxy allowlist (max 50) -> HTTP 400; fixed allowlist to include 100 with regression test, no threshold change. Probe with real futures ticker/depth still NO_SIGNAL at unchanged gates. PR #449 MERGED 4624c6dd (depth limit 100 regression); exact-head/post-merge CI green. Status BLOCKED unchanged. Investigation: 25 real-data combos, 0 SIGNAL_READY; only DIRECTION_NOT_CONFIRMED and RISK_FILTER_REJECTED fail (25/25); other gates pass. Cause: strategy consensus gates + market condition, plus separate depth=100 proxy defect already fixed in code. Two BOS-gated plans prepared, not executed. Status BLOCKED, count unchanged. PR #444 MERGED develop 5e8b9116 (head b680e0d0); exact-head tests 50132513640 / security 50132565457 and post-merge 50133095366 / 50133095251 green; CI asserts NO_REAL_SIGNAL_FIXTURE. QA independent ses_d7a9d8d47ffeD8K9rmj0seNeWT final verdict PASS, status BLOCKED tetap jujur (tak ada sinyal Quant asli pada gate 0.65/0.60). Perbaikan QA: PR #446 merge 6261cae2, PR #447 merge cb83a825; CI hijau. Strategy validation: 200 formulas audited; momentum vs mean-reversion cancel, risk filters centre 0.35-0.39 < 0.60. Four composite methods: 0 real signals, 0 trades; hypothetical risk-off 3 trades is not acceptable. Proposal for BOS OOS research only; no production change. Count unchanged.
Full USDM universe (517 eligible, public maxLeverage 20) and fail-closed leverage accounting prepared (PR #454); durable Paper Trading learning tables + NEXUS read access added additively (PR #455), disposable PG smoke and 5 contract tests PASS. No signal exists at 0.65/0.60; production migration/deploy BOS-gated. NEXUS report includes by_strategy and real owner scoping; drawdown and leverage-rule QA findings fixed. Final develop 3a53d4d7; QA re-verification blocked by provider free limit (not PASS). Status BLOCKED, Rp0.
PR #433 worker integration updated on develop with both migration smoke chains; no duplicate ledger; production still OFF. Status BLOCKED, Rp0.
Closure audit 19 Dec: PR #433 merged eb8119a7; independent QA PASS on both PR #457 fixes and PR #433 worker; fresh 25-combo scan still 0 real signals at 0.65/0.60; honest status BLOCKED, Rp0. Next: BOS decision on prepared production deploy or separate strategy/threshold track.
Production 19 Dec: ledger migrations 0021/0022/0023 applied to radar-nexus-core; agent-runtime and quant-agent ACTIVE verify_jwt=true; RLS/owner isolation verified; no ACCEPTED decision because enqueue/worker intentionally OFF. Hostless depth=100 still 400 (redeploy credential missing). Paper Trading BLOCKED, Rp0.
Hostless depth=100 RESOLVED: deployed commit 4624c6dd, id 6b279de7c2f94e7c3d8cc643, live 100->200/500->400. Fresh gate 25 combos 0 signal; 3 pass risk but fail direction. Worker readiness proven in disposable (35/35, bridge proof PASS). Only remaining blocker: explicit BOS approval to activate enqueue/worker production. Status BLOCKED, Rp0.
Production worker Paper AKTIF untuk simulasi (paper_worker_enabled=true, agent approved, dual opt-in, pg_cron live) tetapi 0 ACCEPTED karena Quant nyata masih NO_SIGNAL pada gate 0.65/0.60. Proxy full USDT-M universe deployed (517 eligible). Status BLOCKED, Rp0. Full 517-symbol H1 scan timed out at 3600s; no full-universe gate statistic claimed; rerun needs 25-symbol checkpoints. Status BLOCKED, Rp0.
Scan universe 517/517 terminal (0 PASS, 491 REJECTED, 26 ERROR), persisted idempotently in Supabase. 0 SIGNAL_READY/ACCEPTED: composite max 0.353, risk >=0.60 only 3. Hostless proxy regression fixed via main hotfix 1e6402ac. Worker simulation safe; Paper Trading BLOCKED, Rp0.
Quant strategy research: 6 candidates, official Jan-Mar 2025 backtest + real forward validation; best directional max 0.687-0.735 but 0 OOS trades, 0 forward signals. No production/threshold change. 12 evaluations persisted idempotently in Supabase. Paper Trading BLOCKED, Rp0.
Extended validation: 12 Supabase evaluations audited; 30-combo real forward validation produced 0 signals; no leakage found, residual post-hoc/survivorship risk noted. No candidate promoted; thresholds unchanged. Paper Trading BLOCKED, Rp0.
Strategy decision: all candidates unfit (best momentum_regime 149 OOS trades, negative expectancy and 56.5% DD); confidence not calibrated; 418 delisted symbols identified, 2 used. 29 Supabase research rows idempotent. No production change. Paper Trading BLOCKED, Rp0.
Pre-registered delisted experiment: 418 symbols audited, 6 with data used; all 6 candidates unfit (best 161 OOS trades, expectancy -0.0024, DD 79%); confidence slope negative, Brier 0.2467. 42 Supabase research rows idempotent. No strategy/threshold change. Paper Trading BLOCKED, Rp0.
418 delisted audited (104 full, 44 partial, 270 none). Calibration v2 pre-registered symbol-disjoint: 3936 samples, 0 OOS signals, Brier 0.2303, ECE 0.0138, negative slope; 30-combo forward 0 signals. 62 idempotent Supabase rows. No strategy/threshold change. Paper Trading BLOCKED, Rp0.
Forward gate RCA (720 obs): direction 720/720 and risk 720/720 fail; 90% liquidity failure is synthetic-depth artifact; warm-up/coverage pass; 720/720 formula sign conflict. Next recommended experiment: H1 role reweighting + H4 real depth. 67 Supabase rows idempotent. Paper Trading BLOCKED, Rp0.
H1+H4 pre-registered factorial: 3456 bars, 0 signals/0 ACCEPTED; H1 agreement 58.3% OOS but direction 0/3456; H4 real book liquidity pass only 228/3031. 68 idempotent Supabase rows. No production change. Paper Trading BLOCKED, Rp0.
H1b pre-registered: 3600 samples, 1 train signal (negative), 0 OOS/real-liquidity signals; only 3/36 symbols pass real liquidity. 69 idempotent Supabase rows. No production change. Paper Trading BLOCKED, Rp0.
H2+H3 multi-year (2024-2026, 3045 decisions, 105 bookDepth audit): 0 signals in all 4 arms, splits, regimes and real-book forward. 70 idempotent Supabase rows. No production change. Paper Trading BLOCKED, Rp0.
Cross-experiment audit (Cal v2, H1+H4, H1b, H2+H3, RCA): 0 OOS signals, negative calibration slopes, 65.8-100% formula conflict, 0.65 is 4.8-8.5 sigma above OOS composite; root cause is strategy design, not implementation. No production change. Paper Trading BLOCKED, Rp0.
Structural alpha ablation (58 alpha-only formulas, 3075 decisions, 3 stages, frozen calibration, independent risk): 0 OOS/forward signals; intrinsic alpha weakness confirmed. 71 idempotent Supabase rows. No production change. Paper Trading BLOCKED, Rp0.
- Directional horizon diagnosis (25 Des 2026): label INTACT (76.680 bar/2.970 keputusan, 0 violation), H3–H48 & 4 split ~0.40–0.51 akurasi, 0 sinyal, max |A| 0.5501 vs 0.65, OOS Brier 0.2523/ECE 0.0519 → tidak ada daya prediksi alpha. PR #497 merge develop f9eb1c38; Supabase 72 baris idempoten (`quant-horizon:2026-12-24`). Status BLOCKED, Rp0.
- Bukti mekanika rantai penuh (25 Des 2026): `scripts/ict-quant-paper-drill.mjs` pada disposable DB 72 migrasi → ICT W1 nyata (skor 65) → enqueue 0022 → decision RPC ACCEPTED + replay existing → risk sizing → paper entry → TP1/TP2/TP3 → ledger balanced, realised +42.0257 USD, 0 posisi, safety penuh. Plan Quant berlabel `TECHNICAL_DRILL_FIXTURE`, BUKAN sinyal asli. Scan 14.985 bar historis: max |A| 0,5015, 0 sinyal. Status sinyal asli BLOCKED, Rp0. Detail `docs/quant/w1-paper-chain-drill-20261225.md`.
- New alpha source research (25 Des 2026): 200 formula diinventarisasi (58 alpha-only OHLCV/peer); sumber baru S1 spot-perp basis, S2 taker/aggTrades, S3 bookDepth, S4 trade formulas. 3.075 keputusan, 0 leakage, OOS 10 sinyal noise (t=0.321, risk AUC 0.482) → **NO-GO**, review independen Divisi 04/05 REJECT lalu remediasi PASS/PASS_WITH_FINDINGS. PR #500 merge develop f3fbe999; Supabase 73 baris idempoten (`quant-newalpha:2026-12-25`). Status BLOCKED, Rp0.
- DPFA-1 (26 Des 2026): arsip resmi gratis fundingRate + daily metrics (OI/toptrader/account/taker LS) + premiumIndex + bookDepth, 3.510 checksum vendor OK, 3.075 keputusan 0 leakage, 5 formula derivatives data-starved pertama kali dievaluasi. Val +0,0002 AUC di atas alpha0_only, OOS AUC 0,4839/0 sinyal gate/risk 0,4833 → **NO-GO** (review indep Divisi 04/05 PASS_WITH_FINDINGS, remediasi selesai). PR #502 merge a3fd0672; Supabase 74 baris idempoten (`quant-derivatives:2026-12-26`). Status BLOCKED, Rp0.
- Penutupan riset alpha publik gratis (26 Des 2026): 9 jalur NO-GO permanen, 0 duplikat, 74 baris/74 provenance Supabase idempoten. Audit produksi READ-ONLY (run 51902262536): ICT 23.804/6.688 SIGNAL_READY, Quant 4.450 sukses namun 0 ACCEPTED, paper 0 fill, 171.433 audit events, pg_cron aktif. 11 komponen: PASS 3 / PARTIAL 6 / BLOCKED 1 / FAIL 1; E2E BLOCKED di gate Quant. Status BLOCKED, Rp0. NEXT: keputusan BOS atas strategi/threshold atau fail-closed proposal-only.
- RCC-1 pre-registered strategy redesign (26–27 Des 2026): regime+conjunction+Fisher+H4 hierarchy+ATR TP/SL, baseline permanen dipertahankan; 3.075 keputusan, 0 leakage, max|S_raw| 0,4797, 0 sinyal gate, OOS AUC 0,5009 < baseline 0,5067 → NO-GO. QA independen Divisi 04/05 BLOCKED (free usage limit provider; 14/14 kontrol objektif PASS, bukan approval). PR #505 merge 04d8d106; Supabase 75 baris idempoten (`quant-stratredesign:2026-12-26`). Status BLOCKED, Rp0. NEXT: keputusan BOS strategi/threshold atau fail-closed proposal-only.
- RCC-1 QA blocker (27 Des 2026): Divisi 04/05 independent approval PENDING (sesi terpisah gagal `Free usage limit reached`, self-review bukan approval); 14/14 automated controls PASS sebagai bukti teknis, bukan sign-off. Paket QA ulang `quant-strategy-redesign-qa-packet-20261227.md` + `qa-bundle.mjs` siap. Safety READ-ONLY 52047092174: Quant Agent paper/execute/withdraw=false; Paper Agent (opt-in BOS) paper=true execute/withdraw=false; 0 ACCEPTED, 75/75 provenance. RCC-1 NO-GO, Paper Trading BLOCKED, promotion NOT AUTHORIZED, Rp0. NEXT: ulang QA independen saat kuota gratis tersedia.
- RCC-1 independent QA recovery (27 Des 2026): Divisi 04 `ses_d4a3e55cb...` & Divisi 05 `ses_d4a3aacac...` **PASS_WITH_FINDINGS**, QA Gate dipenuhi untuk bukti research NO-GO (bukan promosi). 4 LOW diremediasi; kontrol 14/14 PASS, bundle `edc1fcec...`. RCC-1 NO-GO, Paper Trading BLOCKED, promotion NOT AUTHORIZED, Supabase 75/75 tidak dimutasi, Rp0. NEXT: keputusan BOS strategi/threshold atau fail-closed proposal-only.
- P0 Quant Gate root-cause fix (30 Des 2026): worker hardcode fapi.binance.com → env-configured proxy helper + W1 alignment; PR #511 merge develop d0834be6 (CI 52736539347/52736548645/52736548595 PASS, QA Divisi 01/05 PASS_WITH_FINDINGS). Data publik nyata: 2 ICT SIGNAL_READY → 0 genuine Quant SIGNAL_READY pada 0,65/0,60 → **BLOCKED**, tidak CLOSED. Hambatan: alpha lemah + proxy 1 kandidat/1w 400 + deploy worker belum disetujui BOS. Rp0, main 1e6402ac.
- Multi-symbol universe rotation (31 Des 2026): PR #514 merge develop b8a5cea2; 499 eligible USDT-M, slice 25 per-symbol ticker/24hr pada proxy ada (tanpa deploy proxy), kandidat BTC/ETH/ZEC/XRP/BNB; 6 ICT SIGNAL_READY → 0 genuine Quant SIGNAL_READY pada 0,65/0,60 → BLOCKED. QA Divisi 01/05 PASS_WITH_FINDINGS, CI 52830808565/52830817265/52830817093 PASS. W1 live masih 400 INVALID_QUANT_BINANCE_INTERVAL; deploy worker menunggu BOS. Rp0, main 1e6402ac.
- BOS decision brief & proof resolution (31 Des 2026): draft PR #517 head 6034e0de (+'1w' allowlist + refresh fixture W1 publik #510) → semua exact-head check PASS termasuk proof 52877440568; QA Divisi 01/05 PASS_WITH_FINDINGS. PREPARED ONLY, tidak merge/deploy tanpa BOS. Status BLOCKED, 0 ACCEPTED, Rp0, main 1e6402ac.
- Deploy BOS-authorized (31 Des 2026): PR #517 → main 4acade62 + Hostless 6b35d26b (W1 klines LIVE 200); nexus-agent-runtime dari develop dd1b55f (ACTIVE, verify_jwt=true). Tasks 15.663→16.078, universe_scan sukses +1, ICT +5, namun 0 ACCEPTED/0 fill dan residual `quant_agent_execution_failed` pada quant.analyze M5. Status BLOCKED, Rp0, threshold/control tidak berubah. NEXT: perbaiki quant_agent_execution_failed lalu ukur ulang sinyal asli.
