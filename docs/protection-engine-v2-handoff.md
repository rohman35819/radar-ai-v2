# Protection Engine SL/TP RADAR AI V2 — implementation handoff (4 Dec 2026)

Status: **isolated, testnet/mock-only vertical slice implemented and unit/fault-injection tested**. Delivered as PR #279 (`feat/protection-engine-sl-tp-p0` → `develop`), implementation commit `6bdd24f`. This is not a live execution capability. Issue #260 remains open; live leveraged trading, production schema, schedulers, credentials, withdrawal permissions and paid resources are untouched.

## 1. What was built

New TypeScript modules under `src/protection/` (no changes to existing Exchange Hub, quant engine, server routes or schema):

| Module | Responsibility (division) |
|---|---|
| `contracts.mts` | Versioned `ExitPolicyV1`, `PositionSnapshot`, `ProtectionIntent`, `ExchangeAck`, `ProtectionRecord`, audit event; runtime guards; recursive secret redaction (Divisi 04/07) |
| `capability-matrix.mts` | Venue capability matrix and hard environment guard: Binance USD-M **testnet** only; live URL rejected (Divisi 03/01) |
| `filters.mts` | Tick/step/min-notional rounding and validation, R math, reduce-side mapping, liquidation-distance check (Divisi 03/04) |
| `exit-policy.mts` | 1R risk / 3R initial target, partial TP ladder + runner, deterministic ratchet and pre-authorized offline fallback, free-provider allowlist (Divisi 04) |
| `risk-validator.mts` | Deterministic gate: LONG stop up-only, SHORT down-only, never widen initial risk, freshness, liquidation buffer, filters, state transitions, quota/provider gate (Divisi 04) |
| `exchange-adapter.mts` | `ExchangeAdapter` boundary; deterministic mock futures with exchange-hosted orders; Binance testnet signed REST adapter with allowlisted paths and order submission disabled by default (Divisi 03) |
| `durable-store.mts` | Versioned, validated state load/save, injected storage backend, immutable redacted audit append, idempotency records (Divisi 07) |
| `protection-engine.mts` | State machine, desired vs acknowledged state, install on actual fill, partial-fill resizing, safe amend (new-before-cancel), AI proposals, deterministic fallback, reconciliation, kill switch (Divisi 04/06) |
| `watchdog.mts` | Independent non-LLM worker: restart reconciliation, bounded failures/backoff, heartbeat, pause, kill switch, reconnect marking (Divisi 06) |
| `index.mts` | Orchestration factory; no network or order side effect on construction |

Tests: `test/protection-fixtures.mjs`, `test/protection-engine.test.js`, `test/protection-fault-injection.test.js`, `test/protection-security.test.js`.

## 2. Contract and capability summary

- States: `ENTRY_PENDING_PROTECTION → FIXED_PROTECTED → RUNNER_ARMING → RUNNER_ACTIVE → FAILSAFE_MANAGEMENT → EXIT_PENDING_RECONCILIATION → CLOSED_CONFIRMED`, plus `SAFE_MODE` for stale/unknown data. Every transition is audited with actor, request ID, policy ID/version, provenance reference and exchange acknowledgement classification.
- Acknowledgement is not enough: after `submit` returns `accepted`, the engine re-reads open orders and requires the exact client order ID, quantity and trigger before marking the position protected. Otherwise entry stays blocked.
- Amend protocol: submit and verify the replacement **first**; only then cancel the old order. Rejection/timeout/stale read-back leaves the old acknowledged order in place. A failed old-order cancel is recorded but cannot remove the new verified protection.
- Binance testnet matrix: native `STOP_MARKET` / `TAKE_PROFIT_MARKET`, mark-price triggers, reduce-only and close-position, one-way and hedge, isolated and cross. OCO/bracket and in-place amend are explicitly **unverified**; native trailing is supported by the venue but is not wired into the real adapter yet. Spot is out of scope.
- Reduce semantics: LONG reduce = `SELL`, SHORT reduce = `BUY`; hedge mode adds matching `positionSide`, one-way omits it. Every protective/exit quantity is rounded down and capped by actual remaining quantity.
- Signed REST paths are allowlisted to `positionRisk`, `openOrders`, `exchangeInfo` and `order`. No withdrawal, transfer or SAPI path exists. Order submission requires an explicit environment guard plus `allowOrders` flag.

