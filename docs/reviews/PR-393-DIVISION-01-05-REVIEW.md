# Review Request — PR #393: ICT → Quant Proposal Ledger

**Status:** Exact-head CI passed on code head `f4879db4249434755c51fc54263176282b7518e4`; independent Division 01/05 reviews not yet recorded. Production migration/deployment remain unauthorized.  
**Canonical implementation:** `pr377-cycle-proof` / PR #393  
**Review boundary:** code and disposable-database evidence only. No production migration or deployment is authorized by this document.

## Canonical decision

PR #393 is the sole canonical implementation for this work. Do not continue implementation or validation on the closed mirror branches/PRs #394 and #395. Review and CI evidence must be tied to the exact current head SHA of PR #393.

## What changed

- The NEXUS agent runtime records the result of `quant.analyze` against its originating ICT result through the private proposal-ledger RPC, validating task lease and fencing token.
- The scheduled worker enqueues due ICT → Quant proposal tasks through the scheduler RPC.
- Migration `supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql` adds a private, idempotent decision ledger, freshness/direction/plan-geometry checks, explicit rejection reason codes, forced RLS, and service-role-only RPC access.
- The disposable smoke test `supabase/nexus-migrations/tests/20261209_0021_nexus_ict_quant_proposal_ledger_smoke.sql` covers accepted/rejected synthetic fixtures, same-candle cross-scan deduplication, stale-signal rejection, replay idempotency, fencing rejection, and privilege boundaries.
- Tests and CI enforce the worker bridge, scheduler, schema contract, and proposal-only safety boundary.

## Exact-head CI evidence

