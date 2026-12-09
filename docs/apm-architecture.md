# Autonomous Position Manager (APM) — implementation handoff (4 Dec 2026)

Status: **isolated, mock/simulation-only vertical slice implemented and tested**. Branch `feat/autonomous-position-manager-p0` from verified `develop` head `69dd74e51058b59b7c3392f5e5adaa0776fd35fc` (PR #279 / protection engine already merged). Lead: Divisi 03; supporting Divisi 01/05/06 controls are automated but written sign-off is not claimed. Live trading, withdrawals, production schema, scheduler activation and paid services remain OFF.

## 1. What was built

| Module | Responsibility |
|---|---|
| `src/apm/contracts.mts` | Versioned `ApmPlan`, TP ladder/runner shape, `DiscoveredPosition`, observable `ApmPositionStatus`, guards. A plan only supplies risk limits; exchange truth always wins for quantity/side. |
| `src/apm/discovery.mts` | Discovers positions for an explicit symbol universe. Rejects stale/malformed/unreachable snapshots; classifies `planned`, `manual` or `unknown`. Manual positions are detected but never auto-managed. |
| `src/apm/lease-store.mts` | In-memory lease/fencing/idempotency store for offline drills. Production uses the additive SQL store from PR #279; no scheduler is started. |
| `src/apm/manager.mts` | `AutonomousPositionManager`: multi-position adoption, per-position engine/watchdog, lease heartbeat, exchange read-back reconciliation, partial-fill resizing, deterministic fallback, AI proposal routing, kill switch, circuit breaker, dead-letter and status. |
| `src/apm/index.mts` | Public exports and side-effect-free factory. |
| `test/apm-fixtures.mjs`, `test/apm.test.js` | 20 deterministic scenarios (APM-01–APM-20). |

APM deliberately reuses `ProtectionEngine`, `RiskValidator`, `Watchdog`, `ExchangeAdapter` and `DurableStateStore` from `src/protection/`. It adds multi-position coordination, discovery and lease/fencing only — no second risk engine, no second scheduler and no withdrawal capability.

## 2. Safety invariants

- A position is claimed only after an exchange acknowledgement **and** read-back of the exact client order ID, quantity and trigger. Manual/unknown orders block risky actions instead of being adopted or closed.
- LONG stops ratchet up only, SHORT down only; initial risk is never widened. AI proposals are advisory and pass the deterministic validator; `FIXED_PROTECTED → RUNNER_ACTIVE` requires the documented `RUNNER_ARMING` step.
- TP1/TP2/TP3 use fractions of the original quantity; every exit leg is reduce-only/close-position and capped by actual remaining quantity. Duplicate protective orders are detected from read-back and cancelled once with idempotency.
- New-before-cancel is unchanged: a rejected/timed-out amendment keeps the last acknowledged order and never advances state.
- Lease heartbeat failure, stale snapshot, unknown order, circuit open, kill switch, DB flush failure and exchange outage all fail closed. Unknown orders enter `SAFE_MODE` with no order mutation.
- No credentials in source/tests/docs; the Binance adapter remains testnet-only with `allowOrders=false` by default. Rp0: no paid provider, service or infrastructure.

## 3. Verification

- `node --test test/apm.test.js`: **20/20 passed** (APM-01–APM-20 below).
- `npm test`: **517/517 passed**, no regression; strict TypeScript `tsc 5.9.3 --noEmit` clean.
- Scenarios: LONG/SHORT, new position, manual position, partial fill, TP1/TP2/TP3 + runner, SL ratchet, AI quota exhaustion, AI provider outage, worker restart, reconnect, duplicate task/order, exchange timeout, rejected amend, stale order state, quantity change, kill switch, circuit breaker, database outage, exchange outage, restart recovery with unknown order.

## 4. Completed vs still open

**Completed:** discovery/classification, multi-position adoption, TP ladder + runner policy, deterministic fallback without AI, AI proposal routing through the engine validator, lease/fencing heartbeat, duplicate detection and bounded cancel, restart/reconnect reconciliation, dead-letter, kill switch, circuit breaker, 20 simulated fault scenarios.

**Still open:** real Binance testnet drill (credential-gated, harness in `scripts/protection-testnet-drill.mjs`), production SQL store wiring and canonical Divisi 06 runtime activation (BOS approval required), account-level margin/equity/funding exposure inputs, written Divisi 01/05 sign-offs, BOS approval for any live execution, main release and Hostless verification. If AI and worker are both offline, only exchange-hosted orders act — APM does not claim application-level autonomy in that state.

## 5. Handoff

- Divisi 01/05: review `src/apm/*` and `test/apm.test.js`; security controls are automated (`redact`, venue guard, no withdrawal path), manual sign-off not performed under the temporary QA override.
- Divisi 06: use the one canonical worker path; APM `run()` is an explicit loop only, not a scheduler. Production lease store is the additive SQL RPC set from migration 004.
- Direktur Utama: next priority is the credential-gated testnet drill and the written sign-offs; only then may live execution be considered.

## 6. Merge record

- PR #288 merged to `develop` as `07e6a98d27e660277b3683d770e869080331b81b` from clean exact head `37478a47627adb52cea7247c04535aa1190630be`.
- Exact-head CI on `37478a4`: `test` success (517/517), `build-browser-bundle` success, `Branch source policy` success, `Gitleaks` success, `Trivy` success. No secret or deletion in the diff.
- No main release, Hostless deployment, live execution or withdrawal was performed. Written Divisi 01/05 sign-off and BOS approval remain OPEN.

## 7. Worker-path verification — 4 December 2026

- Testnet drill remains **blocked**: `RADAR_TESTNET_API_KEY` / `RADAR_TESTNET_API_SECRET` are absent in this environment. The harness fails closed with `TESTNET_CREDENTIALS_REQUIRED`; no order was sent and no credential was requested or stored.
- Canonical Divisi 06 path is Supabase Cron `nexus-edge-worker-tick` → `nexus-scheduled-worker` → `nexus-agent-runtime` → private `nexus.tasks`. At the 4 Dec snapshot, migration 0007 Stage 0/1 allowed `system.healthcheck` and `knowledge.ingest`; the 6 Dec live snapshot also includes `quant.analyze`. The runtime explicitly cannot create trading orders. Therefore **APM is not connected to that scheduler** — doing so would require a BOS decision, a task-type/autonomy-stage change and separate deployment approval.
- Added `src/apm/worker-path.mts`: a fail-closed contract adapter mirroring claim → start → heartbeat → finish, fencing token, bounded backoff/jitter, dead-letter, runtime controls and first-wins effect ledger. Trading task types are denied by default; `MemoryWorkerRpc` is an in-process simulation only. No production schema, queue, cron, Vault value or Edge Function was touched.
- `test/apm-worker-path.test.js`: **8/8 passed** (WP-01–WP-08): controls denial, canonical allowlist denial, one bounded task per invocation, replay idempotency, stale fence denial, lease-expiry takeover, bounded retry→dead-letter, and no APM touch on a Stage 1 healthcheck task. Full `npm test`: **525/525**; strict TypeScript clean.
- Interpretation: APM's execution contract is compatible with a one-task-per-invocation worker and its safety gates, but live scheduling of APM tasks is a policy/runtime decision reserved to BOS and Divisi 06. This adapter is verification evidence, not deployment or activation.
- **Merge record:** PR #291 merged to `develop` as `d32fbae172ee65bbe3266e58f1cbdc407b3b77ec` from clean exact head `73ef2fb`; CI green (test 525/525, Gitleaks, Trivy, branch policy). PR #290 closed solely for a non-allowed branch name; no code difference. `main` unchanged; no live order, scheduler, schema or Vault change.


## 8. Current worker integration boundary — 6 December 2026

- The canonical NEXUS worker is now live: Cron `nexus-edge-worker-tick` → `nexus-scheduled-worker` v14 → `nexus-agent-runtime` v19 → private `nexus.tasks`. Last five cron runs succeeded; controls are worker enabled, Stage 1, Rp0 budget and concurrency 1.
- The current production allowlist is `system.healthcheck`, `knowledge.ingest`, and `quant.analyze`. APM task types are not admitted and APM is **not connected** to the canonical scheduler. The Divisi 06/07 multi-division migration/Edge code merged to `develop` only and is not live.
- The testnet drill remains blocked because `RADAR_TESTNET_API_KEY` / `RADAR_TESTNET_API_SECRET` are absent. The harness fails closed with `TESTNET_CREDENTIALS_REQUIRED`; no credential was requested or stored and no order was sent.
- APM remains an isolated simulation/contract adapter (20 APM scenarios plus 8 worker-path contract tests in its historical exact-head CI). It is not evidence of autonomous live position management. Production SQL wiring, task-type admission, runtime/autonomy change, written Divisi 01/05 sign-off and explicit BOS approval remain open.

## 9. Persistence reconciliation hardening — 10 December 2026

- Follow-up PR #396 (fix/apm-persistent-state-reconciliation-20261210) is a narrow correction to the simulation-only APM; it does not create a second manager, engine or scheduler.
- APM hydrates the authoritative per-position checkpoint before engine boot/adoption. Hydration errors block adoption and are reported as PERSISTENCE_LOAD_FAILED; unrelated setup errors are POSITION_ADOPTION_FAILED.
- For stores with atomic initialization (including SqlProtectionStore), a genuinely new checkpoint is initialized before claim_position. This is required because the SQL lease row is keyed by radar_protection.positions. A concurrent initializer must reload the winner's valid state; a failed/missing reload blocks adoption.
- SqlProtectionStore.load() distinguishes an absent checkpoint (new position) from a present but invalid checkpoint (corruption). Invalid state or revision fails closed and cannot be silently replaced with a new empty record.
- Position tick persistence is wrapped around all tick paths. It flushes after normal completion and early returns (lease loss, exchange unavailable, stale snapshot, closed position, blocked reconciliation). Flush failure is dead-lettered best-effort and engages the existing per-position kill switch.
- Six regressions were added: load-before-adopt, early-return flush, failed-load/no-order, corrupt-checkpoint rejection, absent-checkpoint handling and new SQL checkpoint bootstrap before lease claim.
- Code head f555ea3569e872fc21bf64450955fa5471e01081 passed GitHub Actions: RADAR AI tests workflow #5214 SUCCESS (npm test, strict TypeScript, Deno, Python and disposable PostgreSQL checks all green); security workflow #2060 SUCCESS (Gitleaks and Trivy); branch-source policy SUCCESS. PR #396 documentation head b280e070df5077ad4e6a1c20231b98e01df1a721 was separately checked by test workflow #5220 SUCCESS, security workflow #2062 SUCCESS and branch-source policy SUCCESS. These are code/CI proofs only; independent Divisi 01/05 reviews remain open.
- No production SQL apply, Supabase/Edge deployment, task-type admission, scheduler activation, Testnet credential use/order, Hostless deploy, main merge, live order or withdrawal. paper_trade=false, execute_trade=false, withdraw=false; Kill Switch/autonomy stage unchanged; Rp0.
- NEXT: validate PR #396 exact final head; fix any CI failure; obtain independent Divisi 01/05 sign-offs; then separately design the governed APM persistence/runtime integration with Divisi 06 and the BOS approval gate. No automatic activation.
