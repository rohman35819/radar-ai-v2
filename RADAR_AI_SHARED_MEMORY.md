# RADAR AI Shared Project Memory

> Compact cross-agent handoff, not a chat archive. Last verified: 3 December 2026.

## Project identity and authority
- Product: RADAR AI V2 → V3; repository: https://github.com/rohman35819/radar-ai-v2. AI workspace: RADAR NEXUS.
- Address the owner as **BOS** only. BOS is final authority; Direktur Utama coordinates delivery; Chief Strategy Advisor maintains architecture, priorities and continuity.
- Do not ask BOS to repeat documented context. Verify GitHub, CI, deployment and live runtime independently.

## Non-negotiable rules
- **Rp0 only:** no paid service, card, overage, paid fallback or trial that converts to paid without explicit BOS approval.
- Secrets stay server-side. Never put tokens, API keys, service-role credentials or private exchange credentials in Git, chat, prompts, logs or browser code.
- Live trading, order submission and withdrawals remain OFF. No financial action without separate explicit BOS approval and safety gates.
- Never archive raw conversations, hidden reasoning, secrets or unnecessary sensitive personal data. Store only durable facts, decisions and evidence with provenance.
- Do not claim 24/7/offline autonomy until scheduler, durable queue/state, worker, permission gateway, audit, budgets, kill switch and recovery are implemented and tested.
- One writer per branch; scoped branches/PRs; independent QA/security; no direct main writes. Main is production truth, develop is integration truth.

## Technical direction
- TypeScript for platform contracts/control plane; Python for bounded quantitative research; retain the existing JavaScript app unless migration is justified.
- RADAR app and NEXUS use separate Supabase projects/credentials; communicate through authenticated, versioned APIs, never cross-project direct DB access.
- NEXUS provider routing must remain verified-free-only, bounded by a shared quota manager; no paid fallback. AI output is untrusted and cannot self-approve, merge, deploy or authorize financial actions.
- Quant research requires provenance, costs, walk-forward/out-of-sample validation and independent review. No profit guarantee or live execution.

## Division ownership
- Divisi 01: Security & Reliability, IAM, secrets, privacy and threat review.
- Divisi 02: UI/UX & Frontend.
- Divisi 03: Exchange & Trading Systems / risk controls.
- Divisi 04: AI Intelligence, providers and research.
- Divisi 05: independent QA, CI, DevOps and release evidence.
- Divisi 06: Agent Platform — registry, task admission/queue, orchestration, worker, scheduler, scoped tools, audit, budget and kill switch.
- Divisi 07: Knowledge & Memory — taxonomy, provenance, curation, approval, retrieval, conflict/supersession, retention and deletion.
- Divisi 08: Procurement & Tools; research/recommend only, no paid activation.

## Verified repository snapshot — 3 December 2026
- `main`: `b2e8bb9ce2334c454bf89dff9e7b346389dafac4`.
- `develop`: `d456a4a006f354a8727dc0a621db3ccfb4bb2196`; develop is 93 commits ahead / 31 behind main. Do not bulk-merge.
- 13 open PRs target develop in the latest audit; repository WIP cap is 3 active PRs. Clear/reconcile the queue before opening more.
- Agent Platform read-only UI PR #257 merged to develop as `21ecc30350b90c5ebcc7d1802aad120fffa020f5`; Railway Development deployment reported SUCCESS. UI is read-only; not proof of worker autonomy.

