-- Controlled Paper Trading simulation activation. No order/withdrawal path.
do $$
declare
  v_agent uuid;
begin
  update nexus.runtime_controls
    set paper_worker_enabled=true, updated_at=clock_timestamp(),
        reason='BOS-authorized Paper Trading simulation worker activation'
    where id=true;
  if not found then raise exception 'RUNTIME_CONTROLS_MISSING'; end if;

  select id into v_agent from nexus.agents
    where division_code='04' and name='Paper Trading Agent' limit 1;
  if v_agent is null then raise exception 'PAPER_AGENT_NOT_SEEDED'; end if;

  update nexus.agents set status='approved', updated_at=clock_timestamp()
    where id=v_agent and status in ('proposed','approved');
  if not found then raise exception 'PAPER_AGENT_APPROVAL_FAILED'; end if;

  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values ('system','bos-authorized-activation','paper_worker_activated','agent',v_agent::text,
    'success','paper-worker-20261220',
    '{"scope":"simulation_only","live_trading":false,"order":false,"withdraw":false,
      "thresholds_unchanged":true,"kill_switch_unchanged":true,"autonomy_stage_unchanged":true}'::jsonb);
end $$;

select nexus_enqueue_due_ict_quant_tasks() as enqueue_result;
