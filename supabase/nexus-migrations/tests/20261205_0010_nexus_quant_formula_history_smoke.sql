begin;
do $$
declare
  v_agent nexus.agents%rowtype;
  v_task uuid := '11111111-1111-4111-8111-111111111111';
  v_expired uuid := '22222222-2222-4222-8222-222222222222';
  v_loaded jsonb; v_saved jsonb; v_now timestamptz := clock_timestamp();
  v_history jsonb := '{"history_probe":[0.1,-0.2,0.3]}'::jsonb;
begin
  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0';
  if not found then raise exception 'Quant agent seed missing'; end if;
  perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
    'quant-history-smoke','rolling history RPC smoke');
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_task,'quant.analyze','quant-history-smoke',v_agent.id,'running','propose',
    '{"symbol":"BTCUSDT","timeframe":"H1"}','quant-history-task-smoke',1,3,
    'quant-history-worker',v_now+interval '90 seconds',7,v_now+interval '10 minutes');

  v_loaded := public.nexus_load_quant_formula_history('BTCUSDT','H1','quant-engine-b45-v1');
  if v_loaded->>'revision' <> '0' or v_loaded->'history' <> '{}'::jsonb then
    raise exception 'empty Quant history did not return revision zero';
  end if;
  v_saved := public.nexus_save_quant_formula_history('BTCUSDT','H1','quant-engine-b45-v1',0,
    v_now-interval '1 minute',v_history,v_task,'quant-history-worker',7);
  if v_saved->>'status' <> 'saved' or v_saved->>'revision' <> '1' then
    raise exception 'Quant history first CAS save failed';
  end if;
  v_loaded := public.nexus_load_quant_formula_history('BTCUSDT','H1','quant-engine-b45-v1');
  if v_loaded->>'revision' <> '1' or v_loaded->'history' <> v_history
     or v_loaded->>'sample_count' <> '3' then
    raise exception 'Quant history load did not round-trip';
  end if;
  begin
    perform public.nexus_save_quant_formula_history('BTCUSDT','H1','quant-engine-b45-v1',0,
      v_now,v_history,v_task,'quant-history-worker',7);
    raise exception 'stale CAS revision unexpectedly saved';
  exception when others then
    if sqlerrm='stale CAS revision unexpectedly saved' then raise; end if;
    if sqlerrm<>'quant_history_revision_conflict' then raise; end if;
  end;
  v_saved := public.nexus_save_quant_formula_history('BTCUSDT','H1','quant-engine-b45-v1',1,
    v_now-interval '1 minute',v_history,v_task,'quant-history-worker',7);
  if v_saved->>'status'<>'no_change' or v_saved->>'revision'<>'1' then
    raise exception 'duplicate source bar was not deduplicated';
  end if;

  begin
    -- Expected revision 0 is stale after the first successful save advanced it to 1.
    perform public.nexus_save_quant_formula_history('BTCUSDT','H1','quant-engine-b45-v1',0,
      v_now,'{"history_probe":[1,2,3,4]}'::jsonb,v_task,'quant-history-worker',7);
    raise exception 'stale fencing revision unexpectedly saved';
  exception when others then
    if sqlerrm='stale fencing revision unexpectedly saved' then raise; end if;
    if sqlerrm<>'quant_history_revision_conflict' then raise; end if;
  end;

  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_expired,'quant.analyze','quant-history-smoke',v_agent.id,'running','propose',
    '{"symbol":"ETHUSDT","timeframe":"H1"}','quant-history-expired-smoke',1,3,
    'quant-history-worker',v_now-interval '1 second',8,v_now+interval '10 minutes');
  begin
    perform public.nexus_save_quant_formula_history('ETHUSDT','H1','quant-engine-b45-v1',0,
      v_now-interval '1 minute',v_history,v_expired,'quant-history-worker',8);
    raise exception 'expired Quant lease unexpectedly saved history';
  exception when others then
    if sqlerrm='expired Quant lease unexpectedly saved history' then raise; end if;
    if sqlerrm<>'quant_history_task_lease_invalid' then raise; end if;
  end;

  if has_table_privilege('anon','nexus.quant_formula_history','select')
     or has_table_privilege('authenticated','nexus.quant_formula_history','select')
     or has_table_privilege('service_role','nexus.quant_formula_history','select')
     or has_function_privilege('anon','public.nexus_load_quant_formula_history(text,text,text)','execute')
     or has_function_privilege('authenticated','public.nexus_load_quant_formula_history(text,text,text)','execute')
     or not has_function_privilege('service_role','public.nexus_load_quant_formula_history(text,text,text)','execute')
     or has_function_privilege('anon','public.nexus_save_quant_formula_history(text,text,text,bigint,timestamp with time zone,jsonb,uuid,text,bigint)','execute')
     or has_function_privilege('authenticated','public.nexus_save_quant_formula_history(text,text,text,bigint,timestamp with time zone,jsonb,uuid,text,bigint)','execute')
     or not has_function_privilege('service_role','public.nexus_save_quant_formula_history(text,text,text,bigint,timestamp with time zone,jsonb,uuid,text,bigint)','execute') then
    raise exception 'Quant history privilege boundary failed';
  end if;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='nexus' and c.relname='quant_formula_history'
      and (not c.relrowsecurity or not c.relforcerowsecurity)) then
    raise exception 'Quant history forced RLS missing';
  end if;
end $$;
rollback;
