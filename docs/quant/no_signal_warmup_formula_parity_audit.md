# NO_SIGNAL / WARMUP_REQUIRED and formula parity audit — 10 December 2026

Canonical branch: `pr377-cycle-proof` / PR #393. Scope: code, generated fixtures, disposable-database smoke and documented production evidence. No production database credentials were available in this session, so a literal enumeration of every historical `nexus.tasks` Quant output could not be performed; the production facts below are the recorded evidence in `docs/nexus-quant-agent-bridge.md`, `RADAR_AI_SHARED_MEMORY.md`, `RADAR_AI_MASTER_CONTEXT.md` and PR #392/#393 descriptions. They are labelled accordingly and are not re-verified live.

## 1. Formula 186 vs 192 — reconciliation

| Catalogue | Count | Evidence |
|---|---|---|
| Deployed Quant Agent snapshot (4 Dec 2026) | **186 registered / 134 evaluated / 52 unavailable** | `docs/nexus-quant-agent-bridge.md:35`, production task `5a425a93-1535-4da1-a6a0-95bb9bc5841b`, `WARMUP_REQUIRED` |
| Source at Batch45 | **192 registered**, public BTC/ETH M5 fixture 192/142 active | `docs/quant-formula-coverage-audit.md:734` |
| Delta | **6** | Batch42 (2) + Batch43 (1) + Batch44 (2) + Batch45 (1) |
| Current canonical branch | **200 registered / 144 active** on checksum-verified public fixture | `research/python/output/batch1_public_report.json`, `test/quant-batch1-public-data.test.js:251` — Batches 46–48 added after `develop` merge |

The six-formula delta is a **deployment drift**, not a missing implementation: all six are registered by `registerDefaultFormulas` in both the browser engine (`src/quant/quantEngine.ts`) and the Edge engine (`supabase/functions/nexus-quant-agent/quant/quantEngine.ts`), and the new parity test asserts byte-identical ID ordering (200 = 200). No formula was added or removed to make counts look aligned.

## 2. The six differing formulas

| ID | Batch | Role / weight | Minimum input | Output contract | Tests | Runtime availability |
|---|---|---|---|---|---|---|
| `total_least_squares_hedge_ratio_sizing` | 42 | SIZING / 0.7 | 256 aligned log returns = **257 closed candles**, exact timestamps | dimensionless hedge magnitude [0,1], non-directional | `test/quant-formula-batch42.test.js` | Previously **never evaluable**: runtime supplied ≤250 candles. Fixed in this audit (fetch cap 300). Public 250-candle fixture still correctly reports null. |
| `rolling_beta_hedge_ratio_sizing` | 42 | SIZING / 0.6 | same 257 candles, 60-return rolling β | bounded [0,1], non-directional | same | Same as above. |
| `phillips_perron_stationarity_risk_filter` | 43 | RISK_FILTER / 0.8 | 100–250 log-price observations, Newey–West HAC | [0,1] stationarity risk | `test/quant-formula-batch43.test.js` | Active on public fixture (raw 0.2326713099). |
| `zivot_andrews_stationarity_risk_filter` | 44 | RISK_FILTER / 0.8 | 120–250 observations, Model C with lagged level + full covariance | [0,1] | `test/quant-formula-batch44.test.js` | Active (raw 0.8323212452). |
| `har_realized_volatility_signal` | 44 | SIGNAL / 0.7 | 142–250 returns, HAR(1,5,22) | bounded signal, fails closed on degenerate fit | same | Active (raw 0.4730189954, normalized 0). |
| `dcc_garch_correlation_risk_filter` | 45 | RISK_FILTER / 0.85 | 100–250 timestamp-aligned returns, 2–8 assets | `1 - mean|ρ|`, [0,1] | `test/quant-formula-batch45.test.js` | Active (raw 0.1056787635). |

### Registered but not actually callable at runtime

