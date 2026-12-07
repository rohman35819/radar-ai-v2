# RADAR AI Shared Project Memory

> Compact cross-agent handoff. Last verified: 8 December 2026. This file stores durable project facts only; it is not a chat archive.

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
- Multi-division code (Divisions 01–08, owner-scoped overview, evaluation, skill catalog, approval gates and activation runbook) is merged to `develop`; production activation remains BOS-gated. Live registry is still Division 04 only. No production migration/Edge deployment/agent promotion has been performed for the new multi-division stack.
- PR #356 owner-scoped overview is merged to `main` (`665e85dd`), but its production DB migration/function deployment was not verified in this handoff. Preserve global owner guard; never expose cross-owner data.
- Quant scheduler PR #372 remains a separate P0 draft; proposal-only task creation only. Do not bulk-merge divergent `develop` into `main`.

## Next actions
1. ICT Scanner PR #378 is OPEN/DRAFT to develop (`feat/ict-multi-timeframe-scanner-20261208`), validated code head `ea56516c0d04baa24b197433af77e43c5b8201c5`; subsequent branch commits only update handoff docs. CI passed: npm 656/656; strict TS, Deno, NEXUS worker checks, Python, disposable PostgreSQL, branch policy, Gitleaks, Trivy and browser bundle all PASS. Independent Security/QA review remains.
2. Scanner scope: Binance USDⓈ-M Futures public data, top 40/80/100 liquid USDT perpetual pairs (default 80, min $1m 24h quote volume), 5m/15m/1h/4h/1D/1W. Closed-candle ICT heuristics, no order execution. Do not call this full Binance listing coverage.
3. Request independent Security/QA review for PR #378. Merge to develop only after review; Hostless release is a separate step and not verified.
4. Keep Quant automation P0 PR #372 tracked separately; do not bulk-merge develop to main. No live orders or withdrawals.
5. Follow-up improvement: rotating batches for wider-than-top-100 symbol coverage, multi-timeframe alignment, and persistent alert history only after free-tier resource review.

## 7 Dec 2026 — Agent Platform and NEXUS governance (compact handoff)
- PR #356 owner-scoped overview merged to `main` (`665e85dd`); its additive production SQL RPC was still absent at last database verification. Do not weaken the global owner guard or permit cross-owner reads.
- PRs #357–#359 merged to `develop`: owner-scoped overview integration, task evaluation, and read-only skill catalog for Divisions 01–08. PR #361 added proposed-agent capability manifests, owner bootstrap/decision gates, and an activation runbook/workflow.
- These multi-division changes are code-only, not live. No production migration, Edge deploy, owner bootstrap, agent promotion, or workflow dispatch has been performed. Production registry remains Division 04; Stage 1, worker budget USD 0, no live orders or withdrawals.
- Full technical detail and per-PR test history remain in `RADAR_AI_MASTER_CONTEXT.md`; this shared file retains only the current handoff.
