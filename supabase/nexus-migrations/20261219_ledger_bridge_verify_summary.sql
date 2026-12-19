-- Single-row production evidence for RLS, privileges, owner isolation and controls.
select
  (select relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='nexus' and c.relname='quant_ict_quant_decisions') as ledger_rls_enabled,
  (select relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='nexus' and c.relname='quant_ict_quant_decisions') as ledger_rls_forced,
  has_table_privilege('anon','nexus.quant_ict_quant_decisions','SELECT') as anon_table_read,
  has_table_privilege('authenticated','nexus.quant_ict_quant_decisions','SELECT') as auth_table_read,
  has_table_privilege('service_role','nexus.quant_ict_quant_decisions','SELECT') as service_table_read,
  has_function_privilege('service_role','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE') as service_decision_exec,
  has_function_privilege('anon','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE') as anon_decision_exec,
  has_function_privilege('service_role','public.nexus_enqueue_due_ict_quant_tasks(timestamptz)','EXECUTE') as service_enqueue_exec,
  has_function_privilege('anon','public.nexus_enqueue_due_ict_quant_tasks(timestamptz)','EXECUTE') as anon_enqueue_exec,
  (select count(*) from nexus.quant_ict_quant_decisions) as ledger_rows,
  (select worker_enabled from nexus.runtime_controls limit 1) as worker_enabled,
  (select paused from nexus.runtime_controls limit 1) as paused,
  (select kill_switch from nexus.runtime_controls limit 1) as kill_switch,
  (select autonomy_stage from nexus.runtime_controls limit 1) as autonomy_stage,
  (select daily_budget_usd from nexus.runtime_controls limit 1) as daily_budget_usd,
  (select paper_worker_enabled from nexus.runtime_controls limit 1) as paper_worker_enabled;
