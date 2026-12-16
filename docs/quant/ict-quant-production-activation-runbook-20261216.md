# Production activation runbook — Hambatan 1 bridge (BOS-gated)

**DO NOT RUN without explicit BOS approval.** This runbook was prepared but NOT executed. No production migration, Edge deploy, control, capability, secret, permission, order, testnet order or withdrawal change was performed by the preparing agent. Rp0.

## 0. Gate and exact source

- Required decision: explicit BOS approval for production migration + Edge deploy of the bridge.
- Source: `develop` commit `8fa5aa1363925c58b72875b1bf458b5bb86198f9`.
- Bridge origin: PR #393 / `70155d0be3f73e51a7387e54a9b7a7222f19b445`.
- Risk hardening: PR #434 / `af09c54f95f5bd8d99070f3c26bdc8610f2b4614`.
- Record: PR #435 / `8fa5aa1363925c58b72875b1bf458b5bb86198f9`.
- Verify before any step:
  ```sh
  git rev-parse HEAD   # must equal 8fa5aa1363925c58b72875b1bf458b5bb86198f9
  sha256sum supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql \
            supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql \
            supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql
  ```
  Expected hashes are in `docs/quant/ict-quant-migration-manifest-20261216.md`. Any mismatch: STOP.

## 1. Preflight (read-only)

Set `DB_URL` from a BOS-provisioned secret (never paste it into chat, source or logs).

```sh
psql "$DB_URL" -X -q -c "select to_regclass('nexus.quant_ict_quant_decisions') as ledger_table;"
psql "$DB_URL" -X -q -c "select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('nexus_enqueue_due_ict_quant_tasks','nexus_record_ict_quant_decision');"
psql "$DB_URL" -X -q -c "select * from nexus.runtime_controls;"   -- expect enabled, not paused, kill_switch=false, budget 0, concurrency 1, autonomy_stage 1
```

If the ledger table or either RPC already exists with a different hash/source, STOP and reconcile before applying.

## 2. Backup

```sh
pg_dump "$DB_URL" -Fc -f /secure/path/radar-nexus-core-pre-hambatan1-20261216.dump
sha256sum /secure/path/radar-nexus-core-pre-hambatan1-20261216.dump
```

## 3. Apply migrations in exact order (one at a time, stop on error)

```sh
for f in \
  supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql \
  supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql \
  supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql; do
  psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -f "$f" || { echo "FAILED: $f"; exit 1; }
done
```

Do not reorder. 0021 must precede 0022 and 0023; 0023 depends on columns created in 0021 and must be last.

## 4. Post-migration verification (read-only)

```sh
psql "$DB_URL" -X -q -c "select column_name from information_schema.columns where table_schema='nexus' and table_name='quant_ict_quant_decisions' order by ordinal_position;"
psql "$DB_URL" -X -q -c "select relrowsecurity, relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='nexus' and c.relname='quant_ict_quant_decisions';"  -- t,t
psql "$DB_URL" -X -q -c "select has_table_privilege('anon','nexus.quant_ict_quant_decisions','SELECT'), has_table_privilege('service_role','nexus.quant_ict_quant_decisions','SELECT');" -- f,f
psql "$DB_URL" -X -q -c "select has_function_privilege('service_role','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE'), has_function_privilege('anon','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE');" -- t,f
```

Expect: `notional_usd`, `quantity`, `risk_snapshot` present; RLS enabled+forced; no direct table access; decision/enqueue EXECUTE service-role-only.

## 5. Edge deploy (only after step 4 passes)

Deploy from the same exact commit `8fa5aa1363925c58b72875b1bf458b5bb86198f9`:

```sh
npx --yes supabase@2.59.10 functions deploy nexus-agent-runtime --project-ref "$PROJECT_REF"
npx --yes supabase@2.59.10 functions deploy nexus-quant-agent  --project-ref "$PROJECT_REF"
```

Verify via Supabase Management API that both are `ACTIVE` and `verify_jwt=true`. Do not disable JWT verification. Do not change runtime controls, capabilities or manifests.

## 6. Live cycle verification (read-only, no fabricated signal)

Wait for a fresh ICT `SIGNAL_READY` produced by the deployed scanner. Then check one trace:

```sql
select r.id, r.symbol, r.timeframe, r.status, r.bias, r.confluence_score, r.closed_candle_at
from nexus.quant_ict_scan_results r order by r.id desc limit 10;

select t.id, t.task_type, t.status, t.input_ref, t.idempotency_key
from nexus.tasks t where t.requested_by='system:ict-quant-bridge' order by t.created_at desc limit 10;

select d.id, d.decision_status, d.reason_codes, d.notional_usd, d.quantity,
       d.risk_snapshot, d.ict_result_id, d.quant_task_id
from nexus.quant_ict_quant_decisions d order by d.created_at desc limit 10;
```

A cycle is proven only when the same `ict_result_id` / closed candle links scan result → task → decision, with `provenance` consistent and no duplicate decision. If Quant stays `NO_SIGNAL`, record the documented reason codes and do **not** fabricate an ACCEPTED row.

## 7. Stop conditions and rollback

Stop immediately if any hash, verification query, deploy check or trace fails. Do not continue to the next step.

Rollback of additive 0023 only (restores the 0021 decision RPC and drops the three columns):

```sh
psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 \
  -f supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger_rollback.sql
```

This was tested on disposable PostgreSQL: rollback → 0021 smoke PASS → re-apply 0023 → proof PASS. For a full rollback of 0022/0021, restore the pre-migration dump from step 2 with a BOS-approved DBA; do not attempt ad-hoc `DROP TABLE` on a ledger with rows.

## 8. Safety invariants

`paper_trade=false`, `execute_trade=false`, `withdraw=false`, Kill Switch unchanged, Autonomy Stage unchanged, Quant thresholds 0.65/0.60 unchanged, no private Binance API, no order/testnet order/withdrawal, no paid service. All three migrations are proposal-ledger only; they contain no execution path.
