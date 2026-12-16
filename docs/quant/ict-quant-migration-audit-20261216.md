# ICT → Quant → Risk → Proposal migration audit — 16 December 2026

Scope: read-only audit of the exact migration files that form the Hambatan 1 bridge on `develop` `8fa5aa1363925c58b72875b1bf458b5bb86198f9`. No production apply, Edge deploy, permission, control or capability change was performed. Hashes and verbatim contents are in `docs/quant/ict-quant-migration-manifest-20261216.md`.

## 1. Provenance

| Item | Value |
|---|---|
| Bridge origin | PR #393, commit `70155d0be3f73e51a7387e54a9b7a7222f19b445`, `feat(quant): add ICT-to-Quant proposal ledger bridge` |
| Risk-ledger hardening | PR #434, commit `af09c54f95f5bd8d99070f3c26bdc8610f2b4614` |
| Documentation record | PR #435, commit `8fa5aa1363925c58b72875b1bf458b5bb86198f9` |
| 0021 | `supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql`, SHA-256 `ab9c3f0f3d7441512b85f7e037999f1c18dc1b3bbe10f1787d6c4dc24a61c770` |
| 0022 | `supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql`, SHA-256 `0114d607bc80cdbc225d2ca7dac9b13829e5da55afdc7c19c806ab1e31ce3aa4` |
| 0023 | `supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql`, SHA-256 `9dcb6ce2432ba9054b240281d9dd327639f88c8540532e6f56efe6991995c56a` |

## 2. Order and dependency audit

Correct required order: **0021 → 0022 → 0023**.

- 0021 creates `nexus.quant_ict_quant_decisions`, the enqueue RPC and the decision RPC. It must be first.
- 0022 `CREATE OR REPLACE`s only `nexus_enqueue_due_ict_quant_tasks`, adding W1 and preserving runtime-control guards. It depends on the table created by 0021 (`already_decided` check) and must follow 0021.
- 0023 adds three columns with `ADD COLUMN IF NOT EXISTS` and `CREATE OR REPLACE`s only `nexus_record_ict_quant_decision` with the same signature. It must follow 0021; otherwise the `ALTER TABLE` and function body cannot compile. It does not touch the enqueue function from 0022.

Applying 0023 before 0021, or 0022 before 0021, fails loudly on missing objects. The CI chain applies them in the correct order.

## 3. Idempotency and anti-duplication

- Enqueue key: `ict-quant:<symbol>:<timeframe>:<closed-candle epoch ms>:<engine version>`; checked against `nexus.tasks.idempotency_key` before insert.
- Decision key: identical string stored as `quant_ict_quant_decisions.idempotency_key` (unique) plus unique `(ict_result_id, engine_version)` and unique index `(symbol, timeframe, closed_candle_at, engine_version)`.
- `nexus_record_ict_quant_decision` checks for an existing row before insert and uses `ON CONFLICT DO NOTHING RETURNING id`; a replay returns `status='existing'` and never a second row.
- The disposable proof verified: replay `existing`, no duplicate row, duplicate enqueue `0`, 8 decisions and 8 audit events for 8 distinct outcomes.

## 4. RLS, grants and least privilege

- Table: `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`; `REVOKE ALL ... FROM public,anon,authenticated,service_role`. Direct table reads/writes are impossible for all roles; access is only through the two service-role RPCs.
- Both RPCs: `REVOKE ALL ... FROM public,anon,authenticated`, `GRANT EXECUTE ... TO service_role` in 0021; 0023 repeats the same revoke/grant for the replaced decision RPC. No widening.
- No new role, no permission change, no `security definer` addition beyond the existing service-role-only bridge functions.

## 5. RPC audit

- `nexus_enqueue_due_ict_quant_tasks(timestamptz)`: requires `worker_enabled=true`, `paused=false`, `kill_switch=false`, `daily_budget_usd=0`, `max_concurrency=1`, `autonomy_stage=1`; skips already-enqueued/already-decided, enforces max 2 active Quant tasks, writes a bounded audit event. 0022 preserves every guard and only widens the timeframe filter to include W1.
- `nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)`: requires a running leased `quant.analyze` task owned by the caller with valid fencing token, Division 04 approved agent with proposal-only capability manifest, references an existing ICT result, and returns `recorded|existing`. Rejected calls with a stale token raise `42501` (proven by the 0021 smoke test).
- 0023 keeps all of the above and adds: virtual position size (`notional_usd`, `quantity`, cap USD 1.000, quantity×entry consistency), `source` provenance, `as_of` freshness, formula coverage, market freshness, explicit reason codes and `risk_snapshot`. It does not change the function signature.

## 6. Triggers, foreign keys and schema consistency

- No migration creates a trigger. Audit records are inserted explicitly inside the RPCs into `nexus.audit_events` (append-only table from the earlier NEXUS foundation migration).
- `ict_result_id bigint REFERENCES nexus.quant_ict_scan_results(id) ON DELETE RESTRICT` and `quant_task_id uuid REFERENCES nexus.tasks(id) ON DELETE RESTRICT`: a proposal cannot outlive or be orphaned from its ICT evidence and task.
- `decision_status` CHECK requires ACCEPTED with zero reason codes and an object `trade_plan`, or REJECTED with at least one reason code and `trade_plan IS NULL`. 0023 preserves this and adds nullable size columns (populated for ACCEPTED, `risk_snapshot` for both outcomes).
- 0023 columns are nullable and `ADD COLUMN IF NOT EXISTS`, so re-application of 0023 does not corrupt rows. 0021's `CREATE TABLE` is intentionally one-shot; partial-failure recovery is in the runbook.
- Timeframe sets are consistent: 0022 enqueue admits `M5,M15,M30,H1,H4,D1,W1`; 0021/0023 decision mapping and 0023 freshness windows include the same seven values. No threshold (0.65/0.60) is touched by any of the three files.

## 7. Residual risks

- 0021 is not re-runnable as a whole (`CREATE TABLE` without `IF NOT EXISTS`); a partially applied 0021 needs object-level inspection before re-apply (runbook covers this).
- `risk_snapshot` stores the virtual sizing decision; it is not a real balance or order, and must never be treated as one.
- Production still lacks all three migrations and the Edge bridge; `main` has only one Nexus migration. Until BOS approves, this remains a code/CI-only result.

## 8. Verification performed

- Disposable PostgreSQL 18.7 from a clean database: all 67 CI migration steps applied in order, then `ICT_RISK_LEDGER_PROOF PASS` (real public ICT SIGNAL_READY + labelled Quant fixture, ACCEPTED with size, replay, 7 negative reason codes, no duplicates, 8 audit events).
- `npm test` 823 tests total, 821 pass, 0 fail, 2 skipped; exact-head PR #434 tests/security SUCCESS; post-merge develop tests/security SUCCESS. See master context §282.
- Independent QA (separate session) verdict PASS: migration order, SQL safety, RLS/grants, idempotency/fencing, unchanged 0.65/0.60 thresholds, real public data with labelled fixture, negative/replay/integration coverage and rollback all verified. Four low findings addressed here: CI step label clarified; rollback added to CI; proof `source` token aligned to the spot fixture (`binance-public-spot-rest`); test count corrected. `source` is a bounded token (`^[a-z0-9._:-]{3,64}$`), not a URL, by design; a URL-style value is correctly rejected as `QUANT_PROVENANCE_INVALID`.