- **Before the fix:** both Batch42 SIZING formulas were registered in the Edge engine and counted toward the 192/200 registry, but `strictSeries()` rejected every payload because the agent fetched `limit=250` candles while the formula requires 257. They were "phantom" entries in every live evaluation. This is the only proven case of a registered formula being structurally unable to execute.
- **Deployment drift:** the six formulas above are absent from the deployed 186-formula runtime. No source change can fix that; it requires an approved Edge deployment.
- **Legitimately unavailable (do not "fix"):** 56 of 200 formulas return `raw:null` on the public fixture because required contracts are absent — depth history, aggTrade flow, option chain/IV, liquidation/force-order data, strategy equity/paper trade log, or stricter statistical fit guards. Batches with 0 active on that fixture: 15, 17, 19, 20, 21, 22, 26, 27, 28, 30, 31, 34, 35, 38, 42 (pre-fix), 47 (partial), 48 (partial). These remain BLOCKED_INPUT by design.

## 3. Proven bug fixed

`supabase/functions/nexus-quant-agent/index.ts` fetched `limit=250` and truncated parsed candles with `slice(-250)`, while `quantFormulaBatch42.ts:21,32` requires `MIN_RETURNS=256` → at least 257 candles. Fix: a single `CANDLE_FETCH_LIMIT = 300` drives all three kline requests and the parser cap. The formula's own threshold was **not** changed; more data is supplied instead. Regression test: `test/quant-runtime-parity.test.js` asserts `limit >= MIN_RETURNS + 1`, that no `limit=250` remains, and that the parser cap shares the constant.

Also added: an engine-parity regression test that dynamically loads both `src/quant/quantEngine.ts` and the Edge engine and asserts identical 200-ID catalogues — this catches future "registered in source, missing at runtime" drift. A ledger observability/replay contract test asserts `ict_decision` reporting, the closed-candle unique index and idempotency key, `on conflict do nothing`, `existing` replay status, lease/fencing checks, reason codes and forced RLS.


## 3A. Cross-scan duplicate protection

The initial implementation deduplicated by ICT result ID, which did not prevent two scans of the same symbol/timeframe/closed candle from creating separate tasks and proposals. PR #393 now uses a stable key over symbol + timeframe + closed-candle epoch milliseconds + engine version, checks the same tuple before enqueue, and enforces a unique ledger index over that tuple (including a null-candle sentinel). The disposable smoke creates a second ICT result ID for the same closed candle and verifies that no second Quant task/proposal is created; it also proves an old M5 candle is not enqueued. This protects repeated scans and overlapping worker ticks without suppressing a genuinely new closed candle.

## 4. Causes of NO_SIGNAL

`signal.js` (fail-closed, unchanged) emits `NO_SIGNAL` when any non-history gate fails:

| Blocker | Exact condition | Interpretation for the observed outputs |
|---|---|---|
| `DIRECTION_NOT_CONFIRMED` | NEUTRAL or `abs(compositeAlphaScore) < 0.65` | Most likely dominant cause. Public-fixture composite scores are far below 0.65; `riskGate = 0.5 + 0.5*riskStrength` damps them further. |
| `RISK_FILTER_REJECTED` | `riskFilterStrength < 0.6` | Plausible when many risk formulas return low/no values; 52 unavailable formulas in the deployed snapshot reduce coverage. |
| `SPREAD_FILTER_REJECTED` | `spreadBps > 10` | Microstructure filter on sampled book. |
| `ORDERBOOK_LIQUIDITY_REJECTED` | `totalDepthUsd < 250000` | Top-100 depth requirement. |
| `MARKET_DATA_STALE` | closed-bar age outside `[-30s, 2*interval]` | Late worker or stale candle. |
| `TRADE_PLAN_INPUTS_UNAVAILABLE` | `atr <= 0` or mid price invalid | Missing ATR/ticker. |
| `TICK_SIZE_UNAVAILABLE` | no `PRICE_FILTER.tickSize` from `exchangeInfo` | PR #392 records the deployed Edge source is behind and does not pass tickSize — deployment drift, not a threshold bug. |
| `TICK_SIZE_ROUNDING_COLLAPSE` | rounded SL/TP ordering invalid | Correctly rejects degenerate tick sizes. |
| `FORMULA_COVERAGE_INSUFFICIENT` | evaluated < 55% of registered | 134/186 and 144/200 both pass, so not the observed cause. |

