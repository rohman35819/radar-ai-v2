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
  v_controls nexus.runtime_controls%rowtype;
  v_active integer;
  v_candidates jsonb;
  v_results jsonb;
  v_scan_id uuid;
  v_retry_id uuid;
  v_bar_open timestamptz;
  v_expected_close timestamptz;
  v_read jsonb;
begin
  perform public.nexus_set_runtime_controls(
    true,false,false,1::smallint,1::smallint,0::numeric,
    'ict-scanner-smoke','enable proposal-only ICT scanner smoke'
  );

  if (select count(*) from nexus.quant_ict_schedule_config where enabled)<>6 then
    raise exception 'ICT scanner must configure all six requested timeframes';
  end if;
  v_boundary:=date_trunc('week',timestamptz '2026-12-08 12:00:00+00' at time zone 'UTC') at time zone 'UTC';
  if v_boundary<>timestamptz '2026-12-07 00:00:00+00' then
    raise exception 'ICT W1 boundary must match Binance Monday 00:00 UTC, got %',v_boundary;
  end if;

  -- The disposable migration chain may contain seeded task fixtures; isolate this smoke.
  update nexus.tasks set status='succeeded',lease_owner=null,lease_expires_at=null,
    output_ref='ict_scanner_smoke_fixture_reset',updated_at=clock_timestamp()
   where status in ('queued','claimed','running');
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
   where requested_by='system:ict-scanner' and task_type='quant.universe_scan'
   order by created_at desc limit 1;
  if not found or v_task.assigned_agent_id is distinct from v_agent.id
     or v_task.autonomy_stage<>'propose'
     or v_task.input_ref::jsonb->>'schema_version'<>'ict-universe-scan.v1'
     or v_task.input_ref::jsonb->>'timeframe'<>'M5'
     or v_task.input_ref::jsonb->>'max_symbols'<>'5' then
    raise exception 'ICT scan task contract or assigned agent is invalid';
  end if;

  v_result:=public.nexus_enqueue_due_ict_scan_tasks(v_due);
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
     or (v_result->>'already_scheduled')::integer<>1 then
    raise exception 'ICT scan idempotency failed: %',v_result;
  end if;

  -- Ensure the newly enqueued task is immediately eligible in this deterministic smoke.
  update nexus.tasks
     set available_at=clock_timestamp(),
         deadline_at=clock_timestamp()+interval '15 minutes'
   where requested_by='system:ict-scanner'
     and task_type='quant.universe_scan'
     and idempotency_key like 'quant-ict:M5:%'
     and status='queued';

  select * into v_task from public.nexus_claim_task('ict-scanner-smoke',90);
  if not found or v_task.id is null then
    select * into v_task from nexus.tasks where requested_by='system:ict-scanner' and task_type='quant.universe_scan' order by created_at desc limit 1;
    select * into v_controls from nexus.runtime_controls where id=true;
    select count(*) into v_active from nexus.tasks where status in ('claimed','running') and lease_expires_at>clock_timestamp();
    raise exception 'ICT task could not be claimed: task_status %, available_at %, deadline_at %, attempts %/%, controls worker %, paused %, kill %, stage %, concurrency %, active %',
      v_task.status,v_task.available_at,v_task.deadline_at,v_task.attempt_count,v_task.max_attempts,
      v_controls.worker_enabled,v_controls.paused,v_controls.kill_switch,v_controls.autonomy_stage,v_controls.max_concurrency,v_active;
  end if;
  if not public.nexus_start_task(v_task.id,'ict-scanner-smoke',v_task.fencing_token,90) then
    raise exception 'ICT task could not be started';
  end if;

  select jsonb_agg(jsonb_build_object(
    'symbol','COIN'||lpad(i::text,2,'0')||'USDT','rank',i,'quoteVolumeUsd',10000000
  ) order by i) into v_candidates from generate_series(1,5) i;
  v_bar_open:=(v_task.input_ref::jsonb->>'closed_bar_open')::timestamptz;
  v_expected_close:=v_bar_open+interval '5 minutes'-interval '1 millisecond';
  select jsonb_agg(jsonb_build_object(
    'symbol','COIN'||lpad(i::text,2,'0')||'USDT','status','SIGNAL_READY','bias','BULLISH',
    'confluenceScore',65,'setupTypes',jsonb_build_array('BOS_BULLISH','BULLISH_FVG'),
    'lastPrice',1.25,'closedCandleAt',to_char(v_expected_close at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'details',jsonb_build_object('entryZone',jsonb_build_object('low',1.2,'high',1.3))
  ) order by i) into v_results from generate_series(1,5) i;

  v_scan_id:=public.nexus_store_ict_universe_scan(
    v_task.id,'ict-scanner-smoke',v_task.fencing_token,'M5',v_candidates,v_results,
    clock_timestamp(),jsonb_build_object('universe_offset',0,'test_fixture',true)
  );
  v_retry_id:=public.nexus_store_ict_universe_scan(
    v_task.id,'ict-scanner-smoke',v_task.fencing_token,'M5',v_candidates,v_results,
    clock_timestamp(),jsonb_build_object('universe_offset',0,'test_fixture',true)
  );
  if v_scan_id is null or v_retry_id is distinct from v_scan_id then
    raise exception 'ICT result persistence retry is not idempotent';
  end if;
  if (select universe_offset from nexus.quant_ict_schedule_config where timeframe='M5')<>5 then
    raise exception 'ICT universe rotation cursor did not advance';
  end if;
  v_read:=public.nexus_get_quant_ict_scanner('M5',5);
  if (v_read->>'candidate_count')::integer<>5 or (v_read->>'signal_count')::integer<>5
     or jsonb_array_length(v_read->'results')<>5 then
    raise exception 'ICT scanner read RPC did not return bounded persisted results: %',v_read;
  end if;

  perform public.nexus_enqueue_task(
    'quant.analyze','ict-scanner-smoke','ict-scanner-backpressure',
    '{"symbol":"BTCUSDT","timeframe":"M5"}',0::smallint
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
