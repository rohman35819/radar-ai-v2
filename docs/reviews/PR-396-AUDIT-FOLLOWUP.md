# Follow-up audit Claude — PR #396 APM persistence

**Status:** DRAFT / NOT READY TO MERGE until every criterion below is verified on the exact head and independent review status is recorded.
**Canonical predecessor:** PR #396 (`fix(apm): hydrate persisted positions and flush every manager cycle`), already merged to `develop` at `1100371ebaa46236dee60e09904fa5a5483d68ab`.
**This branch:** `fix/apm-persistence-audit-followup-20261210`, based on `origin/develop` `1100371e`. No PR is duplicated and PR #396 is not reopened.

## P0 blockers from the independent Claude audit

| ID | Root cause | Fix | Regression evidence |
|---|---|---|---|
| P0-1 | `radar_protection.save_state()` used only revision CAS; a stale worker/fencing token could overwrite a newer owner's state | Optional fenced parameters `p_worker`, `p_fencing_token`; validates `lease_owner`, `fencing_token` and `lease_expires_at > now()`; `SqlProtectionStore` learns lease identity from `claim`/`heartbeat` and fences every queued write | SQL smoke `db/tests/004_protection_durable_state_smoke.sql`; `DUR-07` stale worker and rotated token rejected, new owner state intact |
| P0-2 | Pseudo-key `${key}:initialized` made a restarted store re-initialize a valid revision-0 checkpoint | Replaced with `initializedKeys`, populated by `load`/`initialize`; revision-0 state is authoritative after restart; lost initialize race reloads the winner | `DUR-08` crash after initialize before first flush, then successful first write after restart |
| P0-3 | Adoption/hydration failures were stored only in `discovery.issues`, never in `ApmCycleReport.reasons`; the worker could treat them as successful | `manager.mts` queues adoption failure codes and injects them into `cycle()`/`runOnce()` reasons; `ApmTaskRunner` already fails (`finish(false)`, no `recordEffect`) on non-empty reasons | `WP-09` hydration failure fails the task and records no effect |
| P0-4 | `deadLetter` ran before the kill switch and swallowed its own exceptions; `stop()` flush was unguarded | Kill switch/safe mode engaged **before** dead-letter; dead-letter failure adds `DEAD_LETTER_FAILED`; `stop()` catches flush failure, halts and kill-switches all positions; bounded backoff for persistence/storage failures | `APM-29` flush + dead-letter both fail, state reported `halted` |

## Additional audit items

- **A write-ahead/idempotency:** `ProtectionEngine.submit()` marks `pending` before `adapter.submit()` (`protection-engine.mts:244-248`); the intent is re-resolved against exchange read-back before resubmission. Residual: the marker is queued in the store and durable only after `flush()`. Do not claim crash-durability across a kill between submit and flush.
- **B policy mismatch:** `boot()` builds an unsafe in-memory record on `DURABLE_POLICY_ID_MISMATCH` and does not persist over the authoritative checkpoint. No overwrite path was found; a dedicated regression remains advisable.
- **C `position_key` reuse / `CLOSED_CONFIRMED`:** engine short-circuits closed trajectories (`protection-engine.mts:547`). No reuse bypass found in this audit.
- **D `LeasedProtectionWorker`:** `start()` now loads authoritative state, bootstraps an SQL checkpoint before `claim_position`, reloads the winner on initialize race, then claims with fencing (`DUR-09`).
- **E backoff:** `PositionManager.run()` doubles bounded wait on `PERSISTENCE_*`, `FLUSH_FAILED` and `DEAD_LETTER_FAILED`.
- **F early returns:** every `tickPosition` path flushes; lease loss kill-switches and still flushes; `stop()` is fail-closed.

## Review status (honest)

| Division | Scope | Decision |
|---|---|---|
| Division 01 — Security / architecture / RLS / idempotency | requested | **AWAITING — no independent response received** |
| Division 05 — QA / Quant / SL-TP / safety | requested | **AWAITING — no independent response received** |

No APPROVE / REQUEST CHANGES / BLOCK is inferred from CI. Keep this PR Draft.

## Boundaries

No production migration, Edge deploy, Paper/Testnet/live order, capability, Kill Switch, autonomy stage, secret or paid-resource change is authorised by this PR. Rp0 unchanged. This document does not claim runtime APM integration or production durability; it records only code, unit and disposable-database evidence.
