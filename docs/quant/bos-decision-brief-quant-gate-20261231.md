# BOS Decision Brief — Quant Gate Production Activation & Proxy W1 Allowlist — 31 December 2026

**Status: PREPARED ONLY — NOT MERGED TO MAIN, NOT DEPLOYED, NOT ACTIVATED. Awaiting explicit BOS decision.**
Rp0, read-only for production, no threshold/strategy/risk/Kill Switch/Autonomy Stage/RLS/permission change, `paper_trade=false` (Quant Agent), `execute_trade=false`, `withdraw=false`, 0 live/testnet order.

## Verified current state (READ-ONLY `6fb0642e`, 31 Dec)
- `runtime_controls`: `worker_enabled=true`, `paused=false`, `kill_switch=false`, `autonomy_stage=1`, `daily_budget_usd=0`, `max_concurrency=1`, `updated_by=BOS`; pg_cron `* * * * *` active.
- `tasks`: 15.663 total / 6.374 dead_letter (`quant.analyze` succeeded stalled 4.450; last 2.176 new tasks 100% dead_letter); `quant_ict_scan_results` 23.804 / 6.688 `SIGNAL_READY`; `quant_ict_quant_decisions` **0**; `paper_mvp` 1 account / **0 plans / 0 fills**; `quant_research_evaluations` 75/75 distinct provenance.
- `main` `1e6402ac652e49a0201abf39be2e309f8a3efa5b`, `develop` `073137d038ad8015e56f667471d38169226501ad` (snapshot-time; `d607befec...` at QA).

## Root causes already fixed in isolated, tested code (NOT deployed)
| # | Deliverable | Fix | Evidence / QA |
|---|---|---|---|
| A | PR #511 (`nexus-agent-runtime`) + PR #514 (`nexus-agent-runtime`) | Env-configured allowlisted futures source (no hardcoded `fapi.binance.com`), W1 allowed in `quant.analyze`, bounded 25-symbol rotating multi-symbol universe via per-symbol `ticker/24hr` (works on current proxy without proxy change) | Exact-head CI `52736539347`/`52736548645`/`52736548595` + `52830808565`/`52830817265`/`52830817093` SUCCESS; independent Divisi 01/05 PASS_WITH_FINDINGS; real public validation: 25/25 tickers OK, candidates BTC/ETH/ZEC/XRP/BNB, 0 genuine Quant `SIGNAL_READY` at unchanged 0,65/0,60 |
| B | This `hotfix/proxy-w1-interval-20261231` branch (from `main`) | Add `'1w'` to `lib/quant-binance-proxy.js` INTERVALS (7 intervals, read-only public klines, limit ≤500 unchanged) + regression test | `node --test test/quant-binance-proxy.test.js` 4/4 PASS; full `main` suite 309 pass/0 fail/2 skipped; CI exact-head `01b22b85`: tests `52833115889`/`52833102865` SUCCESS (309 pass/0 fail/2 skipped), Gitleaks/Trivy `52833115912` SUCCESS; `proof` `52833116074` FAIL (`enqueued=0`) from pre-existing W1 fixture age 16.9 days > 14-day enqueue window, unrelated to the 1-line diff — not relabeled as pass |

## What BOS approval would authorize (single decision)
1. **Deploy `nexus-agent-runtime`** from PR #511 + #514 with server-only env `RADAR_BINANCE_FUTURES_BASE` (allowlisted Hostless proxy base) and `RADAR_BINANCE_FUTURES_MODE=proxy` — no credentials in code/chat.
2. **Deploy Hostless app with the W1 proxy allowlist hotfix** (branch B), enabling live `/fapi/v1/klines?interval=1w` for ICT W1.
3. Optionally approve a **separate, explicitly pre-registered strategy/threshold policy track** — this brief does **not** propose any threshold or strategy change.

## Expected outcome & honest limitation
After approval/deploy, the worker should stop dead-lettering new tasks, rotate across 499 eligible USDT-M perpetuals in bounded 25-symbol slices, and support live W1 klines. **This does NOT guarantee a genuine signal at unchanged 0,65/0,60**: 9 free-public-data alpha tracks + RCC-1 are NO-GO and real multi-symbol validation produced 0 `SIGNAL_READY` with dominant `DIRECTION_NOT_CONFIRMED` / `RISK_FILTER_REJECTED` / `ORDERBOOK_LIQUIDITY_REJECTED`. Paper Trading stays **BLOCKED** until a genuine `ACCEPTED` and production virtual-position E2E exist.

## Rollback / risk controls
Revert the two worker commits and redeploy previous known-good `nexus-agent-runtime` / Hostless `1e6402ac`; no DB migration, RLS/grant/permission change, trading/withdrawal flag change or data deletion. Both changes are additive and read-only public market data; failure returns fail-closed `FUTURES_BASE_NOT_CONFIGURED` or `INVALID_QUANT_BINANCE_INTERVAL`.

## Independent QA on draft PR #517 (separate sessions; self-review excluded)
- Divisi 01 (`ses_d3751cdd2ffe6Q90eypCsO5tnH`, `2026-12-30T20:42:19Z`) **PASS_WITH_FINDINGS**: 1-line allowlist safe, no credential/private/order/withdrawal path, no production change; F1 whitespace churn + F2 stale brief CI + F3 proof expiry.
- Divisi 05 (`ses_d37519de2ffeJBaj414wvJXAMi`, `2026-12-30T20:41Z`) **PASS_WITH_FINDINGS**: 4/4 proxy tests, 309/309 main suite, exact URL for `1w` verified, proof failure root cause = static W1 fixture `2026-12-15` last closed candle `2026-12-13T23:59:59.999Z` older than 14-day enqueue window (deterministic time expiry, not API flakiness), unrelated to diff; P2 whitespace churn, P3 stale brief.
- Remediated: reverted `public/trading.js` whitespace churn, updated brief CI/develop SHA/proof root cause. **Proof blocker resolved:** refreshed real public W1 klines fixture from `develop` #510 (`sha256 299-d6004254...`, fetched `2026-12-30T10:39:30Z`, last closed candle `2026-12-27`) into this hotfix branch (`25956634`); **all exact-head checks now PASS** on `25956634cfacb2f427f2f8455faa32659d8ecfd1`: `proof` `52877237721`, tests `52877232152`/`52877237732`, Gitleaks/Trivy `52877237615`, branch policy `52877237732`. **QA readiness complete; merge/deploy still strictly conditional on explicit BOS approval; no merge/deploy performed.**

## Next action
**BOS decision required:** approve (or decline) deployment of the tested worker + W1 proxy allowlist, and separately decide on a pre-registered strategy/threshold track. Until approval, status remains **BLOCKED**, production untouched, Rp0.
