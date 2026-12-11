# Paper Trading MVP — RADAR AI V2 (afe development branch)

Status: **implemented and locally tested; NOT activated, NOT deployed, NOT live.**
This document is the single source of truth for the virtual-balance configuration and the
first simulation evidence.

## Scope and safety boundary

| Control | Value | Notes |
| --- | --- | --- |
| Account type | Virtual paper account | `radar-paper-virtual-001`; no Binance balance is read |
| `paper_only` | `true` | Enforced by `validatePaperMvpConfig` and SQL CHECK constraints |
| `live_trading` | `false` | Fail-closed validator and state hydration |
| `execute_trade` | `false` | No order API exists in this code path |
| `withdraw` | `false` | No withdrawal capability |
| `autonomy_stage` | `1` | Never raised |
| `daily_budget_usd` | `0` | Unchanged; no spend |
| Exchange / testnet orders | `0` | No Binance call of any kind; public klines only |
| Kill switch | Owner-controlled | Local simulation store is isolated; production controls untouched |

The driver imports the existing `QuantFormulaEngine`, `PaperExecutionEngine`, `PaperTaskRunner`,
`MemoryWorkerRpc`, `PaperDurableStore`, `PaperExecutionEngine.hydrate()` and accounting helpers.
It adds only an isolated staged-exit layer; it does not duplicate the ICT → Quant → Proposal
flow, the task queue, or the atomic paper ledger RPC.

## Explicit virtual balance (`src/paper/mvp-config.mts`)

| Field | Value |
| --- | --- |
| `starting_equity_usd` | **10,000** virtual USD |
| `max_exposure` | 0.10 → max 1,000 USD gross notional per position |
| `leverage` | 3 (isolated margin) |
| `fee_bps_per_side` | 4 |
| `slippage_bps_per_side` | 1 (adverse on entry and exit) |
| `signal_threshold` | 0.65 absolute composite alpha score |
| `stop_loss_pct` | 2% from entry |
| `TP1 / TP2 / TP3` | +2% / +4% / +6% (LONG; mirrored for SHORT) |
| Partial close fractions | 30% / 30% / 40% |
| `max_risk_per_trade_pct` | 1% of virtual equity (100 USD) |

Any deviation from the safety fields above aborts startup with `PAPER_MVP_UNSAFE_CONFIG`.

## Data source (Rp0 / free)

- `https://data-api.binance.vision/api/v3/klines` — public Binance **spot** klines, no key.
- Symbols: BTCUSDT, ETHUSDT. Timeframes: M15, M30, H1, H4. 250 closed candles per request.
- Production NEXUS uses public USDM futures (`fapi.binance.com`); this environment cannot reach
  that host, so the simulation uses the public spot endpoint and records the difference in the
  run report. Nothing is fetched from a private account.

## Pipeline actually executed

`public klines → QuantFormulaEngine warm-up/evaluation → validated proposal (direction + score)
→ evaluatePaperRisk → PaperTaskRunner (claim/lease/heartbeat/finish/idempotency) →
PaperExecutionEngine virtual fill → staged SL/TP1/TP2/TP3 monitor → local durable ledger +
PostgreSQL migration path → accounting (fee, slippage, realised/unrealised PnL, virtual cash/equity)`

The driver can also consume the existing ICT → Quant → Proposal ledger directly: a JSON export of
`nexus.quant_ict_quant_decisions` with `decision_status='ACCEPTED'`, empty `reason_codes`, a valid
`trade_plan` (`reference_entry`, `stop_loss`, `tp1`, `tp2`, `tp3`) and the Quant safety contract is
normalised by `src/paper/proposal-source.mts`. REJECTED decisions, invalid geometry or a safety
contract with orders/live/withdrawal enabled are refused before any virtual order exists.

A cycle with no validated proposal produces **no intent and no fill**; the runner reports
`no_action` / `NO_VALIDATED_PROPOSAL` rather than inventing a signal.

## How to run

```bash
node --no-warnings scripts/paper-mvp.mjs --mode=scan
node --no-warnings scripts/paper-mvp.mjs --mode=run --dir=./data/paper-mvp/latest
node --no-warnings scripts/paper-mvp.mjs --mode=drill --variant=tp --dir=./data/paper-mvp/drill-tp
node --no-warnings scripts/paper-mvp.mjs --mode=drill --variant=sl --dir=./data/paper-mvp/drill-sl
node --no-warnings scripts/paper-mvp.mjs --mode=report --dir=./data/paper-mvp/drill-tp
```