Canonical code head under review: `f4879db4249434755c51fc54263176282b7518e4` (PR #393 branch `pr377-cycle-proof`, base `develop`).

- PR test workflow: [#48410960483](https://github.com/rohman35819/radar-ai-v2/actions/runs/48410960483) — `success` at code head `f4879db`. `npm test` **717/717 passed**, direct Quant/proposal contract **9/9 passed**, strict TypeScript, canonical Deno Edge checks, Python offline tests, disposable PostgreSQL migration 0021 and ICT→Quant ledger smoke all passed; branch source policy passed.
- Security workflow: [#48410960660](https://github.com/rohman35819/radar-ai-v2/actions/runs/48410960660) — `success` at the same SHA; Gitleaks and Trivy passed.
- Push test workflow: [#48410948070](https://github.com/rohman35819/radar-ai-v2/actions/runs/48410948070) — `success`; its branch-policy job was skipped as expected for a push, while the PR-event branch-policy job above passed.
- Intermediate run [#48410647781](https://github.com/rohman35819/radar-ai-v2/actions/runs/48410647781) failed because `test/quant-runtime-parity.test.js` still asserted the old `ON CONFLICT(idempotency_key)` clause. The assertion was corrected to match the broader conflict target required by cross-scan uniqueness; the current code-head test/security runs above are green.
- Historical runs for earlier code heads are superseded by the exact-head evidence above. This file is part of a documentation-only follow-up commit; its own new SHA must receive fresh exact-head CI before the PR is finalized.

## Division 01 review — architecture, data integrity, operations

Please independently verify:
1. Scheduler eligibility, closed/fresh ICT signal selection, timeframe support, backpressure, duplicate prevention, and behavior when runtime controls pause/kill the worker.
2. Task lease/fencing-token validation and retry semantics in the runtime-to-ledger bridge.
3. Idempotency key and uniqueness strategy across symbol/timeframe/closed-candle/engine-version (including separate ICT result IDs), plus replay behavior.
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

## Division 01 / Division 05 decision log

GitHub API query on PR #393 returned `reviews: []` and `reviewRequests: []`. There is one owner comment requesting review, but **no independent review event from either division**.

| Division | Requested scope | Decision recorded | Evidence |
|---|---|---|---|
| Division 01 — Security & Reliability | architecture, scheduler, database, idempotency, RLS, operational security | **AWAITING — no APPROVE / REQUEST CHANGES / BLOCK received** | no review event, no review request, no approval or change request attached to PR #393 |
| Division 05 — QA / Testing & DevSec | Quant validity, ICT consistency, SL/TP geometry, 1R/2R/3R, safety boundaries | **AWAITING — no APPROVE / REQUEST CHANGES / BLOCK received** | same |

No decision is fabricated or inferred from passing CI. The lead self-review below is **not** a division decision.

## Proposal-only audit — lead self-review (not independent)

| Check | Code evidence | Result |
|---|---|---|
| ICT and Quant agree direction | `20261209_0021_nexus_ict_quant_proposal_ledger.sql:227-250` maps `BULLISH→LONG`, `BEARISH→SHORT`, rejects NEUTRAL, missing direction and `ICT_QUANT_DIRECTION_MISMATCH` | PASS |
| Signal freshness and validity | `:96-112` 14-day scan window and per-timeframe max age at enqueue; `:235-238` closed candle must not be in the future and must be within 2× the timeframe at decision time | PASS |
| Entry/SL/TP1/TP2/TP3 geometry | `:269-277` strict ordering per side; `TRADE_PLAN_PRICE_INVALID` and `TRADE_PLAN_GEOMETRY_INVALID` fail closed | PASS |
| 1R/2R/3R reward-risk | `:278-283` requires `tp1>=1`, `tp2>=2`, `tp3>=3` | PASS, with residual risk noted in PO-4 (payload values are trusted rather than recomputed) |
| Reject reason codes | `:228-259`, `:291-293` explicit deduplicated codes; table check `:22-28` forces `trade_plan is null` on REJECT | PASS |
| Replay cannot duplicate a proposal | deterministic key `ict-quant:<symbol>:<timeframe>:<closed-candle-ms>:<engine_version>`, `quant_ict_quant_decisions_candle_uidx`, `on conflict do nothing`, `unique(ict_result_id,engine_version)`; replay returns `existing` | PASS |
| Lease and fencing token | `:199-214` requires `running`, matching `lease_owner`, valid `fencing_token`, unexpired lease, matching `input_ref.ict_result_id`, and approved proposal-only Division 04 agent | PASS |
| No proposal becomes an order automatically | `:285-289` verifies `orders_created=false`, `live_trading=false`, `withdrawal=false`; Quant Agent response `supabase/functions/nexus-quant-agent/index.ts:200` repeats those flags; no order/withdrawal path in the migration or workers | PASS |
| Synthetic-evidence limitation | smoke uses synthetic accepted/rejected fixtures only; no live-market validation is claimed | ACCEPTED LIMITATION |

## Remaining PO work — ordered by dependency and risk

Full reconciliation, the six-formula 186→192 catalogue delta, `NO_SIGNAL`/`WARMUP_REQUIRED` causes and warmup requirements are recorded in `docs/quant/no_signal_warmup_formula_parity_audit.md`. The proven Batch42 250-vs-257-candle bug was fixed with `test/quant-runtime-parity.test.js` regression coverage; no formula threshold or validation was weakened.

1. **PO-0 / HIGH — blocks every operational step.** Obtain real Division 01 and Division 05 decisions (`APPROVE` / `REQUEST CHANGES` / `BLOCK`). Current status: no response received; nothing recorded.
2. **PO-0 / HIGH.** Verify exact-head CI on the current branch tip after this documentation push. Match SHA and workflow conclusions before claiming exact-head green.
3. **PO-1 / HIGH — requires BOS approval.** Staged application of migration 0021 and deployment of the Edge worker/scheduler. Production does not yet contain migration 0021 or its RPCs (read-only evidence recorded in PR #393).
4. **PO-1 / HIGH — depends on PO-3.** Deployed Quant Agent drift: PR #392 records that the live Edge source does not pass Binance `PRICE_FILTER.tickSize` into the signal builder. Until an approved deploy fixes it, real signals can be rejected by `TICK_SIZE_UNAVAILABLE`/geometry gates. Do not lower thresholds to compensate.
5. **PO-2 / MEDIUM.** Defense in depth: recompute 1R/2R/3R from persisted prices in the SQL RPC; also validate `tick_size`, proposal expiry and decision-time freshness instead of trusting payload `risk_reward`.
6. **PO-2 / MEDIUM.** Edge-level crash/restart and duplicate-tick fault injection. The SQL smoke validates fencing and replay, but no real worker crash/restart drill exists.
7. **PO-2 / MEDIUM.** Signal readiness research: production output is still frequently `NO_SIGNAL`/`WARMUP_REQUIRED`. Investigate history readiness and deployed-vs-source formula parity (deployed 186 vs current source 200; the six-formula 186→192 delta is documented in the parity audit) through approved deploy/validation, not by weakening gates.
8. **PO-3 / LOW.** Read-only observability surface for ledger decisions and reason codes (bounded NEXUS action or UI panel).
9. **PO-3 / LOW.** Hostless `DATA_DIR`/EROFS restart proof and real Chromium E2E on desktop/mobile.

A ledger acceptance proves only a proposal contract — not profitability, execution readiness, or completed trading automation. Live trading, Testnet, production Paper Trading, withdrawals, paid services, capability changes, kill switch and autonomy stage remain OFF.

- This review request was refreshed after the 10 December production read-only check. The current PR head's Checks tab, not the earlier code-head run IDs above, is authoritative for final exact-head CI.
