# Autonomous Position Manager (APM) — implementation slice

**Branch:** `feat/apm-position-manager-p0-20261204`  
**Base:** Protection Engine PR #279 head `b90b75027d5f1ac972ff75bf3aec9aff05bb978e`  
**Scope:** bounded position discovery and protection orchestration; no live trading or production activation.

## What this slice implements

- Adds `AutonomousPositionManager` as an orchestrator over the existing Protection Engine.
- Adds `ExchangeAdapter.listOpenPositions()` to the mock and Binance USD-M Futures Testnet adapters.
- Corrects Binance `positionSide=BOTH` mapping to **one-way** mode; `LONG`/`SHORT` positionSide rows map to hedge mode.
- Allows a valid flat Binance snapshot with `quantity=0` and `entry_price=0`, so reconciliation can confirm a closed position.
- Restores an existing position from the injected state reader and reconciles it; new positions require a validated, pre-authorized `ExitPolicyV1`.
- Rejects duplicate position identities, stale/future snapshots, policy/position mismatches, and positions exceeding their pre-authorized quantity.
- Reconciles previously managed positions missing from a successful inventory read. An unresolved orphan order remains degraded; it is not reported as closed.
- Serializes ticks within one manager instance and honors pause/kill-switch state.

## Safety boundary

- APM never opens a position and never increases position size.
- A position without a pre-authorized policy is skipped and reported as degraded; APM does not invent risk parameters.
- The Protection Engine remains responsible for deterministic SL/TP validation, reduce-only intents, exchange acknowledgement/read-back and fail-safe behavior.
- AI is not required for this APM tick. Provider quota loss must continue through the Protection Engine's deterministic fallback.
- Binance adapter remains Testnet-only and order submission remains gated by its existing explicit `allowOrders` setting.
- No credentials, API keys, or account data are added to the repository.

## Integration contract

The worker must construct APM with:
1. A trusted inventory source implementing `listOpenPositions()` (the current mock/Testnet adapter implements this).
2. A server-side durable `ProtectionStateReader` shared by the per-position engines.
3. A policy resolver that returns only BOS-approved, versioned exit policies.
4. An engine factory that creates a Protection Engine bound to the same durable store and the correct symbol filters.

The worker calls one bounded `tick()`; this module does not create a timer, scheduler, server process, or background loop. The per-instance busy guard is not a substitute for cross-process queue leases/fencing.

## Not yet complete

- No canonical NEXUS worker/scheduler integration has been made.
- The existing `MemoryStorage` implementation is in-memory; this slice does not supply an atomic server-side durable store or prove process-restart durability in production.
- No real Binance Testnet position drill has been run.
- No independent Divisi 01 security sign-off or Divisi 05 QA sign-off has been granted.
- No production deployment, live order, withdrawal, or `main` merge has occurred.

## Required next gates

1. Merge/release Protection Engine PR #279 only after its own security, QA and Testnet gates pass.
2. Integrate APM into the single canonical Divisi 06 worker path; do not activate both the Edge proxy and SQL worker schedules.
3. Add a durable server-side store with atomic writes, lease/fencing and restart/reconciliation tests.
4. Run multi-position, LONG/SHORT, one-way/hedge, partial-fill, flat-position, stale-inventory, duplicate-task, restart, quota-loss and kill-switch tests.
5. Complete Divisi 01 and Divisi 05 independent reviews and a controlled Binance Futures Testnet drill.
6. Keep live trading and withdrawals OFF; any production or live activation requires separate authorization.

**Status label:** code branch / CI validation pending. Not deployed, not scheduled, not operational offline.
