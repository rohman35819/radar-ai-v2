# RADAR AI Shared Project Memory

> Compact, curated cross-agent handoff; not a chat archive. Last verified: 5 December 2026.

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


## Protection Engine / Issue #280 — 4 December 2026
- PR #279 head `5efa561daab0bf710d03ed3cc999253cdd28b2d7`: security hardening, SQL atomic durable store + leased fenced worker, Binance Algo Order API trailing/CONDITIONAL support, testnet drill harness; additive migration 004 applies only to disposable PostgreSQL in CI. Full evidence: `docs/protection-engine-v2-handoff.md` §7 and master context §232.
- Verified locally: protection tests 37/37; full npm test 483/483; strict TypeScript clean; diff check clean; no committed secrets. Manual divisional review: not performed (temporary override); written Divisi 01/05 sign-offs still OPEN.
- Issue #280 gate status: items 1, 2, 4, 5, 6 automated; item 3 (real testnet drill) credential-gated and NOT executed. Run `RADAR_TESTNET_DRILL=1 node scripts/protection-testnet-drill.mjs --armed` only with ephemeral server-side testnet credentials. Live trading/withdrawals/paid resources and production deploy remain OFF.
- PR #279 merged to develop as `dea33d4233df17e9e66fedb4ae6066db8809ffba` from clean exact head `d9e5c4b0f77bdb6c47bfda31e4c033d73688bf8d`; CI green on that SHA: test 497/497, browser bundle, branch policy, Gitleaks, Trivy. `main` unchanged at `b2e8bb9ce2334c454bf89dff9e7b346389dafac4`.
- NEXT: complete testnet drill and obtain written Divisi 01/05 sign-offs plus BOS approval before live execution; continue APM on the verified develop baseline. No main release/deployment or live trading is authorized.


## Quant status — Batch39, 4 Dec 2026
- PR #278 / branch feat/quant-formula-batch39 adds monte_carlo_path_risk_filter: 2,048 deterministic seeded Gaussian paths, 24-bar horizon, p95 maximum peak-to-trough drawdown. This is path-dependent risk, not one-period VaR or a calibrated account limit; no fees/funding/slippage/liquidity/jump/volatility clustering.
- Registry target 184 (20 core +164 batch); exact catalogue coverage 160/228, 68 remain; four helpers outside catalogue. Public BTC/ETH M5 report on source head 56fbb9b shows 184 registered /136 active; Batch39 active on that fixture only.
- PR #278 branch was synchronized with develop via merge commit 418cd2992ca3a68fbe760f6b751e2debe88a7258; exact synchronized-head CI pending. Do not merge before all required checks pass.
- Antithetic Variates and Sobol remain pending; do not count them as implemented by plain seeded Monte Carlo path simulation. Production main/Hostless, live orders/withdrawals and paid resources remain OFF/unverified.


## Quant Trading status — Batch40, 4 Dec 2026
- PR #282 merged to develop as ee554123bd755636aad7b4db4b68ecdd10e4e52a. Exact head 66eb643a1875d86a559507053c208793c3b7391e passed 453/453 Node tests, strict TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle.
- Batch40 added antithetic_variates_drawdown_risk_filter: 1,024 Z/-Z pairs, 24-bar paths, expected maximum drawdown; only returns when sample paired-payoff covariance is negative, the empirical variance-reduction condition. Research-only.
- Coverage 161/228, 67 remain; registry 185 (20 core +165 batch), four helpers outside catalogue. Public BTC/ETH M5 report: 185 registered /137 active; Batch39 raw 0.2543125513, Batch40 raw 0.6060726666 on this sample only.
- Bundle 174,866 bytes, cache quant-live.js?v=20261204-b40. Sobol remains pending; no Batch39/40 claim covers Sobol.
- Production main/Hostless unchanged/unverified. Live orders/withdrawals and paid resources OFF.


## Quant Trading status — Batch41 Sobol, 4 Dec 2026
- Added sobol_qmc_expected_drawdown_risk_filter in PR #284: Joe-Kuo 24D new-joe-kuo-6.21201, 32-bit direction numbers, Gray-code, deterministic per-dim digital XOR shift, 2,048 samples for 24-bar path, Acklam inverse normal, expected maximum drawdown. No repeated dimensions/Halton proxy.
- Tests cover canonical 2D points, 24D stratification, smooth 24D QMC variance comparison vs pseudo-random MC, inverse-normal, deterministic output and fail-closed guards.
- Coverage 162/228, 66 remain; registry 186 (20 core +166 batch), four helpers outside catalogue. Public BTC/ETH M5 report: 186 registered /138 active; Batch41 raw 0.6098334706 on this fixture only.
- Exact source-head checks passed on c9a19d0; CI-generated report commit 885917ae has action_required runs; latest branch after docs updates needs full exact-head validation before merge.
- Live orders/withdrawals and paid services OFF; production main/Hostless unchanged/unverified.

