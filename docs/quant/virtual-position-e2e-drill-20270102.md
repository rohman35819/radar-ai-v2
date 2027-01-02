# Non-Production E2E Virtual Position Drill — 2 January 2027

**Scope:** disposable local PostgreSQL + public read-only market data only. **No production DB, no Edge deploy, no exchange order (Testnet or live), no withdrawal, Rp0.** `paper_trade=false`, `execute_trade=false`, `withdraw=false` in production remain unchanged; the synthetic paper fixture exists strictly inside a rolled-back transaction in a disposable database.

## Prerequisites
- Branch `fix/prod-runtime-quant-retry-20270102` exact head `24e145e732705361ca042cbbfc08c4e72bc31b74` (deployed production source `dd1b55f` + bounded retry/reason-code reconciliation).
- Disposable PostgreSQL with the canonical `nexus` + paper ledger migration chain from `.github/workflows/test.yml` (all `supabase/nexus-migrations/*.sql` steps through `20261216_0024_paper_mvp_worker_account_monitor.sql` and its smoke).
- `RADAR_TEST_PG_URL` pointing to `127.0.0.1` disposable database only (script refuses any other host).

## Procedure
```bash
export RADAR_TEST_PG_URL='postgresql://radar_test@127.0.0.1:<DISPOSABLE_PORT>/<DISPOSABLE_DB>'
node --no-warnings scripts/quant-virtual-position-e2e-drill.mjs
```

## Three verified stages
1. **Real signal gate (public data, read-only):** runs `scripts/quant-agent-execution-proof.mjs BTCUSDT M5` on the real allowlisted public proxy; asserts `safety.*` all false, asserts `0` virtual plans / `0` fills / `0` ICT decisions in the disposable DB. With real BTC M5 data on 2 Jan 2027 (`as_of=2027-01-02T04:35:00.000Z`), result was `NO_SIGNAL` / `NEUTRAL`, score `-0.3368 < 0.65`, risk `0.5262 < 0.60`, blockers `DIRECTION_NOT_CONFIRMED`, `RISK_FILTER_REJECTED`, `trade_plan=null`. **No virtual position is created when the real gate fails.**
2. **Mechanical virtual ledger (synthetic fixture, `SYNTHETIC_MECHANICAL_ONLY_NOT_A_REAL_SIGNAL`):** runs `supabase/nexus-migrations/tests/20261216_0024_paper_mvp_worker_account_monitor_smoke.sql` inside `begin; ... rollback;`. Proves `nexus_paper_mvp_open_plan_with_fill`, idempotent replay, fencing/stale-worker rejection, monitor marks, staged exits, kill switch, and virtual account state. **Not a real signal; no persistent rows after rollback; 0 exchange orders.**
3. **ICT → Quant risk-sized proposal (real ICT public data, no execution):** runs `scripts/ict-quant-risk-ledger-proof.mjs` which proves `nexus_record_ict_quant_decision` persistence, fencing and rejection reasons. **Proposal-only; 0 paper fills, 0 exchange orders.**

## Interpretation for BOS
- The virtual-position mechanics are proven on disposable infrastructure, and the real-data gate properly stops with 0 plans/fills.
- Production virtual-position E2E remains **BLOCKED**: it requires a genuine `ACCEPTED` signal at unchanged 0.65/0.60 (currently 0 per SELECT-only audit `53250674117`), plus explicit BOS approval for paper worker activation. No threshold, strategy or safety flag was changed to force a signal.
