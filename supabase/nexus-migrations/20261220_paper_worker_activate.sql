-- Controlled Paper Trading simulation activation. No order/withdrawal path.
do $$
declare
  v_owner text;
  v_agent uuid;
  v_version text;
  v_approved boolean;
begin
  select subject into v_owner from nexus.owner_subject_registry where status='active' limit 1;
  if v_owner is null then raise exception 'NO_ACTIVE_OWNER_SUBJECT'; end if;

  update nexus.runtime_controls
    set paper_worker_enabled=true, updated_at=clock_timestamp(),
        reason='BOS-authorized Paper Trading simulation worker activation'
    where id=true;
  if not found then raise exception 'RUNTIME_CONTROLS_MISSING'; end if;

  select id, version into v_agent, v_version from nexus.agents
    where division_code='04' and name='Paper Trading Agent' limit 1;
  if v_agent is null then raise exception 'PAPER_AGENT_NOT_SEEDED'; end if;
  if v_version is null or char_length(v_version)<1 or char_length(v_version)>20 then
    raise exception 'PAPER_AGENT_VERSION_INVALID';
  end if;
  v_approved := public.nexus_owner_agent_decision(v_owner, v_agent, 'approve',
    'BOS-authorized Paper Trading simulation activation', v_version);
  raise notice 'paper_agent_approval_result=%', v_approved;
end $$;

select nexus_enqueue_due_ict_quant_tasks() as enqueue_result;