## 3. Offline semantics (two distinct guarantees)

1. **AI quota offline, worker online:** the durable pre-authorized `deterministic_ratchet` fallback continues to ratchet the stop using exchange data; no LLM, paid provider or new AI-dependent entry is used. On AI recovery the worker must reconcile first; proposals are blocked until then.
2. **AI and worker both offline:** only orders already accepted and hosted by the exchange can act. The mock adapter proves an exchange-hosted stop fills and closes the position with zero engine/watchdog/provider calls (`S0`). A worker-managed ratchet does not move without the worker.

## 4. Test evidence (exact implementation head in this worktree)

- `node --test test/protection-*.test.js`: **37/37 passed** (scenarios S0–S15, SEC-01–SEC-11 and DUR-01–DUR-06).
- `npm test`: **483/483 passed**, including all pre-existing tests; no regression.
- Strict TypeScript (`tsc 5.9.3 --noEmit -p tsconfig.json`): **clean**. Locally the `npm run typecheck` npx wrapper could not resolve `tsc`; the same compiler version was run from an isolated tool directory instead. CI must still confirm the standard script on the PR head.
- Scenario coverage: S0 exchange-only survival; S1 entry fill + stop acknowledged; S2 partial fill resize; S3 quota exhaustion at 2R/3R/5R/10R; S3b SHORT ratchet; S3c AI recovery reconciliation gate; S4 runner beyond 3R; S5 reject/timeout keeps old stop; S5b no risk widening; S6 crash/restart; S7 API outage + reconnect; S7b circuit breaker/heartbeat/kill switch; S8 duplicate acks/events; S9 LONG/SHORT; S10 one-way/hedge; S11 tick/step/min-notional; S12 TP/SL race and partial exit; S13 liquidation buffer and slippage; S14 no withdrawal path/live guard; S15 no paid provider/infrastructure; plus contract/redaction/transition guards.

## 5. Remaining gaps — updated 4 December 2026 (commit `5efa561`)

