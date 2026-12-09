# Hambatan 12 — Order & Position Protection Recovery

Date: 10 December 2026
Status: **IN PROGRESS — isolated code/test slice; CI and review pending**
Branch: `fix/protection-ambiguous-submit-recovery-20261210`
Base: `develop`

## Verified reusable foundation
The existing Protection Engine (PR #279, merged to develop) already provides deterministic client order IDs, durable idempotency records, exchange acknowledgement/read-back verification, partial-fill resizing, reconciliation, a watchdog, and a per-position kill switch. PR #396 separately hardens Position Manager SQL checkpoint hydration/flush; it remains a draft and is not merged. This task must not duplicate either subsystem.

## Gap found and fix
In `src/protection/protection-engine.mts`, `submitVerified()` persisted an order intent as `pending`, but changed it to `failed` immediately when `adapter.submit()` threw. A network disconnect can occur after the exchange accepted the order but before the acknowledgement reaches RADAR. Marking that outcome failed makes a later retry eligible to submit again without first proving whether the exchange accepted the first request.

The patch now retains `pending`, records `submit_outcome_unknown` with `EXCHANGE_READBACK_REQUIRED`, and leaves retry/recovery to the existing pending-idempotency resolver. That resolver must read exchange open orders and match the full semantic intent before it can mark the key completed. If read-back is unavailable, it remains blocked. This does not claim protection until verified.

## Regression
Added S16 fault injection: mock exchange accepts the first protective order, then the client connection is lost before the acknowledgement returns. The first cycle must fail closed and retain a pending idempotency key; after the recovery TTL, a restarted engine reads exchange state and completes without submitting the same client order ID twice.

## Files changed
- `src/protection/protection-engine.mts`
- `test/protection-fault-injection.test.js`
- `docs/hambatan12-order-position-protection-20261210.md`

## Not changed
No global Kill Switch/runtime control, autonomy stage, capability manifest, paper/live execution flags, Binance credentials, production DB, migration, Edge Function, scheduler, Hostless deployment, order endpoint, Testnet request, live order, withdrawal, or paid resource. Required invariants remain `paper_trade=false`, `execute_trade=false`, `withdraw=false`.

## Validation / limitations
The new regression is committed but has not yet been executed in this session. Exact-head GitHub Actions, strict TypeScript, Gitleaks, Trivy and independent review must pass before merge. No database/runtime or exchange evidence is claimed. No production deployment is authorized.

## Remaining Hambatan 12 scope
- Explicit order rejection and partial-fill lifecycle reconciliation against the authoritative exchange state.
- Network ambiguity coverage for entry orders as well as protection orders, including filled/canceled/rejected history (open-orders alone cannot prove a historical order absent).
- SL and TP1/TP2/TP3 acknowledgement/read-back and per-leg coverage monitoring; detect missing/undersized protection and halt the affected execution path.
- Position reconciliation between Binance and durable DB projections with conflict handling, sequence/freshness checks and no silent overwrite.
- End-to-end global Kill Switch proof through the canonical order/task execution path; do not alter its control row or autonomy stage.
- Independent Security/QA review and exact-head CI.

## Next task
Run exact-head CI and inspect failures. Then extend ambiguous-submit resolution to use authoritative order-query history (not only open orders) before deciding whether any retry is safe. Keep the adapter Testnet-only/mock-only and all execution flags OFF.


## CI iteration note
- First push test run #5251 failed: 712/713 passed; S16 test setup incorrectly assumed the engine checkpoint had a populated `desired[0]` before the first install. This was a test-fixture assertion error, not evidence of a production failure. The test now derives the uncertain client ID from the durable idempotency map and asserts the key exists. Re-run on the new exact head is pending.
