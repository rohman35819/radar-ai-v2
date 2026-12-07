-- Disposable PostgreSQL smoke: ICT scheduler uses closed candles, idempotency,
-- backpressure, owner-safe grants, and proposal-only Quant permissions.
begin;
do $$
declare
  v_boundary timestamptz;
  v_early timestamptz;
  v_due timestamptz;
  v_next timestamptz;
  v_result jsonb;
  v_task nexus.tasks%rowtype;
  v_agent nexus.agents%rowtype;
begin
  perform public.nexus_set_runtime_controls(
    true,false,false,1::smallint,1::smallint,0::numeric,
    'ict-scanner-smoke','enable proposal-only ICT scanner smoke'
  );
  update nexus.quant_ict_schedule_config
     set enabled=(timeframe='M5')
   where timeframe in ('M5','M15','H1','H4','D1','W1');

  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and status='approved'
     and permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1');
  if not found or v_agent.capability_manifest->>'read_public_market'<>'true'
     or v_agent.capability_manifest->>'run_quant_engine'<>'true'
     or v_agent.capability_manifest->>'read_private_account'<>'false'
     or v_agent.capability_manifest->>'execute_trade'<>'false'
     or v_agent.capability_manifest->>'paper_trade'<>'false'
     or v_agent.capability_manifest->>'withdraw'<>'false' then
    raise exception 'ICT scheduler requires approved proposal-only Quant capabilities';
  end if;

  v_boundary:=date_bin(interval '5 minutes',clock_timestamp(),timestamptz 'epoch');
  v_early:=v_boundary+interval '5 seconds';
  v_due:=v_boundary+interval '20 seconds';
  v_next:=v_boundary+interval '5 minutes 20 seconds';

  v_result:=public.nexus_enqueue_due_ict_scan_tasks(v_early);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
     or (v_result->>'candle_grace_skipped')::integer<>1 then
    raise exception 'ICT scheduler failed the candle-close grace window: %',v_result;
  end if;

  v_result:=public.nexus_enqueue_due_ict_scan_tasks(v_due);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>1 then
    raise exception 'ICT scheduler did not enqueue exactly one M5 scan: %',v_result;
  end if;

  select * into v_task from nexus.tasks
   where requested_by='system:ict-scanner' and task_type='quant.analyze'
   order by created_at desc limit 1;
  if not found or v_task.assigned_agent_id is distinct from v_agent.id
     or v_task.autonomy_stage<>'propose'
     or v_task.input_ref::jsonb->>'schema_version'<>'ict-universe-scan.v1'
     or v_task.input_ref::jsonb->>'timeframe'<>'M5'
     or v_task.input_ref::jsonb->>'max_symbols'<>'50' then
    raise exception 'ICT scan task contract or assigned agent is invalid';
  end if;

  v_result:=public.nexus_enqueue_due_ict_scan_tasks(v_due);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
     or (v_result->>'already_scheduled')::integer<>1 then
    raise exception 'ICT scan idempotency failed: %',v_result;
  end if;

  perform public.nexus_enqueue_task(
    'quant.analyze','ict-scanner-smoke','ict-scanner-backpressure',
    '{"symbol":"BTCUSDT","timeframe":"M5"}',0
  );
  v_result:=public.nexus_enqueue_due_ict_scan_tasks(v_next);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
     or (v_result->>'backpressure_skipped')::integer<>1 then
    raise exception 'ICT scan queue backpressure failed: %',v_result;
  end if;

  perform public.nexus_set_runtime_controls(
    false,false,true,1::smallint,1::smallint,0::numeric,
    'ict-scanner-smoke','activate kill switch for ICT scheduler smoke'
  );
  v_result:=public.nexus_enqueue_due_ict_scan_tasks(v_next);
  if v_result->>'status'<>'blocked' or v_result->>'reason'<>'runtime_controls_denied' then
    raise exception 'ICT scheduler did not honor kill switch: %',v_result;
  end if;

  if has_function_privilege('anon','public.nexus_enqueue_due_ict_scan_tasks(timestamp with time zone)','EXECUTE')
     or has_function_privilege('authenticated','public.nexus_enqueue_due_ict_scan_tasks(timestamp with time zone)','EXECUTE')
     or not has_function_privilege('service_role','public.nexus_enqueue_due_ict_scan_tasks(timestamp with time zone)','EXECUTE') then
    raise exception 'ICT scheduler function grants are not service-role-only';
  end if;
  if has_function_privilege('anon','public.nexus_get_quant_ict_scanner(text,integer)','EXECUTE')
     or has_function_privilege('authenticated','public.nexus_get_quant_ict_scanner(text,integer)','EXECUTE') then
    raise exception 'ICT scanner read RPC must remain behind authenticated NEXUS server action';
  end if;
  if not (select relrowsecurity and relforcerowsecurity from pg_class where oid='nexus.quant_ict_scan_results'::regclass) then
    raise exception 'ICT result table RLS is not forced';
  end if;
end $$;
rollback;