- **Testnet drill (Issue #280 item 3) is still OPEN.** `scripts/protection-testnet-drill.mjs` is prepared: read-only by default, `--armed` requires `RADAR_TESTNET_DRILL=1` plus server-side ephemeral credentials, submits one testnet algo order and cancels it, and prints redacted JSON only. It correctly fails closed with `TESTNET_CREDENTIALS_REQUIRED` when credentials are absent. No credentials were requested, stored or used; BOS must provision an ephemeral testnet account for the real drill.
- Native trailing is now wired to Binance **Algo Order API** (`POST /fapi/v1/algoOrder`, `TRAILING_STOP_MARKET`, `activatePrice`/`callbackRate`, 0.1–20%) and covered by SEC-11. Conditional STOP_MARKET/TAKE_PROFIT_MARKET also use the Algo endpoint. OCO/bracket is marked `not_supported` and in-place amend `limit_only`; the safe new-before-cancel two-step replace remains the only amend path.
- Server-side atomic persistence is now proposed and tested against disposable PostgreSQL: additive migration `db/migrations/004_protection_durable_state.sql` (CAS revision, lease/fencing, first-ack-wins idempotency, append-only audit, dead-letter, RLS) and smoke test `db/tests/004_protection_durable_state_smoke.sql`. `src/protection/sql-protection-store.mts` + `src/protection/leased-worker.mts` provide fenced ticking, ordered flush and fail-closed takeover. No production schema, scheduler, worker runtime or credential was enabled.
- Margin/equity/funding, cross-account exposure and mark/index/last triage remain partially represented in the snapshot contract. The adapter reads mark and liquidation price but not full account-level exposure; these remain BLOCKED_INPUT for account-level risk decisions.
- Independent written Divisi 01 and Divisi 05 sign-offs and BOS release approval are not obtained. Automated security/QA evidence is documented below; do not describe it as a human sign-off.
- No production main release, deployment or Hostless verification is claimed.

## 6. Safety, cost and rollback

- Rp0: no paid provider, service, trial, credit or infrastructure was activated; free-provider allowlist is enforced and paid proposals are rejected.
- Secrets: none in source, tests, logs or docs. Test adapters use visible placeholder strings only; real keys would be constructor-only, server-side arguments.
- No withdrawal permission or withdrawal endpoint. No live venue base URL is accepted by the adapter guard. No order was sent to any exchange during this work.
- Rollback is a clean revert of the new `src/protection/`, `db/migrations/004_*`, `db/tests/004_*`, `scripts/protection-testnet-drill.mjs` and `test/protection-*` files plus the additive CI steps: no existing production schema, route, workflow behaviour or credential was modified. `src/protection/index.mts` only adds exports.

## 7. Issue #280 gate closure evidence — 4 December 2026, head `5efa561`

| # | Gate | Status | Evidence |
|---|---|---|---|
| 1 | Divisi 01 security review | Automated review/fixes complete; written human sign-off OPEN | SEC-01–SEC-11: strict URL/host guard, HMAC over the exact sent query with server-time sync, clock-drift/rate-limit fail-closed, JSON-aware secret scrubbing, reduce/close/hedge semantics, immutable state guards, stale/invalid proposal rejection, crash idempotency, failed-cancel safety, native trailing, no-coverage reconciliation failure. No live order/withdrawal/paid path. |
| 2 | Divisi 05 QA | Automated QA complete; written human sign-off OPEN | Reproduced 483/483 locally at `5efa561`, strict TypeScript clean, `git diff --check` clean, 37 protection tests. Manual divisional review: **not performed (temporary QA override)**. |
| 3 | Real testnet drill | OPEN — credential-gated | Harness `scripts/protection-testnet-drill.mjs` prepared and verified to fail closed without credentials; no real order placed. One owner action remains: provision ephemeral testnet credentials and run the documented armed command. |
| 4 | Atomic durable store + lease/fencing | Implemented, CI smoke test added | Migration 004 + smoke test + `SqlProtectionStore` (checkpoint revision, CAS, ordered flush with resync) + `LeasedProtectionWorker` (heartbeat, fencing, dead-letter, halt on lease loss/flush failure). DUR-01–DUR-06 pass. Proposal-only; not applied to production. |
| 5 | Native trailing / OCO / amend | Verified against official venue semantics | Conditional orders use Algo Order API since 2025-12-09; OCO/bracket `not_supported`, in-place amend `limit_only`; entries requiring unsupported capability fail closed. SEC-11 verifies signed `TRAILING_STOP_MARKET` parameters. |
| 6 | Exact-head CI + gap documentation | Complete | Exact head `d9e5c4b`: `test` success (497/497 after latest-develop integration), `build-browser-bundle` success, `Branch source policy` success, Gitleaks success, Trivy success; push-event duplicate policy check `skipped` by its `pull_request` condition. Migration 004 runs only on disposable PostgreSQL. |

**Merge record:** PR #279 merged to `develop` as `dea33d4233df17e9e66fedb4ae6066db8809ffba` with `mergeable_state=clean`. Evidence was posted as a PR review comment; the available token cannot write issue comments (HTTP 403 on `issues/280/comments`). No main release, Hostless deployment, live execution or withdrawal was performed.

Manual divisional review for routine work: `not performed (temporary override)`. High-risk financial execution remains gated by BOS approval; live trading, withdrawals and production deployment stay OFF.
