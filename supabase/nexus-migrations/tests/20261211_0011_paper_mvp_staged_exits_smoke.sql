-- Disposable PostgreSQL integration smoke for the Paper Trading MVP staged exits.
-- Assumes the full nexus migration chain is applied. No production data is touched.
begin;

do $$
declare
  v_agent uuid;
  v_task1 uuid := '11111111-1111-4111-8111-111111111111';
  v_task2 uuid := '22222222-2222-4222-8222-222222222222';
  v_task3 uuid := '33333333-3333-4333-8333-333333333333';
  v_safety jsonb;
  v_plan jsonb;
  v_event jsonb;
  v_result jsonb;
  v_state jsonb;
  v_events int;
  v_event_row jsonb;
begin
  v_safety := nexus.nexus_paper_mvp_assert_safety();
  if (v_safety->>'paper_only')::boolean <> true
     or (v_safety->>'live_trading')::boolean <> false
     or (v_safety->>'execute_trade')::boolean <> false
     or (v_safety->>'withdraw')::boolean <> false
     or (v_safety->>'autonomy_stage')::int <> 1
     or (v_safety->>'daily_budget_usd')::numeric <> 0
     or (v_safety->>'starting_cash_usd')::numeric <> 10000 then
    raise exception 'paper_mvp_unsafe_virtual_account';
  end if;

  -- Enable only this disposable smoke transaction; production runtime controls are untouched.
  update nexus.runtime_controls set worker_enabled=true, paused=false, kill_switch=false,
    autonomy_stage=1, max_concurrency=1, daily_budget_usd=0 where id=true;

  insert into nexus.agents(division_code,name,version,status,capability_manifest,permission_profile_id,prompt_revision)
  values('04','Paper MVP Smoke Agent','test-1','approved',
    '{"paper_trade":true,"execute_trade":false,"withdraw":false}'::jsonb,
    'paper-mvp-smoke','test') returning id into v_agent;

  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token)
  values(v_task1,'paper.cycle','paper-mvp-smoke',v_agent,'running','propose','paper-mvp-smoke-1'::text,
    'paper-mvp-smoke-1',1,3,'paper-mvp-smoke',clock_timestamp()+interval '10 minutes',1),
         (v_task2,'paper.cycle','paper-mvp-smoke',v_agent,'running','propose','paper-mvp-smoke-2'::text,
    'paper-mvp-smoke-2',1,3,'paper-mvp-smoke',clock_timestamp()+interval '10 minutes',1),
         (v_task3,'paper.cycle','paper-mvp-smoke',v_agent,'running','propose','paper-mvp-smoke-3'::text,
    'paper-mvp-smoke-3',1,3,'paper-mvp-smoke',clock_timestamp()+interval '10 minutes',1);

  v_plan := jsonb_build_object(
    'id','mvp-plan-tp','symbol','BTCUSDT','side','LONG','entry_price',100,
    'entry_quantity',10,'notional_usd',1000,'stop_loss_price',98,
    'tp1_price',102,'tp2_price',104,'tp3_price',106,
    'provenance_ref','paper-mvp-smoke-tp');
  v_result := nexus.nexus_paper_mvp_open_plan(v_task1, 'paper-mvp-smoke', 1, v_plan);
  if v_result->>'status' <> 'opened' then raise exception 'paper_mvp_plan_open_failed'; end if;

  -- Partial TP ladder closes the position in three idempotent steps.
  v_event := jsonb_build_object('event_id','mvp-plan-tp:TP1','idempotency_key','mvp-plan-tp:TP1:exit',
    'stage','TP1','mark_price',102.1,'execution_price',102.0999,'quantity',3,
    'fee_usd',0.1225,'slippage_usd',0.03,'gross_pnl_usd',6.3,'net_pnl_usd',6.15,
    'provenance_ref','paper-mvp-smoke-tp');
  v_result := nexus.nexus_paper_mvp_record_exit('mvp-plan-tp', v_event);
  if v_result->>'status' <> 'recorded' or (v_result->>'remaining_quantity')::numeric <> 7 then
    raise exception 'paper_mvp_tp1_failed';
  end if;
  select to_jsonb(e) into v_event_row from nexus.paper_mvp_exit_events e where event_id='mvp-plan-tp:TP1';
  if (v_event_row->>'quantity')::numeric <> 3
     or (v_event_row->>'execution_price')::numeric = 102.0999
     or (v_event_row->>'fee_usd')::numeric <> round((v_event_row->>'execution_price')::numeric*3*0.0004,8) then
    raise exception 'paper_mvp_exit_values_not_derived';
  end if;
  -- TP3 cannot skip the TP2 stage even if the caller supplies a valid-looking event.
  begin
    perform nexus.nexus_paper_mvp_record_exit('mvp-plan-tp', jsonb_build_object(
      'event_id','mvp-plan-tp:early-tp3','idempotency_key','mvp-plan-tp:early-tp3:exit',
      'stage','TP3','mark_price',106.1,'provenance_ref','paper-mvp-smoke-tp'));
    raise exception 'paper_mvp_tp_stage_skip_accepted';
  exception when others then
    if sqlerrm = 'paper_mvp_tp_stage_skip_accepted' then raise; end if;
    if sqlerrm <> 'paper_mvp_tp_stage_out_of_order' then raise; end if;
  end;
  v_result := nexus.nexus_paper_mvp_record_exit('mvp-plan-tp', v_event);
  if v_result->>'status' <> 'duplicate' then raise exception 'paper_mvp_replay_not_idempotent'; end if;

  v_event := jsonb_build_object('event_id','mvp-plan-tp:TP2','idempotency_key','mvp-plan-tp:TP2:exit',
    'stage','TP2','mark_price',104.1,'execution_price',104.0896,'quantity',3,
    'fee_usd',0.125,'slippage_usd',0.031,'gross_pnl_usd',12.2,'net_pnl_usd',12.0,
    'provenance_ref','paper-mvp-smoke-tp');
  v_result := nexus.nexus_paper_mvp_record_exit('mvp-plan-tp', v_event);
  if v_result->>'status' <> 'recorded' or (v_result->>'remaining_quantity')::numeric <> 4 then
    raise exception 'paper_mvp_tp2_failed';
  end if;
  v_event := jsonb_build_object('event_id','mvp-plan-tp:TP3','idempotency_key','mvp-plan-tp:TP3:exit',
    'stage','TP3','mark_price',106.1,'execution_price',106.0894,'quantity',4,
    'fee_usd',0.17,'slippage_usd',0.042,'gross_pnl_usd',24.3,'net_pnl_usd',24.0,
    'provenance_ref','paper-mvp-smoke-tp');
  v_result := nexus.nexus_paper_mvp_record_exit('mvp-plan-tp', v_event);
  if v_result->>'status' <> 'recorded' or v_result->>'plan_status' <> 'CLOSED_TP'
     or (v_result->>'remaining_quantity')::numeric <> 0 then
    raise exception 'paper_mvp_tp3_failed';
  end if;
  v_state := nexus.nexus_paper_mvp_state('mvp-plan-tp');
  if jsonb_array_length(v_state->'events') <> 3 then raise exception 'paper_mvp_event_count_wrong'; end if;

  -- Stop loss on a second plan.
  v_plan := jsonb_build_object(
    'id','mvp-plan-sl','symbol','ETHUSDT','side','SHORT','entry_price',100,
    'entry_quantity',10,'notional_usd',1000,'stop_loss_price',102,
    'tp1_price',98,'tp2_price',96,'tp3_price',94,
    'provenance_ref','paper-mvp-smoke-sl');
  v_result := nexus.nexus_paper_mvp_open_plan(v_task2, 'paper-mvp-smoke', 1, v_plan);
  if v_result->>'status' <> 'opened' then raise exception 'paper_mvp_short_plan_open_failed'; end if;
  v_event := jsonb_build_object('event_id','mvp-plan-sl:SL','idempotency_key','mvp-plan-sl:SL:exit',
    'stage','SL','mark_price',102.1,'execution_price',102.1102,'quantity',10,
    'fee_usd',0.409,'slippage_usd',0.102,'gross_pnl_usd',-21,'net_pnl_usd',-21.4,
    'provenance_ref','paper-mvp-smoke-sl');
  v_result := nexus.nexus_paper_mvp_record_exit('mvp-plan-sl', v_event);
  if v_result->>'plan_status' <> 'CLOSED_SL' then raise exception 'paper_mvp_sl_failed'; end if;

  -- Replaying the final event after closure is a duplicate, not a closed-plan error.
  v_result := nexus.nexus_paper_mvp_record_exit('mvp-plan-sl', v_event);
  if v_result->>'status' <> 'duplicate' then raise exception 'paper_mvp_closed_replay_not_duplicate'; end if;

  -- Invalid levels and over-cap notional fail closed.
  begin
    perform nexus.nexus_paper_mvp_open_plan(v_task3, 'paper-mvp-smoke', 1, jsonb_build_object(
      'id','mvp-plan-bad','symbol','BTCUSDT','side','LONG','entry_price',100,
      'entry_quantity',10,'notional_usd',1000,'stop_loss_price',101,
      'tp1_price',102,'tp2_price',104,'tp3_price',106,'provenance_ref','paper-mvp-smoke-bad'));
    raise exception 'paper_mvp_invalid_levels_accepted';
  exception when others then
    if sqlerrm = 'paper_mvp_invalid_levels_accepted' then raise; end if;
    if sqlerrm <> 'paper_mvp_levels_invalid' then raise; end if;
  end;

  begin
    perform nexus.nexus_paper_mvp_open_plan(v_task3, 'paper-mvp-smoke', 1, jsonb_build_object(
      'id','mvp-plan-over','symbol','BTCUSDT','side','LONG','entry_price',100,
      'entry_quantity',100,'notional_usd',10000,'stop_loss_price',98,
      'tp1_price',102,'tp2_price',104,'tp3_price',106,'provenance_ref','paper-mvp-smoke-over'));
    raise exception 'paper_mvp_over_cap_notional_accepted';
  exception when others then
    if sqlerrm = 'paper_mvp_over_cap_notional_accepted' then raise; end if;
    if sqlerrm <> 'paper_mvp_notional_cap_exceeded' then raise; end if;
  end;


  -- Lease owner/fencing and cost-inclusive risk are checked at the DB boundary.
  begin
    perform nexus.nexus_paper_mvp_open_plan(v_task3, 'stale-worker', 1, jsonb_build_object(
      'id','mvp-plan-stale','symbol','BTCUSDT','side','LONG','entry_price',100,
      'entry_quantity',1,'notional_usd',100,'stop_loss_price',98,
      'tp1_price',102,'tp2_price',104,'tp3_price',106,'provenance_ref','paper-mvp-stale'));
    raise exception 'paper_mvp_stale_worker_accepted';
  exception when others then
    if sqlerrm = 'paper_mvp_stale_worker_accepted' then raise; end if;
    if sqlerrm <> 'paper_mvp_task_lease_or_contract_invalid' then raise; end if;
  end;

  begin
    perform nexus.nexus_paper_mvp_open_plan(v_task3, 'paper-mvp-smoke', 1, jsonb_build_object(
      'id','mvp-plan-fee-risk','symbol','BTCUSDT','side','LONG','entry_price',100,
      'entry_quantity',10,'notional_usd',1000,'stop_loss_price',90.0001,
      'tp1_price',102,'tp2_price',104,'tp3_price',106,'provenance_ref','paper-mvp-fee-risk'));
    raise exception 'paper_mvp_fee_risk_accepted';
  exception when others then
    if sqlerrm = 'paper_mvp_fee_risk_accepted' then raise; end if;
    if sqlerrm <> 'paper_mvp_risk_limit_exceeded' then raise; end if;
  end;

  select count(*) into v_events from nexus.paper_mvp_exit_events;
  if v_events <> 4 then raise exception 'paper_mvp_ledger_count_wrong'; end if;

  if has_table_privilege('anon','nexus.paper_mvp_exit_events','SELECT')
     or has_table_privilege('authenticated','nexus.paper_mvp_exit_events','INSERT') then
    raise exception 'paper_mvp_direct_access_not_revoked';
  end if;
end $$;

rollback;