ICT `NO_SIGNAL` is a **different** signal: it comes from `ict.js` confluence checks (recorded disposal smoke used `ICT_CONFLUENCE_INCOMPLETE`). The 554 ICT `SIGNAL_READY` rows are scanner outputs, not Quant decisions and not trade plans. The three vocabularies (`SIGNAL_READY`, `RESEARCH_SIGNAL`/`NO_DIRECTION`, `SIGNAL_CONFIRMED`) are now reconciled by the PR #393 decision ledger, which maps them with explicit reason codes.

## 5. Causes of WARMUP_REQUIRED

- `samples` in `quantEngine.ts:1037` is the length of the per-formula rolling history window (`zWindow = 120`), not the candle count. It grows by one only when `isNewSourceBar` is true and `nexus_save_quant_formula_history` persists the bar.
- `signal.js:53-57` requires `historyReadyCount >= max(30, ceil(evaluatedCount * 0.55))`, where `historyReadyCount` counts evaluated formulas with `samples >= warmupBars (20)`. On a fresh symbol/timeframe this is 0, so `WARMUP_REQUIRED` is expected until about 20 distinct closed bars have been processed (M5 ≈ 100 minutes, H1 ≈ 20 hours, W1 ≈ 20 weeks).
- A formula returning `raw:null` never accumulates history, so blocked/lookback-heavy formulas prolong warmup — another reason not to fake values.
- `nexus-quant-agent/index.ts:158-161` has an independent warmup definition (`MIN_READY_SIGNAL_FORMULAS=20`, weight coverage 0.5) producing `snapshot.signal_state = WARMUP_REQUIRED` and `direction = NOT_EMITTED`. The two definitions can disagree; this is documented, not silently changed.
- Recorded production snapshot: 186 registered / 134 evaluated / 52 unavailable → `WARMUP_REQUIRED`, no directional signal (`docs/nexus-quant-agent-bridge.md:35`).

## 6. Remaining PO backlog

1. **PO-0 / HIGH** — real Division 01 and 05 decisions on PR #393 (none received; no APPROVE/REQUEST CHANGES/BLOCK recorded).
2. **PO-1 / HIGH** — BOS approval for staging migration 0021 + Edge worker/scheduler deploy; production still lacks the migration and RPCs.
3. **PO-1 / HIGH** — approved deploy to fix missing `PRICE_FILTER.tickSize` in the live Quant Agent. Do not lower thresholds to compensate.
4. **PO-2 / MEDIUM** — recompute 1R/2R/3R in SQL from persisted prices rather than trusting the payload `risk_reward` field; validate `tick_size` and proposal expiry.
5. **PO-2 / MEDIUM** — real Edge worker crash/restart and duplicate-tick fault injection; SQL smoke already covers fence/replay only.
6. **PO-2 / MEDIUM** — reconcile engine-version label `quant-engine-b45-v1` with the current 200-formula catalogue. Bumping it resets persisted history and would extend `WARMUP_REQUIRED`, so this needs an explicit decision, not an automatic edit.
7. **PO-3 / LOW** — read-only UI/NEXES action to display ledger decisions and reason codes; only a static observability contract is asserted today.
8. **PO-3 / LOW** — Hostless `DATA_DIR`/EROFS restart proof and real Chromium E2E desktop/mobile.

No claim is made that trading automation is complete: a ledger ACCEPTED row proves only a proposal contract.
