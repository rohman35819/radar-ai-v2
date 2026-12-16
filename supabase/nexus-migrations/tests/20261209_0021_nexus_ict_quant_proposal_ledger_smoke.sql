-- Disposable proof for ICT SIGNAL_READY -> Quant task -> durable proposal/rejection.
-- All changes are rolled back; this never writes to production or dispatches orders.
begin;
do $$
declare
  v_scan_task uuid;
  v_scan_id uuid;
  v_bull_id bigint;
  v_bear_id bigint;
  v_duplicate_id bigint;
  v_stale_id bigint;
  v_duplicate_scan_task uuid;
  v_duplicate_scan_id uuid;
  v_closed_at timestamptz := clock_timestamp()-interval '1 minute';
  v_bull_task uuid;
  v_bear_task uuid;
  v_token bigint;
  v_result jsonb;
  v_quant jsonb;
  v_plan jsonb := '{
    "direction":"LONG","reference_entry":100,"stop_loss":98,
    "tp1":102,"tp2":104,"tp3":106,
    "risk_reward":{"tp1":1,"tp2":2,"tp3":3},
    "notional_usd":500,"quantity":5
  }'::jsonb;
  v_decision nexus.quant_ict_quant_decisions%rowtype;
begin
  perform public.nexus_set_runtime_controls(
    true,false,false,1::smallint,1::smallint,0::numeric,
    'ict-quant-bridge-smoke','enable proposal-only ICT Quant bridge smoke'
  );

  update nexus.agents
     set capability_manifest=capability_manifest || '{"propose_signal":true}'::jsonb
   where division_code='04' and name='Quant Trading Agent' and status='approved'
     and permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1');
  if not found then raise exception 'approved Quant agent fixture missing'; end if;

  v_scan_task:=public.nexus_enqueue_task(
    'quant.analyze','ict-quant-bridge-smoke','ict-quant-scan-fixture',
    '{"symbol":"BTCUSDT","timeframe":"M5"}',0::smallint
  );
  update nexus.tasks set status='succeeded',output_ref='ict_quant_bridge_scan_fixture',
    lease_owner=null,lease_expires_at=null where id=v_scan_task;

  insert into nexus.quant_ict_scans(task_id,timeframe,candidate_count,metadata)
  values(v_scan_task,'M5',2,'{"fixture":"ict-quant-bridge-smoke"}'::jsonb)
  returning id into v_scan_id;

  insert into nexus.quant_ict_scan_results(
    scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,
    last_price,closed_candle_at,details
  ) values (
    v_scan_id,'BTCUSDT','M5','SIGNAL_READY','BULLISH',80,
    array['BOS_BULLISH','BULLISH_FVG'],100,
    v_closed_at,'{"fixture":"bullish"}'::jsonb
  ) returning id into v_bull_id;

  insert into nexus.quant_ict_scan_results(
    scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,
    last_price,closed_candle_at,details
  ) values (
    v_scan_id,'ETHUSDT','M5','SIGNAL_READY','BEARISH',75,
    array['BOS_BEARISH','BEARISH_FVG'],100,
    v_closed_at,'{"fixture":"bearish"}'::jsonb
  ) returning id into v_bear_id;

  insert into nexus.quant_ict_scan_results(
    scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,
    last_price,closed_candle_at,details
  ) values (
    v_scan_id,'SOLUSDT','M5','SIGNAL_READY','BULLISH',90,
    array['BOS_BULLISH','BULLISH_FVG'],100,
    v_closed_at-interval '1 hour','{"fixture":"stale"}'::jsonb
  ) returning id into v_stale_id;

  v_result:=public.nexus_enqueue_due_ict_quant_tasks(clock_timestamp());
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>2 then
    raise exception 'ICT Quant scheduler did not enqueue both fresh signals: %',v_result;
  end if;
  -- A second scan can rediscover the same closed candle with a new result ID.
  -- It must reuse the existing symbol/timeframe/candle task rather than duplicate it.
  v_duplicate_scan_task:=public.nexus_enqueue_task(
    'quant.universe_scan','ict-quant-bridge-smoke','ict-quant-duplicate-scan-fixture',
    '{"symbol":"BTCUSDT","timeframe":"M5"}',0::smallint
  );
  update nexus.tasks set status='succeeded',output_ref='ict_quant_duplicate_scan_fixture',
    lease_owner=null,lease_expires_at=null where id=v_duplicate_scan_task;
  insert into nexus.quant_ict_scans(task_id,timeframe,candidate_count,metadata)
  values(v_duplicate_scan_task,'M5',1,'{"fixture":"ict-quant-duplicate-scan-smoke"}'::jsonb)
  returning id into v_duplicate_scan_id;
  insert into nexus.quant_ict_scan_results(
    scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,
    last_price,closed_candle_at,details
  ) values (
    v_duplicate_scan_id,'BTCUSDT','M5','SIGNAL_READY','BULLISH',85,
    array['BOS_BULLISH','BULLISH_FVG'],100,v_closed_at,
    '{"fixture":"same-closed-candle-new-result-id"}'::jsonb
  ) returning id into v_duplicate_id;
  v_result:=public.nexus_enqueue_due_ict_quant_tasks(clock_timestamp());
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
    or (v_result->>'already_queued')::integer<>2 then
    raise exception 'same closed candle created duplicate Quant tasks: %',v_result;
  end if;
  if exists(select 1 from nexus.tasks
    where requested_by='system:ict-quant-bridge'
      and idempotency_key like 'ict-quant:BTCUSDT:M5:%:quant-engine-b45-v1'
    group by idempotency_key having count(*)>1) then
    raise exception 'same closed candle created duplicate idempotency tasks';
  end if;
  if exists(select 1 from nexus.tasks
    where requested_by='system:ict-quant-bridge'
      and input_ref::jsonb->>'ict_result_id'=v_stale_id::text) then
    raise exception 'stale ICT signal was enqueued';
  end if;
  v_result:=public.nexus_enqueue_due_ict_quant_tasks(clock_timestamp());
  if v_result->>'status'<>'ok' or (v_result->>'enqueued')::integer<>0
    or (v_result->>'already_queued')::integer<>2 then
    raise exception 'ICT Quant scheduler is not idempotent: %',v_result;
  end if;

  select id into v_bull_task from nexus.tasks
   where requested_by='system:ict-quant-bridge'
     and idempotency_key='ict-quant:BTCUSDT:M5:'||floor(extract(epoch from v_closed_at)*1000)::bigint||':quant-engine-b45-v1';
  select id into v_bear_task from nexus.tasks
   where requested_by='system:ict-quant-bridge'
     and idempotency_key='ict-quant:ETHUSDT:M5:'||floor(extract(epoch from v_closed_at)*1000)::bigint||':quant-engine-b45-v1';
  if v_bull_task is null or v_bear_task is null then
    raise exception 'ICT Quant task rows were not persisted';
  end if;

  update nexus.tasks set status='running',lease_owner='ict-quant-bridge-smoke',
    lease_expires_at=clock_timestamp()+interval '2 minutes',fencing_token=1,attempt_count=1
   where id=v_bull_task returning fencing_token into v_token;

  v_quant:=jsonb_build_object(
    'status','analysis_complete',
    'source','binance-usdm-public-rest',
    'as_of',clock_timestamp()::text,
    'signal',jsonb_build_object(
      'signal_state','SIGNAL_READY','direction','LONG',
      'trade_plan',v_plan,'blockers','[]'::jsonb,
      'gate_reasons','[]'::jsonb,
      'formula_quality',jsonb_build_object('coverage_pass',true),
      'market_quality',jsonb_build_object('data_fresh',true)
    ),
    'proposal',v_plan,
    'safety',jsonb_build_object(
      'orders_created',false,'live_trading',false,'withdrawal',false
    )
  );
  v_result:=public.nexus_record_ict_quant_decision(
    v_bull_id,v_bull_task,'ict-quant-bridge-smoke',v_token,
    'quant-engine-b45-v1',v_quant
  );
  if v_result->>'status'<>'recorded' or v_result->>'decision_status'<>'ACCEPTED'
    or jsonb_array_length(v_result->'reason_codes')<>0 then
    raise exception 'valid aligned ICT/Quant proposal was not accepted: %',v_result;
  end if;
  select * into v_decision from nexus.quant_ict_quant_decisions
   where ict_result_id=v_bull_id and engine_version='quant-engine-b45-v1';
  if not found or v_decision.trade_plan->>'tp3'<>'106'
    or v_decision.decision_status<>'ACCEPTED' then
    raise exception 'accepted trade plan was not durably persisted';
  end if;

  v_result:=public.nexus_record_ict_quant_decision(
    v_bull_id,v_bull_task,'ict-quant-bridge-smoke',v_token,
    'quant-engine-b45-v1',v_quant
  );
  if v_result->>'status'<>'existing' then
    raise exception 'duplicate decision call did not return existing row: %',v_result;
  end if;

  update nexus.tasks set status='running',lease_owner='ict-quant-bridge-smoke',
    lease_expires_at=clock_timestamp()+interval '2 minutes',fencing_token=1,attempt_count=1
   where id=v_bear_task returning fencing_token into v_token;
  v_result:=public.nexus_record_ict_quant_decision(
    v_bear_id,v_bear_task,'ict-quant-bridge-smoke',v_token,
    'quant-engine-b45-v1',v_quant
  );
  if v_result->>'status'<>'recorded' or v_result->>'decision_status'<>'REJECTED'
    or not (v_result->'reason_codes' @> '["ICT_QUANT_DIRECTION_MISMATCH"]'::jsonb) then
    raise exception 'direction mismatch did not persist an explicit rejection: %',v_result;
  end if;
  if exists(select 1 from nexus.quant_ict_quant_decisions
    where ict_result_id=v_bear_id and trade_plan is not null) then
    raise exception 'rejected ICT signal must not persist an executable trade plan';
  end if;

  begin
    perform public.nexus_record_ict_quant_decision(
      v_bear_id,v_bear_task,'ict-quant-bridge-smoke',v_token+1,
      'quant-engine-b45-v1',v_quant
    );
    raise exception 'stale fencing token was unexpectedly accepted';
  exception when insufficient_privilege then
    null;
  end;

  if (select count(*) from nexus.quant_ict_quant_decisions
    where ict_result_id in (v_bull_id,v_bear_id))<>2 then
    raise exception 'duplicate decision rows were created';
  end if;
  if exists(select 1 from nexus.quant_ict_quant_decisions
    where symbol='BTCUSDT' and timeframe='M5' and ict_closed_candle_at=v_closed_at
      and engine_version='quant-engine-b45-v1' group by symbol,timeframe,ict_closed_candle_at,engine_version having count(*)>1) then
    raise exception 'duplicate proposal decisions exist for the same closed candle';
  end if;
  if not (select relrowsecurity and relforcerowsecurity
    from pg_class where oid='nexus.quant_ict_quant_decisions'::regclass) then
    raise exception 'proposal decision ledger RLS is not forced';
  end if;
  if has_table_privilege('anon','nexus.quant_ict_quant_decisions','SELECT')
    or has_table_privilege('authenticated','nexus.quant_ict_quant_decisions','SELECT')
    or has_table_privilege('service_role','nexus.quant_ict_quant_decisions','INSERT') then
    raise exception 'proposal decision ledger must remain RPC-only';
  end if;
  if has_function_privilege('anon','public.nexus_enqueue_due_ict_quant_tasks(timestamp with time zone)','EXECUTE')
    or has_function_privilege('authenticated','public.nexus_enqueue_due_ict_quant_tasks(timestamp with time zone)','EXECUTE')
    or not has_function_privilege('service_role','public.nexus_enqueue_due_ict_quant_tasks(timestamp with time zone)','EXECUTE')
    or has_function_privilege('anon','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE')
    or not has_function_privilege('service_role','public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb)','EXECUTE') then
    raise exception 'ICT Quant bridge RPC grants are not service-role-only';
  end if;
end $$;
rollback;