`--mode=run --proposal-file=FILE` accepts an externally validated proposal JSON with an optional
`marks` array; this is the intended path for a future BOS-approved paper activation with a real
validated quant proposal. A file with unsafe flags or invalid SL/TP levels is rejected.

## First simulation (11 December 2026)

### Real public data — no trade (correct fail-closed result)

Eight combinations were warmed and evaluated over 130 bars each. None produced a directional
signal with `|score| >= 0.65`; all ended `NEUTRAL`. Best observed absolute score was **0.490121**
(ETHUSDT/M30). Because no proposal passed validation, **0 trades, 0 virtual orders, 0 exchange
calls** were created. Full evidence: `data/paper-mvp/run-public/run-report.json` in the feature
worktree, and the `observations` array below:

| Symbol | TF | Latest price | Latest score | Max abs score | Candidates |
| --- | --- | --- | --- | --- | --- |
| BTCUSDT | M15 | 46853.25 | 0.216266 | 0.400792 | 0 |
| ETHUSDT | M15 | 1456.24 | 0.200996 | 0.368129 | 0 |
| BTCUSDT | M30 | 46946.51 | 0.061883 | 0.439530 | 0 |
| ETHUSDT | M30 | 1459.47 | 0.167169 | 0.490121 | 0 |
| BTCUSDT | H1 | 46946.51 | -0.082537 | 0.380039 | 0 |
| ETHUSDT | H1 | 1459.47 | 0.015195 | 0.372963 | 0 |
| BTCUSDT | H4 | 46946.51 | -0.052954 | 0.380038 | 0 |
| ETHUSDT | H4 | 1459.47 | 0.129341 | 0.362489 | 0 |

### Technical drill (explicit fixture, NOT a real signal)

`--mode=drill` uses a clearly labelled `TECHNICAL_DRILL_FIXTURE` with reference price 100. It is a
regression/integration proof of the accounting path, never a trading claim.

- LONG entry: reference **100**, adverse execution **100.01**, quantity **9.99900009999**,
  notional **1,000**, margin **333.3333**, leverage 3, entry fee **0.40**, entry slippage **0.09999**.
- Levels derived from the actual entry: SL **98.0098**, TP1 **102.0102**, TP2 **104.0204**,
  TP3 **106.0306**.
- Exits: TP1 @ **102.0999** fee 0.1225 slippage 0.03; TP2 @ **104.08959** fee 0.12489502
  slippage 0.03122688; TP3 @ **106.08939** fee 0.16972605 slippage 0.04243576.
- Ledger: realised PnL **+41.97430429**, total fees **0.81711657**, total slippage **0.20427958**,
  virtual cash/equity **10,041.97430429**, `balanced=true`.
- SL drill: exit @ **98 - 1bp**, realised PnL **−20.98790201**, fees **0.79192161**,
  slippage **0.1979802**, virtual equity **9,979.01209799**.

## Known limitations (not hidden)

1. The underlying `PaperExecutionEngine` models one full TP/SL; the staged layer is the exit
   authority for partial closes. The engine's own in-memory position is intentionally left open
   after staged closes. Reconciling engine state with partial closes is a deferred task.
2. The production Supabase migration has **not** been applied and no Edge Function/scheduler/worker
   has been deployed or enabled. `NEXUS_PAPER_WORKER_ENABLED` was not set.
3. No Divisi 01/05 manual sign-off yet; automated self-review, tests, PostgreSQL smoke and secret
   scan were performed under the active temporary QA override.
4. `RESEARCH_SIGNAL` from the live quant agent is research-only; no walk-forward/OOS acceptance
   claim is made. A proposal file must come from an authorised validated source before any future
   activation.

## Tests

- `test/paper-mvp.test.js`: 9/9 pass (security flags, SL/TP validation, partial TP, SL,
  idempotency, restart recovery, runnable-drill integration, ICT→Quant decision adapter, regression).
- Full `npm test`: 745/745 pass on develop `1100371e`.
- Strict TypeScript (`tsc --noEmit -p tsconfig.json`): clean.
- PostgreSQL 18.7 full migration chain + `20261211_0011` smoke: 40/40 SQL files pass.

## Review request

- **Divisi 01 (Security & Reliability):** review safety flags, no-exchange path, SQL RLS/revokes,
  append-only history, idempotency and kill-switch/autonomy boundaries.
- **Divisi 05 (QA/Testing/DevOps):** review staged-exit accounting, ledger reconciliation,
  restart recovery and exact-head CI wiring.

Manual divisional review: **not performed (temporary override)**; findings are requested
asynchronously and do not gate the isolated, disabled code.
