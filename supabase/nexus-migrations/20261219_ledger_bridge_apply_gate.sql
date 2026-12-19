-- Refuse to apply if the bridge is already present. Read-only.
\set ON_ERROR_STOP on
do $$
begin
  if to_regclass('nexus.quant_ict_quant_decisions') is not null then
    raise exception 'LEDGER_ALREADY_PRESENT: reconcile before applying 0021';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('nexus_enqueue_due_ict_quant_tasks','nexus_record_ict_quant_decision')) then
    raise exception 'BRIDGE_RPC_ALREADY_PRESENT: reconcile before applying';
  end if;
end $$;
select 'APPLY_GATE_OK' as status;
