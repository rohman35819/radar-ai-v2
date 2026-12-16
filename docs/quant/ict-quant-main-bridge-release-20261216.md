# Hambatan 1 — selective release package into `main` — 16 December 2026

This is a **selective hotfix** from `main` `527e36db1dafbcf45f279ca387804c3a94c8930d`, not a divergent bulk merge of `develop`. It carries only the ICT → Quant → Risk Decision → Proposal Ledger bridge contract, its prerequisite schema, tests and evidence. No production migration, Edge deploy, control, capability, threshold, order or withdrawal change was executed. Rp0.

## Exact source

- Source of bridge logic: `develop` `e2508e7c383810152ac1c7db9fef8a109e6955c5`.
- Original bridge: PR #393 / `70155d0be3f73e51a7387e54a9b7a7222f19b445`.
- Risk hardening: PR #434 / `af09c54f95f5bd8d99070f3c26bdc8610f2b4614`.
- Selective hotfix branch: `hotfix/ict-quant-bridge-main-20261216`.

## Migrations (verified names and hashes)

| File | SHA-256 |
|---|---|
| `supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql` | `ab9c3f0f3d7441512b85f7e037999f1c18dc1b3bbe10f1787d6c4dc24a61c770` |
| `supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql` | `0114d607bc80cdbc225d2ca7dac9b13829e5da55afdc7c19c806ab1e31ce3aa4` |
| `supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql` | `9dcb6ce2432ba9054b240281d9dd327639f88c8540532e6f56efe6991995c56a` |

Full SQL and audit are in `docs/quant/ict-quant-migration-manifest-20261216.md` and `docs/quant/ict-quant-migration-audit-20261216.md`. Rollback: `supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger_rollback.sql`.

## Schema / permission impact

- Adds private table `nexus.quant_ict_quant_decisions` with RLS enabled+forced, direct access revoked from all roles, and two service-role-only RPCs (`nexus_enqueue_due_ict_quant_tasks`, `nexus_record_ict_quant_decision`).
- Adds columns `notional_usd`, `quantity`, `risk_snapshot` and richer fail-closed validation to the decision RPC; no new privilege, no execution path.
- Foreign keys to ICT scan results and tasks with `ON DELETE RESTRICT`. No trigger added; audit rows are written explicitly.
- Quant thresholds 0.65/0.60 unchanged; Kill Switch, Autonomy Stage, `paper_trade`, `execute_trade`, `withdraw` unchanged.

## Code contract

- `supabase/functions/nexus-agent-runtime/index.ts`: passes `ict_result_id` through the leased `quant.analyze` task, calls the fenced decision RPC, and records `ict_decision` in task output. `main`-only read-only Testnet preflight behaviour is preserved.
- `supabase/functions/nexus-quant-agent/*`: env-configured public Futures source, fail-closed gates, W1 support and real public-data validation.
- TS/SQL contract parity is asserted by `test/ict-quant-risk-ledger.test.js` and the executable proof.

## CI and evidence

- `.github/workflows/ict-quant-bridge-proof.yml`: applies the 30-step prerequisite + bridge chain on disposable PostgreSQL 16, runs `ICT_RISK_LEDGER_PROOF`, then rollback → 0021 smoke → re-apply → proof.
- Local disposable PostgreSQL 18.7: 30 migrations applied, proof PASS, rollback PASS, re-apply PASS.
- `npm test`: 300 tests, 298 pass, 0 fail (2 skipped on `main` baseline).
- Independent QA (separate session) verdict: PASS; four low findings already addressed on `develop`.

## Production package (gated — not executed)

1. Commit: exact head of this hotfix PR after approval/review.
2. Migrations: the three files above, in order 0021 → 0022 → 0023.
3. Edge Functions to deploy from the same commit: `nexus-agent-runtime`, `nexus-quant-agent` (JWT verification must remain enabled).
4. Commands, preflight, post-deployment read-only verification, stop conditions, full rollback and recovery: `docs/quant/ict-quant-production-activation-runbook-20261216.md`.
5. Backup: `pg_dump -Fc` before any apply; restore only with BOS-approved DBA.

## Safety

No production access was used. No private Binance account, order, testnet order, withdrawal, live trading, paid service, Kill Switch or Autonomy Stage change. `paper_trade=false`, `execute_trade=false`, `withdraw=false` remain intact.
