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

- `node --test test/protection-*.test.js`: **20/20 passed** (scenarios S0–S15 below).
- `npm test`: **466/466 passed**, including all pre-existing tests; no regression.
- Strict TypeScript (`tsc 5.9.3 --noEmit -p tsconfig.json`): **clean**. Locally the `npm run typecheck` npx wrapper could not resolve `tsc`; the same compiler version was run from an isolated tool directory instead. CI must still confirm the standard script on the PR head.
- Scenario coverage: S0 exchange-only survival; S1 entry fill + stop acknowledged; S2 partial fill resize; S3 quota exhaustion at 2R/3R/5R/10R; S3b SHORT ratchet; S3c AI recovery reconciliation gate; S4 runner beyond 3R; S5 reject/timeout keeps old stop; S5b no risk widening; S6 crash/restart; S7 API outage + reconnect; S7b circuit breaker/heartbeat/kill switch; S8 duplicate acks/events; S9 LONG/SHORT; S10 one-way/hedge; S11 tick/step/min-notional; S12 TP/SL race and partial exit; S13 liquidation buffer and slippage; S14 no withdrawal path/live guard; S15 no paid provider/infrastructure; plus contract/redaction/transition guards.

## 5. Remaining gaps — release gates still OPEN

- No real Binance Futures **testnet drill** with an actual testnet account: entry, amend, partial exit, native trailing, emergency close and reconnect have only been exercised against the deterministic mock. No credentials were requested, stored or used.
- Native exchange trailing order support is documented in the capability matrix but not implemented in the real adapter; current ratchets are app-managed STOP_MARKET replacements.
- OCO/bracket and in-place amend semantics remain unverified; the safe two-step amend is used instead.
- Durable store is an injected interface with an in-memory implementation only; no server-side atomic store, database schema, scheduler, lease/fencing or dead-letter queue is wired. The watchdog loop is injectable and tested by direct ticks, not by a long-running production service.
- Margin/equity/funding reads, cross-account exposure evaluation and mark/index/last triage are only partially represented in the snapshot contract; the real adapter reads mark price and liquidation price but not full account-level exposure.
- Independent Divisi 01 (security) and Divisi 05 (QA) sign-off, exact-head GitHub Actions, and BOS release approval are not yet obtained.
- No production main release, deployment or Hostless verification is claimed.

## 6. Safety, cost and rollback

- Rp0: no paid provider, service, trial, credit or infrastructure was activated; free-provider allowlist is enforced and paid proposals are rejected.
- Secrets: none in source, tests, logs or docs. Test adapters use visible placeholder strings only; real keys would be constructor-only, server-side arguments.
- No withdrawal permission or withdrawal endpoint. No live venue base URL is accepted by the adapter guard. No order was sent to any exchange during this work.
- Rollback is a clean revert of the new `src/protection/` and `test/protection-*` files: no existing module, route, schema, workflow or credential was modified.
