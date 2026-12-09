-- Disposable PostgreSQL smoke for the private atomic Paper Trading ledger.
begin;
do $$
declare
  v_agent uuid;
  v_source uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_task uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  v_exit_task uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  v_bad_task uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  v_expired_task uuid := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  v_kill_task uuid := 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  v_no_signal uuid := '99999999-9999-4999-8999-999999999999';
  v_stale_fence uuid := '12121212-1212-4212-8212-121212121212';
  v_result jsonb;
  v_qty numeric := 999::numeric / 100.01;
  v_exit_execution numeric;
  v_exit_fee numeric;
  v_exit_slippage numeric;
  v_exit_gross numeric;
  v_entry_state jsonb;
  v_input jsonb;
  v_intent jsonb;
  v_fill jsonb;
  v_state jsonb := '{"status":"SCANNING","equityUsd":9999.2,"realisedPnlUsd":0,"openPositions":[],"log":[],"equityCurve":[],"lastEvaluatedAt":1796472000000,"paperOnly":true,"liveTrading":false}'::jsonb;
begin
  perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
    'paper-ledger-smoke','disposable atomic paper ledger test');

  insert into nexus.agents(division_code,name,version,status,capability_manifest,permission_profile_id,prompt_revision)
  values('04','Paper Ledger Smoke Agent','test-1','approved',
    '{"paper_trade":true,"execute_trade":false,"withdraw":false}'::jsonb,
    'paper-ledger-smoke','test')
  returning id into v_agent;

  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,output_ref)
  values(v_source,'quant.analyze','paper-ledger-smoke',v_agent,'succeeded','propose',
    '{"symbol":"BTCUSDT","timeframe":"H1"}','paper-source-smoke',1,3,null,null,0,
    'quant.analyze:' || jsonb_build_object(
      'symbol','BTCUSDT','timeframe','H1','signal_state','WARMUP_REQUIRED','direction','NOT_EMITTED',
      'composite_alpha_score',null,'reference_price',100,'generated_at',clock_timestamp(),
      'risk_filter_strength',0.9,'diagnostics',jsonb_build_object('atr',0.2),
      'market',jsonb_build_object('symbol','BTCUSDT','lastPrice',100,
        'updatedAt',(extract(epoch from clock_timestamp())*1000)::bigint,
        'ticker',jsonb_build_object('bidPrice',99.99,'askPrice',100.01),
        'orderBook',jsonb_build_object('bids',jsonb_build_array(1,2,3,4,5),
          'asks',jsonb_build_array(1,2,3,4,5))))::text);

  begin
    perform public.nexus_enqueue_paper_cycle_from_quant(v_source,4,1);
    raise exception 'warmup-required Quant output unexpectedly enqueued paper cycle';
  exception when others then
    if sqlerrm = 'warmup-required Quant output unexpectedly enqueued paper cycle' then raise; end if;
    if sqlerrm <> 'paper_cycle_enqueue_signal_or_market_not_ready' then raise; end if;
  end;
  if exists(select 1 from nexus.tasks where idempotency_key='paper-cycle:' || v_source::text) then
    raise exception 'warmup-required Quant output created a paper task';
  end if;

  -- NO_SIGNAL / NEUTRAL output with otherwise valid market data must not enqueue.
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,output_ref)
  values(v_no_signal,'quant.analyze','paper-ledger-smoke',v_agent,'succeeded','propose',
    '{"symbol":"BTCUSDT","timeframe":"H1"}','paper-no-signal-smoke',1,3,
    'quant.analyze:' || jsonb_build_object(
      'symbol','BTCUSDT','timeframe','H1','signal_state','NO_SIGNAL','direction','NEUTRAL',
      'composite_alpha_score',0.09939,'reference_price',100,'generated_at',clock_timestamp(),
      'risk_filter_strength',0.9,'diagnostics',jsonb_build_object('atr',0.2),
      'market',jsonb_build_object('symbol','BTCUSDT','lastPrice',100,
        'updatedAt',(extract(epoch from clock_timestamp())*1000)::bigint,
        'ticker',jsonb_build_object('bidPrice',99.99,'askPrice',100.01),
        'orderBook',jsonb_build_object('bids',jsonb_build_array(1,2,3,4,5),
          'asks',jsonb_build_array(1,2,3,4,5))))::text);
  begin
    perform public.nexus_enqueue_paper_cycle_from_quant(v_no_signal,4,1);
    raise exception 'NO_SIGNAL Quant output unexpectedly enqueued paper cycle';
  exception when others then
    if sqlerrm = 'NO_SIGNAL Quant output unexpectedly enqueued paper cycle' then raise; end if;
    if sqlerrm <> 'paper_cycle_enqueue_signal_or_market_not_ready' then raise; end if;
  end;
  if exists(select 1 from nexus.tasks where idempotency_key='paper-cycle:' || v_no_signal::text) then
    raise exception 'NO_SIGNAL Quant output created a paper task';
  end if;

  update nexus.tasks set output_ref = 'quant.analyze:' || jsonb_build_object(
    'symbol','BTCUSDT','timeframe','H1','signal_state','SIGNAL_CONFIRMED','direction','LONG',
    'composite_alpha_score',0.9,'reference_price',100,'generated_at',clock_timestamp(),
    'risk_filter_strength',0.9,'diagnostics',jsonb_build_object('atr',0.2),
    'market',jsonb_build_object('symbol','BTCUSDT','lastPrice',100,
      'updatedAt',(extract(epoch from clock_timestamp())*1000)::bigint,
      'ticker',jsonb_build_object('bidPrice',99.99,'askPrice',100.01),
      'orderBook',jsonb_build_object('bids',jsonb_build_array(
        jsonb_build_object('price',99.9,'qty',10000),jsonb_build_object('price',99.8,'qty',10000),
        jsonb_build_object('price',99.7,'qty',10000),jsonb_build_object('price',99.6,'qty',10000),
        jsonb_build_object('price',99.5,'qty',10000)),
        'asks',jsonb_build_array(
        jsonb_build_object('price',100.1,'qty',10000),jsonb_build_object('price',100.2,'qty',10000),
        jsonb_build_object('price',100.3,'qty',10000),jsonb_build_object('price',100.4,'qty',10000),
        jsonb_build_object('price',100.5,'qty',10000)))))::text
   where id=v_source;
  v_result := public.nexus_enqueue_paper_cycle_from_quant(v_source,4,1);
  if v_result->>'status' <> 'enqueued'
     or not exists(select 1 from nexus.tasks where id=(v_result->>'task_id')::uuid
       and task_type='paper.cycle' and status='queued') then
    raise exception 'verified directional Quant output did not enqueue paper cycle';
  end if;

  v_input := jsonb_build_object('schema_version','paper-cycle.v1','signal',jsonb_build_object(
    'task_id',v_task::text,'symbol','BTCUSDT','direction','LONG','compositeAlphaScore',0.9,
    'reference_price',100,'as_of',clock_timestamp()::text,'source_task_id',v_source::text,
    'provenance_ref',v_source::text,'valid',true),
    'execution',jsonb_build_object('fee_bps',4,'slippage_bps',1));
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_task,'paper.cycle','paper-ledger-smoke',v_agent,'running','propose',v_input::text,
    'paper-cycle-smoke',1,3,'paper-smoke-worker',clock_timestamp()+interval '90 seconds',7,
    clock_timestamp()+interval '10 minutes');

  v_state := jsonb_set(v_state,'{openPositions}',jsonb_build_array(jsonb_build_object(
    'id','paper-position-1','symbol','BTCUSDT','timeframe','M5','side','LONG',
    'entryPrice',100.01,'referenceEntryPrice',100,'marginUsd',333,'notionalUsd',999,
    'quantity',v_qty,'takeProfitPrice',110.011,'stopLossPrice',95.0095,
    'openedAt',1796472000000,'score',0.9,'kellyFraction',0.05,'marginMode','ISOLATED',
    'leverage',3,'entryFeeUsd',0.3996,'entrySlippageUsd',0.09989001)));
  v_entry_state := v_state;
  v_intent := jsonb_build_object('idempotency_key',v_task::text||':paper-cycle',
    'intent_id',v_task::text,'symbol','BTCUSDT','side','ENTRY_LONG','quantity',v_qty,
    'reference_price',100,'provenance_ref',v_source::text,'status','recorded');
  v_fill := jsonb_build_object('fill_id',v_task::text||':paper-fill','intent_id',v_task::text,
    'symbol','BTCUSDT','side','ENTRY_LONG','quantity',v_qty,'reference_price',100,
    'execution_price',100.01,'fee_usd',0.3996,'slippage_usd',0.09989001,
    'realized_pnl_usd',0,'margin_usd',333,'leverage',3,'notional_usd',999,
    'position_id','paper-position-1','provenance_ref',v_source::text);

  v_result := public.nexus_commit_paper_cycle(v_task,'paper-smoke-worker',7,v_intent,v_fill,v_state);
  if v_result->>'status' <> 'completed' or (v_result->>'revision')::bigint <> 1 then
    raise exception 'atomic paper cycle did not complete';
  end if;
  if (select count(*) from nexus.paper_intents where task_id=v_task) <> 1
     or (select count(*) from nexus.paper_orders where task_id=v_task) <> 1
     or (select count(*) from nexus.paper_fills where task_id=v_task) <> 1
     or (select count(*) from nexus.paper_ledger where task_id=v_task) <> 1
     or (select revision from nexus.paper_accounts where id=true) <> 1
     or (select status from nexus.tasks where id=v_task) <> 'succeeded' then
    raise exception 'atomic paper cycle omitted a durable effect';
  end if;

  v_result := public.nexus_commit_paper_cycle(v_task,'paper-smoke-worker',7,v_intent,v_fill,v_state);
  if v_result->>'status' <> 'replayed'
     or (select count(*) from nexus.paper_fills where task_id=v_task) <> 1
     or (select revision from nexus.paper_accounts where id=true) <> 1 then
    raise exception 'paper duplicate delivery was not idempotent';
  end if;

  v_result := public.nexus_read_paper_state();
  if v_result->>'revision' <> '1'
     or v_result->'state' <> v_entry_state
     or (v_result->>'starting_cash_usd')::numeric <> 10000 then
    raise exception 'paper state read RPC did not return the committed state';
  end if;

  -- Close the actual LONG position: exit slippage is adverse (sell below mark),
  -- and the same engine-derived quantity, margin, leverage and notional must match.
  v_exit_execution := round(112::numeric * (1 - 1::numeric / 10000),10);
  v_exit_fee := round(v_exit_execution * v_qty * 4 / 10000,8);
  v_exit_slippage := round(112::numeric * v_qty / 10000,8);
  v_exit_gross := (v_exit_execution - 100.01) * v_qty;
  v_input := jsonb_build_object('schema_version','paper-cycle.v1','signal',jsonb_build_object(
    'task_id',v_exit_task::text,'symbol','BTCUSDT','direction','NEUTRAL','compositeAlphaScore',0,
    'reference_price',112,'as_of',clock_timestamp()::text,'source_task_id',v_source::text,
    'provenance_ref',v_source::text,'valid',true),
    'execution',jsonb_build_object('fee_bps',4,'slippage_bps',1));
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_exit_task,'paper.cycle','paper-ledger-smoke',v_agent,'running','propose',v_input::text,
    'paper-cycle-exit-smoke',1,3,'paper-smoke-worker',clock_timestamp()+interval '90 seconds',9,
    clock_timestamp()+interval '10 minutes');
  v_state := jsonb_set(v_entry_state,'{equityUsd}',to_jsonb(10000::numeric + v_exit_gross - 0.3996 - v_exit_fee));
  v_state := jsonb_set(v_state,'{realisedPnlUsd}',to_jsonb(v_exit_gross - 0.3996 - v_exit_fee));
  v_state := jsonb_set(v_state,'{openPositions}','[]'::jsonb);
  v_state := jsonb_set(v_state,'{log}',jsonb_build_array(jsonb_build_object(
    'id','paper-position-1','symbol','BTCUSDT','side','LONG','quantity',v_qty,
    'entryPrice',100.01,'marginUsd',333,'leverage',3,'notionalUsd',999,'quantity',v_qty,
    'entryFeeUsd',0.3996,'entrySlippageUsd',0.09989001,
    'exitFeeUsd',v_exit_fee,'feeUsd',0.3996+v_exit_fee,
    'slippageUsd',0.09989001+v_exit_slippage,'exitSlippageUsd',v_exit_slippage,
    'referenceExitPrice',112,'exitPrice',v_exit_execution,
    'grossPnlUsd',v_exit_gross,'pnlUsd',v_exit_gross-0.3996-v_exit_fee)));
  v_intent := jsonb_build_object('idempotency_key',v_exit_task::text||':paper-cycle',
    'intent_id',v_exit_task::text,'symbol','BTCUSDT','side','EXIT','quantity',v_qty,
    'reference_price',112,'provenance_ref',v_source::text,'status','recorded');
  v_fill := jsonb_build_object('fill_id',v_exit_task::text||':paper-fill','intent_id',v_exit_task::text,
    'symbol','BTCUSDT','side','EXIT','quantity',v_qty,'reference_price',112,
    'execution_price',v_exit_execution,'fee_usd',v_exit_fee,'slippage_usd',v_exit_slippage,
    'realized_pnl_usd',v_exit_gross,'margin_usd',333,'leverage',3,'notional_usd',999,
    'position_id','paper-position-1','provenance_ref',v_source::text);
  v_result := public.nexus_commit_paper_cycle(v_exit_task,'paper-smoke-worker',9,v_intent,v_fill,v_state);
  if v_result->>'status' <> 'completed'
     or (select count(*) from nexus.paper_fills) <> 2
     or (select count(*) from nexus.paper_positions) <> 0
     or (select revision from nexus.paper_accounts where id=true) <> 2 then
    raise exception 'paper exit cycle failed to reconcile and commit';
  end if;

  -- A second entry task that exceeds the notional cap must roll back every effect.
  v_state := v_entry_state;
  v_state := jsonb_set(v_state,'{openPositions,0,quantity}',to_jsonb(20::numeric));
  v_state := jsonb_set(v_state,'{openPositions,0,marginUsd}',to_jsonb(666.67::numeric));
  v_state := jsonb_set(v_state,'{openPositions,0,notionalUsd}',to_jsonb(2000.01::numeric));
  v_intent := jsonb_build_object('idempotency_key',v_bad_task::text||':paper-cycle',
    'intent_id',v_bad_task::text,'symbol','BTCUSDT','side','ENTRY_LONG','quantity',20,
    'reference_price',100,'provenance_ref',v_source::text,'status','recorded');
  v_fill := jsonb_build_object('fill_id',v_bad_task::text||':paper-fill','intent_id',v_bad_task::text,
    'symbol','BTCUSDT','side','ENTRY_LONG','quantity',20,'reference_price',100,
    'execution_price',100.01,'fee_usd',0.8,'slippage_usd',0.2,'realized_pnl_usd',0,
    'margin_usd',666.67,'leverage',3,'notional_usd',2000.01,'position_id','paper-position-1',
    'provenance_ref',v_source::text);
  v_bad_task := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  v_input := jsonb_build_object('schema_version','paper-cycle.v1','signal',jsonb_build_object(
    'task_id',v_bad_task::text,'symbol','BTCUSDT','direction','LONG','compositeAlphaScore',0.9,
    'reference_price',100,'as_of',clock_timestamp()::text,'source_task_id',v_source::text,
    'provenance_ref',v_source::text,'valid',true),
    'execution',jsonb_build_object('fee_bps',4,'slippage_bps',1));
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_bad_task,'paper.cycle','paper-ledger-smoke',v_agent,'running','propose',v_input::text,
    'paper-cycle-over-cap',1,3,'paper-smoke-worker',clock_timestamp()+interval '90 seconds',8,
    clock_timestamp()+interval '10 minutes');
  begin
    perform public.nexus_commit_paper_cycle(v_bad_task,'paper-smoke-worker',8,v_intent,v_fill,v_state);
    raise exception 'over-cap paper cycle unexpectedly succeeded';
  exception when others then
    if sqlerrm = 'over-cap paper cycle unexpectedly succeeded' then raise; end if;
  end;
  if exists(select 1 from nexus.paper_intents where task_id=v_bad_task)
     or exists(select 1 from nexus.paper_fills where task_id=v_bad_task)
     or exists(select 1 from nexus.paper_ledger where task_id=v_bad_task)
     or (select revision from nexus.paper_accounts where id=true) <> 2 then
    raise exception 'rejected paper cycle left partial writes';
  end if;

  -- A stale lease/fencing token must not write any paper effect.
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_expired_task,'paper.cycle','paper-ledger-smoke',v_agent,'running','propose','{}',
    'paper-expired-lease',1,3,'paper-smoke-worker',clock_timestamp()-interval '1 second',12,
    clock_timestamp()+interval '10 minutes');
  begin
    perform public.nexus_commit_paper_cycle(v_expired_task,'paper-smoke-worker',12,'{}','{}','{}');
    raise exception 'expired paper lease unexpectedly committed';
  exception when others then
    if sqlerrm = 'expired paper lease unexpectedly committed' then raise; end if;
    if sqlerrm <> 'paper_cycle_lease_or_fence_invalid' then raise; end if;
  end;
  if exists(select 1 from nexus.paper_intents where task_id=v_expired_task)
     or exists(select 1 from nexus.paper_fills where task_id=v_expired_task)
     or exists(select 1 from nexus.paper_ledger where task_id=v_expired_task) then
    raise exception 'expired paper lease left partial effects';
  end if;

  -- A valid, unexpired lease with a stale fencing token must not write any effect.
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_stale_fence,'paper.cycle','paper-ledger-smoke',v_agent,'running','propose','{}',
    'paper-stale-fence',1,3,'paper-smoke-worker',clock_timestamp()+interval '90 seconds',21,
    clock_timestamp()+interval '10 minutes');
  begin
    perform public.nexus_commit_paper_cycle(v_stale_fence,'paper-smoke-worker',22,'{}','{}','{}');
    raise exception 'stale fencing token unexpectedly committed';
  exception when others then
    if sqlerrm = 'stale fencing token unexpectedly committed' then raise; end if;
    if sqlerrm <> 'paper_cycle_lease_or_fence_invalid' then raise; end if;
  end;
  if exists(select 1 from nexus.paper_intents where task_id=v_stale_fence)
     or exists(select 1 from nexus.paper_fills where task_id=v_stale_fence)
     or exists(select 1 from nexus.paper_ledger where task_id=v_stale_fence) then
    raise exception 'stale fencing token left partial effects';
  end if;

  -- The global kill switch blocks commit even when the task has a valid lease.
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token,deadline_at)
  values(v_kill_task,'paper.cycle','paper-ledger-smoke',v_agent,'running','propose','{}',
    'paper-kill-switch',1,3,'paper-smoke-worker',clock_timestamp()+interval '90 seconds',13,
    clock_timestamp()+interval '10 minutes');
  perform public.nexus_set_runtime_controls(false,false,true,1::smallint,1::smallint,0::numeric,
    'paper-ledger-smoke','verify disabled worker plus kill switch blocks commit');
  begin
    perform public.nexus_commit_paper_cycle(v_kill_task,'paper-smoke-worker',13,'{}','{}','{}');
    raise exception 'paper kill switch unexpectedly allowed commit';
  exception when others then
    if sqlerrm = 'paper kill switch unexpectedly allowed commit' then raise; end if;
    if sqlerrm <> 'paper_cycle_runtime_controls_denied' then raise; end if;
  end;
  update nexus.runtime_controls set kill_switch=false where id=true;
  if exists(select 1 from nexus.paper_intents where task_id=v_kill_task)
     or exists(select 1 from nexus.paper_fills where task_id=v_kill_task)
     or exists(select 1 from nexus.paper_ledger where task_id=v_kill_task) then
    raise exception 'kill-switch paper task left partial effects';
  end if;

  if has_table_privilege('anon','nexus.paper_accounts','select')
     or has_table_privilege('authenticated','nexus.paper_accounts','select')
     or has_table_privilege('service_role','nexus.paper_accounts','select')
     or has_function_privilege('anon','public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb)','execute')
     or has_function_privilege('authenticated','public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb)','execute')
     or not has_function_privilege('service_role','public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb)','execute')
     or has_function_privilege('anon','nexus.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb)','execute')
     or has_function_privilege('authenticated','nexus.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb)','execute')
     or not has_function_privilege('service_role','nexus.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb)','execute')
     or has_function_privilege('anon','public.nexus_read_paper_state()','execute')
     or has_function_privilege('authenticated','public.nexus_read_paper_state()','execute')
     or not has_function_privilege('service_role','public.nexus_read_paper_state()','execute')
     or has_function_privilege('anon','nexus.nexus_read_paper_state()','execute')
     or has_function_privilege('authenticated','nexus.nexus_read_paper_state()','execute')
     or not has_function_privilege('service_role','nexus.nexus_read_paper_state()','execute')
     or has_function_privilege('anon','public.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric)','execute')
     or has_function_privilege('authenticated','public.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric)','execute')
     or not has_function_privilege('service_role','public.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric)','execute')
     or has_function_privilege('anon','nexus.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric)','execute')
     or has_function_privilege('authenticated','nexus.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric)','execute')
     or not has_function_privilege('service_role','nexus.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric)','execute')
     or (select prosecdef from pg_proc where oid='public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb)'::regprocedure) then
    raise exception 'paper ledger privilege boundary failed';
  end if;

  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='nexus' and c.relname in
      ('paper_accounts','paper_intents','paper_orders','paper_positions','paper_fills','paper_ledger')
      and (not c.relrowsecurity or not c.relforcerowsecurity)) then
    raise exception 'paper ledger forced RLS missing';
  end if;

  begin
    update nexus.paper_ledger set amount_usd = amount_usd + 1 where task_id = v_task;
    raise exception 'append-only paper ledger unexpectedly allowed update';
  exception when others then
    if sqlerrm = 'append-only paper ledger unexpectedly allowed update' then raise; end if;
    if sqlerrm <> 'paper_history_is_append_only' then raise; end if;
  end;
end $$;
rollback;