## 4 Dec 2026 — NEXUS Quant Agent bridge (production verified)
- PR #294 merged: `f8546a1cfd5969dd2f5d911d16dc00129cb189e8`. Supabase migration `nexus_quant_agent_dispatch_20261204` applied.
- Edge Functions ACTIVE: Quant Agent v1, Agent Runtime v16, NEXUS Chat v24; scheduler v14; Cron every minute.
- Quant Agent Division 04 approved, public market + engine only. Signal proposal, paper trade, private account, execution and withdrawal all disabled.
- Runtime Stage 1 proposal-only; Rp0 budget, concurrency 1, kill switch off.
- Production task `5a425a93-1535-4da1-a6a0-95bb9bc5841b` BTCUSDT/H1 succeeded via queue → worker → Quant engine. 186 registered, 134 evaluated, 52 unavailable; `WARMUP_REQUIRED`, no signal/order.
- Authenticated BOS Chat dispatch still needs one UI session check. Hostless not verified.
- Next: persist formula history, integrate paper simulator/risk gates, then testnet order/fill reconciliation. Live orders and withdrawals remain OFF.

## Quant Trading status — Batch42 pair SIZING, 5 Dec 2026
- Branch `feat/quant-formula-batch42` adds `total_least_squares_hedge_ratio_sizing` (TLS on aligned log prices) and `rolling_beta_hedge_ratio_sizing` (60-return OLS beta), both SIZING-only, non-directional and fail-closed. Targets `develop`, not `main`.
- Registry 188; exact catalogue coverage 164/228, 64 remain; four helpers outside catalogue. Public BTC/ETH M5 report 188 registered /138 active; both new formulas unavailable on that two-asset sample.
- Local evidence on the working head: Batch42 tests 5/5, full `npm test` 543/543, strict TypeScript clean, browser bundle and public report regenerated, diff/secret check clean. Remote CI on the pushed exact head still pending before merge.
- Live trading/withdrawals/paid services and production deployment remain OFF/unverified.

## Persistent paper state — 5 Dec 2026
- Branch `feat/paper-durable-state-p0` adds `src/paper/durable-store.mts` (atomic state save/load, paused+kill-switch default ON, first-wins intent idempotency, append-only audit) and `PaperExecutionEngine.hydrate()` for validated restart recovery. Targets `develop`; no main/LIVE/order change.
- Local evidence: paper store tests 6/6, full `npm test` 549/549, strict TypeScript clean.
- Still OPEN: task-queue paper cycle dispatch, per-order risk gate, fee/slippage on ledger, reconciliation against an exchange-style fill view, and credential-gated Testnet drill. Do not describe automated paper trading as complete.

## Paper task runner — 5 Dec 2026
- Branch `feat/paper-task-runner-p0` adds `src/paper/task-runner.mts`: claim → admission → lease/fencing → risk gate → first-wins intent → durable state save → audit; replay-safe and fail-closed. Targets `develop` after PR #310.
- Local evidence: runner tests 6/6, full `npm test` 555/555, strict TypeScript clean.
- Still OPEN: real NEXUS queue wiring, fee/slippage ledger accounting, fill reconciliation, Testnet drill. No automated paper trading completion claim and no live/withdrawal activation.

## GitHub task relay bootstrap — 5 Dec 2026
- `feat/github-task-relay-p0`: reuse existing `WorkerRpc` + `evaluateTaskAdmission`; GitHub issues are task descriptors, not a second queue. Strict allowlisted contract rejects spoofed/unauthorized/expired/injection/path-escape/secret-like tasks. Foreground script is `--once --dry-run` only and never prints the gh token.
- Local evidence: relay tests 6/6, full `npm test` 561/561, strict TypeScript clean, script syntax clean.
- Device round-trip NOT run. Background/Doze persistence NOT claimed. No merge/deploy/secret/order/withdrawal. Report channel in this PR is a PR/branch artifact, not issue comments: the available token cannot write issue comments (403).

## Paper fee/slippage ledger — 5 Dec 2026
- Branch `feat/paper-fee-ledger-p0` adds deterministic fee/slippage accounting, reconciliation and an idempotent durable fill ledger; runner records one fill per completed cycle. Targets develop after PR #311.
- Local evidence: accounting tests 5/5, full `npm test` 560/560, strict TypeScript clean.
- Still OPEN: position-level entry/exit PnL matching, live-price reconciliation, NEXUS queue wiring, Testnet drill. No live/withdrawal activation.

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


## 6 Dec 2026 — Agent Platform safety follow-up
- PR #346 is merged to develop only; it is not deployed. Live worker is already scheduled every minute at Stage 1, Rp0 budget and concurrency 1, but its allowlist is still the three existing task types.
- The un-deployed division migration had unsafe automatic approvals and a queue allowlist regression. Fix branch `fix/nexus-division-execution-guardrails` changes new agents/charters to proposed, preserves Division 04, removes `knowledge.approve`, adds scoped Divisi 07 memory retrieval and real Divisi 06 runtime-control evidence, and removes implicit BTCUSDT/H1 defaults end-to-end.
- Latest code commit `a05ecc08`; exact-head CI/PostgreSQL smoke pending. No production migration or Edge deployment authorized/performed.
