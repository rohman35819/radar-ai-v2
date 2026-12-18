# Paper Trading persistent data & NEXUS Learning — 18 December 2026

Status: **BLOCKED**. Code and disposable-DB proof only. Independent QA finding fixed: `max_drawdown_usd` now uses `max(peak - running)` over closed trades ordered by `created_at` (positive magnitude), asserted against a losing trade in the smoke test; leverage rules are cross-checked against `requiredMarginPercent` in `validateSymbolRule`.

No production migration/deploy, no threshold/strategy/control change, no order, Rp0.

## Audit of existing implementation (no duplicate system)

Existing: `nexus.paper_accounts`, `paper_intents`, `paper_orders`, `paper_positions`, `paper_fills`, `paper_ledger` (`20261205_0009`), staged-exit ledger (`20261211_0011`), and NEXUS read actions in `supabase/functions/nexus-chat/index.ts` (`evaluation_report`, `skill_catalog`, `quant_ict_scan_history`). Migration `20261218_0024` is **additive**: it reuses those tables as the execution ledger and adds only the missing learning data classes.

## New durable data classes

| Table | Contents | Separation |
|---|---|---|
| `nexus.paper_learning_signals` | signal state/direction, composite/risk, `market_context`, `formula_ids`, `strategy_version`, `engine_version` | raw signal + market context at creation time |
| `nexus.paper_learning_positions` | side, leverage, notional, initial/maintenance margin, liquidation price, SL/TP1/TP2/TP3, `raw_input` | simulation result, linked to signal |
| `nexus.paper_learning_events` | ENTRY / TP1 / TP2 / TP3 / SL / LIQUIDATION / FUNDING / FEE with fee, slippage, funding, PnL | event history, append-only |
| `nexus.paper_learning_evaluations` | evaluation `scope`, `metrics`, `sample_count`, `generated_at` | evaluation, separate from raw/result |
| `nexus.paper_learning_recommendations` | recommendation + rationale, status fixed to `PROPOSED` | NEXUS recommendation, never auto-applied |

All five tables: RLS enabled **and forced**, all direct DML revoked from `public/anon/authenticated/service_role`; writes only through service-role RPCs with `on conflict (provenance_ref) do nothing`. A trigger blocks direct history mutation; only `nexus_close_paper_position` may transition a position from OPEN to CLOSED/LIQUIDATED. Restart safety is proven by replaying the same provenance refs (idempotent `existing` status) and by the JSON round-trip test in LEV-05.

## NEXUS safe read access

`public.nexus_paper_learning_report(p_owner_subject, p_symbol, p_timeframe, p_limit)` is granted to `authenticated`/`service_role` only, never `anon`. Every new table carries `owner_subject`; all write RPCs validate it against the parent row and every report subquery filters on it, so a direct PostgREST call as `authenticated` with a different subject sees no data. The smoke test asserts zero counts for `owner-other`. It returns win rate, expectancy, profit factor, max drawdown, sample count, per-symbol/timeframe/strategy/side/leverage breakdowns, recent signals (with strategy/engine versions), recent evaluations and recent recommendations. `nexus-chat` exposes it as action `paper_learning_report` with validated filters, owner scoping and `execution_mode: SIMULATION_READ_ONLY`. No account, order or withdrawal data is reachable through this path.

## Leakage prevention and proposal-only rule

- `market_context` is stored at signal creation time; evaluation must use only information available up to that timestamp. The strategy-validation backtest uses 140-bar warmup and a 12-bar forward horizon and never feeds future bars into the signal (see `docs/quant/quant-strategy-validation-20261218.md`).
- Recommendations are constrained to `status = 'PROPOSED'`; there is no RPC to apply one to a threshold, strategy, Kill Switch, Autonomy Stage or safety flag. Any change still requires explicit BOS approval.
- Periodic evaluation is a documented NEXUS read operation (`paper_learning_report`) plus service-role `nexus_record_paper_evaluation`; no autonomous scheduler is claimed or activated.

## Evidence

- Local disposable PostgreSQL 16 chain: all 36 existing migrations applied, then `20261218_0024` applied cleanly; smoke test `BEGIN ... DO ... ROLLBACK` PASS (privilege boundaries, RLS, idempotent replay, status transition, duplicate protection, metric completeness).
- JS contract tests PL-01..PL-05: 5/5 pass.
- CI steps added to apply and verify the migration on the exact PR head and post-merge.

## Safety / remaining blocker

Paper Trading stays BLOCKED: there is still no genuine signal at the unchanged 0.65/0.60 gates, so no simulated position or evaluation row is fabricated. Production migration and Edge deploy remain BOS-gated.
