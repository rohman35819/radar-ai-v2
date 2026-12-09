# Review Request — PR #393: ICT → Quant Proposal Ledger

**Status:** Awaiting independent review by Division 01 and Division 05  
**Canonical implementation:** `pr377-cycle-proof` / PR #393  
**Review boundary:** code and disposable-database evidence only. No production migration or deployment is authorized by this document.

## Canonical decision

PR #393 is the sole canonical implementation for this work. Do not continue implementation or validation on the closed mirror branches/PRs #394 and #395. Review and CI evidence must be tied to the exact current head SHA of PR #393.

## What changed

- The NEXUS agent runtime records the result of `quant.analyze` against its originating ICT result through the private proposal-ledger RPC, validating task lease and fencing token.
- The scheduled worker enqueues due ICT → Quant proposal tasks through the scheduler RPC.
- Migration `supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql` adds a private, idempotent decision ledger, freshness/direction/plan-geometry checks, explicit rejection reason codes, forced RLS, and service-role-only RPC access.
- The disposable smoke test `supabase/nexus-migrations/tests/20261209_0021_nexus_ict_quant_proposal_ledger_smoke.sql` covers accepted/rejected synthetic fixtures, replay idempotency, fencing rejection, and privilege boundaries.
- Tests and CI enforce the worker bridge, scheduler, schema contract, and proposal-only safety boundary.

## Exact-head CI evidence

Canonical PR head at review preparation: `0f1227303b4ab6f44d38b7f26e8e6f1f761a21a6`.

- GitHub Actions test workflow run: [#48391837192](https://github.com/rohman35819/radar-ai-v2/actions/runs/48391837192) — completed successfully. Successful steps include full `npm test`, direct Quant signal/proposal contract tests, strict TypeScript type check, Deno type-check of canonical NEXUS Edge worker functions, Python offline tests, and disposable PostgreSQL migration/verification steps through migration 0021.
- Security workflow run: [#48391836657](https://github.com/rohman35819/radar-ai-v2/actions/runs/48391836657) — completed successfully; Gitleaks and Trivy passed.
- The earlier validation mirror reported 713/713 full npm tests and 8/8 targeted tests; those counts are supplementary only. The exact-head workflow above is the authoritative check for the canonical SHA.

## Division 01 review — architecture, data integrity, operations

Please independently verify:
1. Scheduler eligibility, closed/fresh ICT signal selection, timeframe support, backpressure, duplicate prevention, and behavior when runtime controls pause/kill the worker.
2. Task lease/fencing-token validation and retry semantics in the runtime-to-ledger bridge.
3. Idempotency key and uniqueness strategy, symbol/timeframe/engine-version semantics, and replay behavior.
4. RLS, schema exposure, RPC grants, service-role-only access, and audit-event correctness.
5. Whether the migration is additive and safe to apply later, including rollback/recovery considerations and operational observability.

## Division 05 review — Quant correctness and risk boundaries

Please independently verify:
1. ICT direction/status/freshness must agree with the Quant signal before a proposal can be accepted.
2. Quant blockers, signal state, plan direction, entry/stop/target geometry, and 1R/2R/3R reward-risk checks fail closed.
3. Rejected proposals persist explicit reason codes and never persist an accepted trade plan.
4. Synthetic smoke fixtures test both accepted and rejected paths without implying live-market validation.
5. No order placement, Paper Trading activation, Testnet execution, private-account access, or withdrawal capability is introduced.

## Known limitations and non-claims

- Smoke-test inputs are synthetic fixtures, not live market data.
- A ledger acceptance proves a proposal contract, not profitability, execution readiness, or a real trade signal.
- Production does not yet contain migration 0021 or its new RPCs.
- Production runtime controls and permissions were checked read-only: proposal capability only; private-account read, Paper Trading, execute trade, and withdraw remain disabled.
- No production migration, Edge Function deployment, worker/scheduler flag change, capability-manifest change, Testnet order, live order, withdrawal, or paid resource was performed.

## Required review outcome

Each division should return: **APPROVE**, **REQUEST CHANGES**, or **BLOCK**, with file/line references and concrete evidence. Any requested change must be made on the canonical PR branch and followed by a new exact-head CI run.

**Release gate:** do not merge, apply migration 0021 to production, deploy worker changes, or enable any execution capability until both divisions have reviewed and the owner has explicitly approved the next operational step.
