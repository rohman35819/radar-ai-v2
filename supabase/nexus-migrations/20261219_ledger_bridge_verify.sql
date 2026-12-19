-- Read-only production verification after migrations and Edge deploy.
\set ON_ERROR_STOP on
do $$
declare
  v_cols text[]; v_rls boolean; v_forced boolean;
  v_anon_tab boolean; v_service_tab boolean;
  v_svc_decision boolean; v_anon_decision boolean;
  v_svc_enqueue boolean; v_anon_enqueue boolean;
begin
  select array_agg(column_name order by ordinal_position) into v_cols
  from information_schema.columns
  where table_schema='nexus' and table_name='quant_ict_quant_decisions';
  if not (v_cols @> array['notional_usd','quantity','risk_snapshot','idempotency_key','decision_status','reason_codes']) then
    raise exception 'LEDGER_COLUMNS_INCOMPLETE:%', coalesce(array_to_string(v_cols,','),'none');
  end if;

  select relrowsecurity, relforcerowsecurity into v_rls, v_forced
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='nexus' and c.relname='quant_ict_quant_decisions';
  if v_rls is not true or v_forced is not true then raise exception 'LEDGER_RLS_NOT_FORCED'; end if;

  select has_table_privilege('anon','nexus.quant_ict_quant_decisions','SELECT'),
         has_table_privilege('service_role','nexus.quant_ict_quant_decisions','SELECT')
  into v_anon_tab, v_service_tab;
  if v_anon_tab or v_service_tab then raise exception 'LEDGER_DIRECT_TABLE_PRIVILEGE'; end if;

  select has_function_privilege('service_role','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE'),
         has_function_privilege('anon','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE')
  into v_svc_decision, v_anon_decision;
  if not v_svc_decision or v_anon_decision then raise exception 'DECISION_RPC_PRIVILEGE_INVALID'; end if;

  select has_function_privilege('service_role','public.nexus_enqueue_due_ict_quant_tasks(timestamptz)','EXECUTE'),
         has_function_privilege('anon','public.nexus_enqueue_due_ict_quant_tasks(timestamptz)','EXECUTE')
  into v_svc_enqueue, v_anon_enqueue;
  if not v_svc_enqueue or v_anon_enqueue then raise exception 'ENQUEUE_RPC_PRIVILEGE_INVALID'; end if;
end $$;

select column_name from information_schema.columns
where table_schema='nexus' and table_name='quant_ict_quant_decisions' order by ordinal_position;
select relrowsecurity, relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='nexus' and c.relname='quant_ict_quant_decisions';
select count(*) as ledger_rows from nexus.quant_ict_quant_decisions;
select * from nexus.runtime_controls;
select 'LEDGER_BRIDGE_VERIFY_OK' as status;
