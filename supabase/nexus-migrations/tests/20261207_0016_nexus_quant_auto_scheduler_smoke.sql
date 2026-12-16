-- Disposable PostgreSQL smoke for the proposal-only Quant scheduler.
begin;
do $$
declare
  v_boundary timestamptz;
  v_early timestamptz;
  v_due timestamptz;
  v_next timestamptz;
  v_result jsonb;
  v_count integer;
  v_task nexus.tasks%rowtype;
  v_agent nexus.agents%rowtype;
begin
  perform public.nexus_set_runtime_controls(
    true,false,false,1::smallint,1::smallint,0::numeric,
    'quant-scheduler-smoke','enable proposal-only scheduler smoke'
  );

  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and status='approved';
  if not found or v_agent.capability_manifest->>'execute_trade'<>'false'
     or v_agent.capability_manifest->>'withdraw'<>'false' then
    raise exception 'scheduler requires the approved proposal-only Quant agent';
  end if;

  v_boundary := date_bin(interval '5 minutes',clock_timestamp(),timestamptz 'epoch');
  v_early := v_boundary + interval '5 seconds';
  v_due := v_boundary + interval '20 seconds';
  v_next := v_boundary + interval '5 minutes 20 seconds';

  v_result := public.nexus_enqueue_due_quant_tasks(v_early);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
     or (v_result->>'candle_grace_skipped')::integer<>2 then
    raise exception 'scheduler did not enforce the closed-candle grace window: %',v_result;
  end if;

  v_result := public.nexus_enqueue_due_quant_tasks(v_due);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>2 then
    raise exception 'scheduler did not enqueue the two configured pilot tasks: %',v_result;
  end if;

  select count(*) into v_count from nexus.tasks
   where requested_by='system:quant-scheduler' and task_type='quant.analyze'
     and status='queued';
  if v_count<>2 then raise exception 'expected exactly two queued pilot tasks, got %',v_count; end if;

  if exists (
    select 1 from nexus.tasks t
    where t.requested_by='system:quant-scheduler'
      and (t.autonomy_stage<>'propose' or t.assigned_agent_id is distinct from v_agent.id
        or t.max_attempts<>3 or t.deadline_at is null
        or t.input_ref::jsonb->>'source'<>'nexus.quant.scheduler'
        or t.input_ref::jsonb->>'timeframe'<>'M5')
  ) then raise exception 'scheduler task contract is not proposal-only or missing provenance'; end if;

  v_result := public.nexus_enqueue_due_quant_tasks(v_due);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
     or (v_result->>'already_scheduled')::integer<>2 then
    raise exception 'per-candle idempotency failed: %',v_result;
  end if;
  select count(*) into v_count from nexus.tasks where requested_by='system:quant-scheduler';
  if v_count<>2 then raise exception 'duplicate scheduler tick created duplicate tasks'; end if;

  insert into nexus.quant_schedule_config
    (schedule_key,symbol,timeframe,timeframe_seconds,enabled,priority)
  values('quant-smoke-sol-m5','SOLUSDT','M5',300,true,5);

  v_result := public.nexus_enqueue_due_quant_tasks(v_next);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
     or (v_result->>'backpressure_skipped')::integer<>3 then
    raise exception 'queue backpressure did not cap active Quant tasks: %',v_result;
  end if;
  select count(*) into v_count from nexus.tasks
   where requested_by='system:quant-scheduler' and status='queued';
  if v_count<>2 then raise exception 'backpressure admitted excess tasks'; end if;

  perform public.nexus_set_runtime_controls(
    false,false,true,1::smallint,1::smallint,0::numeric,
    'quant-scheduler-smoke','kill switch must stop scheduler'
  );
  v_result := public.nexus_enqueue_due_quant_tasks(v_next);
  if v_result->>'status'<>'blocked' or v_result->>'reason'<>'runtime_controls_denied' then
    raise exception 'scheduler ignored runtime kill switch: %',v_result;
  end if;
  select count(*) into v_count from nexus.tasks where requested_by='system:quant-scheduler';
  if v_count<>2 then raise exception 'scheduler enqueued while kill switch was active'; end if;

  if has_function_privilege('anon','public.nexus_enqueue_due_quant_tasks(timestamptz)','EXECUTE')
     or has_function_privilege('authenticated','public.nexus_enqueue_due_quant_tasks(timestamptz)','EXECUTE')
     or not has_function_privilege('service_role','public.nexus_enqueue_due_quant_tasks(timestamptz)','EXECUTE') then
    raise exception 'scheduler RPC privilege boundary is incorrect';
  end if;
  if has_table_privilege('anon','nexus.quant_schedule_config','SELECT')
     or has_table_privilege('authenticated','nexus.quant_schedule_config','SELECT')
     or has_table_privilege('service_role','nexus.quant_schedule_config','SELECT') then
    raise exception 'private scheduler config table leaked direct SELECT';
  end if;
  if not (select relrowsecurity and relforcerowsecurity
      from pg_class where oid='nexus.quant_schedule_config'::regclass) then
    raise exception 'scheduler config table must FORCE RLS';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid='public.nexus_enqueue_due_quant_tasks(timestamptz)'::regprocedure
      and p.prosecdef and array_to_string(p.proconfig,',') like '%search_path=pg_catalog, nexus%'
  ) then raise exception 'scheduler RPC must be SECURITY DEFINER with fixed search_path'; end if;

  perform public.nexus_set_runtime_controls(
    false,true,true,0::smallint,1::smallint,0::numeric,
    'quant-scheduler-smoke','restore fail-closed controls'
  );
end $$;
rollback;
