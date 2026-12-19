-- Read-only production preflight for the ICT->Quant ledger bridge.
-- Never writes. Fails only when a required base object is missing.
\set ON_ERROR_STOP on
select current_database() as database, current_user as connected_as, now() as checked_at;

select n.nspname as schema,
       to_regclass('nexus.quant_ict_scan_results') is not null as quant_ict_scan_results,
       to_regclass('nexus.quant_ict_scans') is not null as quant_ict_scans,
       to_regclass('nexus.tasks') is not null as tasks,
       to_regclass('nexus.agents') is not null as agents,
       to_regclass('nexus.runtime_controls') is not null as runtime_controls,
       to_regclass('nexus.audit_events') is not null as audit_events
from pg_namespace n where n.nspname='nexus';

do $$
declare v_missing text[] := '{}'::text[];
begin
  if to_regclass('nexus.quant_ict_scan_results') is null then v_missing := v_missing || 'quant_ict_scan_results'; end if;
  if to_regclass('nexus.quant_ict_scans') is null then v_missing := v_missing || 'quant_ict_scans'; end if;
  if to_regclass('nexus.tasks') is null then v_missing := v_missing || 'tasks'; end if;
  if to_regclass('nexus.agents') is null then v_missing := v_missing || 'agents'; end if;
  if to_regclass('nexus.runtime_controls') is null then v_missing := v_missing || 'runtime_controls'; end if;
  if to_regclass('nexus.audit_events') is null then v_missing := v_missing || 'audit_events'; end if;
  if cardinality(v_missing) > 0 then
    raise exception 'MISSING_BASE_OBJECTS:%', array_to_string(v_missing,',');
  end if;
end $$;

select to_regclass('nexus.quant_ict_quant_decisions') as ledger_table;
select p.proname, p.oid::regprocedure as signature
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('nexus_enqueue_due_ict_quant_tasks','nexus_record_ict_quant_decision')
order by p.proname;
do $$
declare v_rows bigint := -1;
begin
  if to_regclass('nexus.quant_ict_quant_decisions') is not null then
    execute 'select count(*) from nexus.quant_ict_quant_decisions' into v_rows;
  end if;
  raise notice 'ledger_rows_before=%', v_rows;
end $$;
select * from nexus.runtime_controls;