## NEXUS live state — 3 December 2026
- Supabase project `radar-nexus-core` (`zhvznjcsxrtybqcpbryu`) ACTIVE_HEALTHY, Postgres 17.12, region ap-south-1; live schema is private `nexus`.
- Runtime controls: worker_enabled=true, paused=false, kill_switch=false, autonomy_stage=0, max_concurrency=1, daily_budget_usd=0. This permits only bounded Stage 0 claims; it does not schedule a worker.
- Registry: 0 agents. Queue: one `system.healthcheck` remains queued since 28 Nov, attempt 0/1. `pg_cron` is installed but `cron.job` has 0 jobs. Live DB lacks `public.nexus_sql_worker_tick()`.
- Edge Functions: `nexus-chat` v19 ACTIVE/JWT verified; `nexus-agent-runtime` v14 ACTIVE/JWT verified; `nexus-scheduled-worker` v13 ACTIVE with its own 64-character token validation; `agent-platform-overview` v1 ACTIVE/JWT verified.
- Worker transport is deployed-but-unscheduled. Develop contains a second SQL/pg_cron worker migration not applied live; Divisi 06 must choose one canonical path before activation.
- Queue gaps: finish does not explicitly require an unexpired lease; claim/finish do not themselves append audit events; current Edge path lacks explicit running/heartbeat transition. Track in issue #243.
- No 24/7/offline worker, multi-agent execution or automatic background self-development is active.

## Divisi 07 live state — 3 December 2026
- `nexus.knowledge_documents`: 7/7 approved; 2 are past expires_at and excluded by retrieval.
- `nexus.memory_records`: 5/5 approved; all have source/revision, verified_at, provenance and approval metadata, but all 5 have `retention_until=NULL`.
- Deployed `nexus-chat` v19 retrieves shared knowledge plus project and JWT-owner-bound user memory through service_role-only SECURITY DEFINER RPCs. Confidential records are allowed only for authenticated owner's user scope.
- Retrieval is bounded keyword/full-text (ILIKE + PostgreSQL simple tsvector/GIN), not vector/embedding semantic search.
- 16 public `nexus_*` RPCs were observed SECURITY DEFINER with fixed search_path and EXECUTE only for postgres/service_role in the privilege view. Divisi 01 still needs to review all function bodies and argument binding.
- Current tests are mostly source-string assertions, not adversarial DB/Edge authorization QA. Track in issue #244.
- Supabase Security Advisor: 12 private nexus tables RLS-enabled without direct policies (private-schema model; review RPC boundary), pg_net in public, anonymous-access policies on cron metadata, leaked-password protection disabled.

## Active priority / issue map
- **#243 — Divisi 06:** choose canonical worker path; lease/heartbeat/audit/retry/recovery; disposable PostgreSQL + Edge E2E; Divisi 01/05 gates. No scheduler mutation until separate BOS approval.
- **#244 — Divisi 07:** owner/scope/confidentiality/approval/expiry/retention/supersession adversarial tests; define retention policy; no production record mutation.
- **#260 — P0 position protection:** dynamic SL/TP and quota-loss fallback design; no live leveraged trading until separate approval and execution safety gates.
- **#20 — parent Agent Platform architecture:** Direktur coordinates division work and integration.
- Current Division 06 docs branch: `docs/division06-live-worker-reconcile-20261203`, checkpoint commit `b888ef409db91de3ec594fc3e2be2eb6349cbe07`.
- 
- The combined documentation branch is based on current develop, not merged/deployed, and has no CI because no PR has been opened. Develop PR queue is above WIP cap.

## Quant Trading snapshot — 3 December 2026
- Batch33 merged as PR #263 / commit `3c5d7ef1371c27270673d05ed878b02a0f888581`; Batch34 (PCA + Marchenko-Pastur) is now present on develop at `7a015e6242c95abce24999949d7776b04b40e41b`, exact-head CI status not yet verified.
- Catalogue coverage: 155/228; 73 remain. Registry 177 (20 core +157 batch); four helpers are outside catalogue count.
- Batch34 next: inspect derivatives input contract and Batch20 coverage; add only distinct missing OI/funding/long-short metrics, no duplicates.
- Quant remains research/paper-only; no live order path or withdrawal.

## Next actions
1. Keep the two Divisi 06/07 documentation branches ready; triage open develop PRs before opening PRs.
2. Divisi 06: canonical worker path → lease/heartbeat/audit/retry tests → Divisi 01/05 review → separate BOS approval for a Stage 0 schedule → three successful healthcheck cycles.
3. Divisi 07: adversarial retrieval tests → Divisi 01/05 review → retention policy and lifecycle implementation; never mutate production records without approval.
4. Preserve Rp0, Stage 0, no LLM in healthcheck, no live trading/orders/withdrawals.
