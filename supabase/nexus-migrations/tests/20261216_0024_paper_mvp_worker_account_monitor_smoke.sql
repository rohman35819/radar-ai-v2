-- Disposable PostgreSQL integration smoke for proposal-driven paper worker/account monitor.
-- Runs after 20261211_0011 and 20261216_0023 in a rollback transaction.
begin;

do $$
declare
  v_agent uuid;
  v_cycle uuid := '44444444-4444-4444-8444-444444444444';
  v_monitor uuid := '55555555-5555-4555-8555-555555555555';
  v_open jsonb;
  v_result jsonb;
  v_account jsonb;
  v_plan nexus.paper_mvp_plans%rowtype;
  v_entry nexus.paper_mvp_fills%rowtype;
  v_exit nexus.paper_mvp_fills%rowtype;
  v_followup int;
  v_claim_definition text;
  v_proposed_agent uuid;
  v_claimed_count int;
  v_disabled_task uuid := '77777777-7777-4777-8777-777777777777';
begin
  if (select paper_worker_enabled from nexus.runtime_controls where id=true) is distinct from false then
    raise exception 'paper_mvp_db_gate_must_default_off';
  end if;
  update nexus.runtime_controls set worker_enabled=true,paper_worker_enabled=true,
    paused=false,kill_switch=false,autonomy_stage=1,max_concurrency=1,daily_budget_usd=0 where id=true;

  if not exists(select 1 from nexus.agents where division_code='04'
    and name='Paper Trading Agent' and version='1.0.0' and status='proposed'
    and capability_manifest->>'paper_trade'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'withdraw'='false') then
    raise exception 'paper_mvp_agent_not_staged_as_proposed';
  end if;

  insert into nexus.agents(division_code,name,version,status,capability_manifest,permission_profile_id,prompt_revision)
  values('04','Paper Trading Agent','smoke-1','approved',
    '{"paper_trade":true,"read_public_market":true,"execute_trade":false,"withdraw":false,"read_private_account":false}'::jsonb,
    'paper-mvp-monitor-smoke','test') returning id into v_agent;

  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,lease_owner,lease_expires_at,fencing_token)
  values(v_cycle,'paper.cycle','paper-mvp-worker-smoke',v_agent,'running','propose',
    '{"schema_version":"paper-proposal.v1"}','paper-mvp-cycle-smoke',1,3,
    'paper-mvp-smoke',clock_timestamp()+interval '10 minutes',1),
    (v_monitor,'paper.monitor','paper-mvp-worker-smoke',v_agent,'running','propose',
    '{"schema_version":"paper-monitor.v1"}','paper-mvp-monitor-smoke',1,3,
    'paper-mvp-smoke',clock_timestamp()+interval '10 minutes',1);

  v_open:=nexus.nexus_paper_mvp_open_plan_with_fill(v_cycle,'paper-mvp-smoke',1,jsonb_build_object(
    'id','paper-mvp-ledger-smoke','symbol','BTCUSDT','side','LONG',
    'entry_price',100,'entry_quantity',10,'notional_usd',1000,
    'stop_loss_price',98,'tp1_price',102,'tp2_price',104,'tp3_price',106,
    'provenance_ref','paper-mvp-proposal-smoke'));
  if v_open->>'status'<>'opened' or v_open->>'entry_fill_id'<>'paper-mvp-ledger-smoke:ENTRY' then
    raise exception 'paper_mvp_entry_fill_not_persisted';
  end if;
  -- Replaying the same fenced task returns the committed entry instead of inserting another.
  v_result:=nexus.nexus_paper_mvp_open_plan_with_fill(v_cycle,'paper-mvp-smoke',1,jsonb_build_object(
    'id','paper-mvp-ledger-smoke','symbol','BTCUSDT','side','LONG',
    'entry_price',100,'entry_quantity',10,'notional_usd',1000,
    'stop_loss_price',98,'tp1_price',102,'tp2_price',104,'tp3_price',106,
    'provenance_ref','paper-mvp-proposal-smoke'));
  if v_result->>'status'<>'opened' or (v_result->>'duplicate')::boolean is distinct from true then
    raise exception 'paper_mvp_entry_replay_not_idempotent';
  end if;

  begin
    perform nexus.nexus_paper_mvp_open_plan_with_fill(v_cycle,'stale-paper-worker',1,jsonb_build_object(
      'id','paper-mvp-ledger-smoke','symbol','BTCUSDT','side','LONG',
      'entry_price',100,'entry_quantity',10,'notional_usd',1000,
      'stop_loss_price',98,'tp1_price',102,'tp2_price',104,'tp3_price',106,
      'provenance_ref','paper-mvp-proposal-smoke'));
    raise exception 'paper_mvp_stale_entry_worker_accepted';
  exception when others then
    if sqlerrm='paper_mvp_stale_entry_worker_accepted' then raise; end if;
    if sqlerrm<>'paper_mvp_task_lease_or_contract_invalid' then raise; end if;
  end;
  begin
    perform nexus.nexus_paper_mvp_monitor_cycle(v_monitor,'stale-paper-worker',1,'{"BTCUSDT":102.1}'::jsonb);
    raise exception 'paper_mvp_stale_monitor_worker_accepted';
  exception when others then
    if sqlerrm='paper_mvp_stale_monitor_worker_accepted' then raise; end if;
    if sqlerrm<>'paper_mvp_monitor_lease_invalid' then raise; end if;
  end;
  update nexus.runtime_controls set kill_switch=true where id=true;
  begin
    perform nexus.nexus_paper_mvp_monitor_cycle(v_monitor,'paper-mvp-smoke',1,'{"BTCUSDT":102.1}'::jsonb);
    raise exception 'paper_mvp_monitor_ignored_kill_switch';
  exception when others then
    if sqlerrm='paper_mvp_monitor_ignored_kill_switch' then raise; end if;
    if sqlerrm<>'paper_mvp_monitor_runtime_denied' then raise; end if;
  end;
  update nexus.runtime_controls set kill_switch=false where id=true;

  select * into v_entry from nexus.paper_mvp_fills where stage='ENTRY'
    and plan_id='paper-mvp-ledger-smoke';
  if not found or v_entry.side<>'ENTRY_LONG' or v_entry.quantity<>10
    or v_entry.execution_price<=v_entry.reference_price
    or v_entry.fee_usd<=0 or v_entry.margin_delta_usd>=0 then
    raise exception 'paper_mvp_entry_fill_accounting_invalid';
  end if;

  v_result:=nexus.nexus_paper_mvp_monitor_cycle(v_monitor,'paper-mvp-smoke',1,'{"BTCUSDT":102.1}'::jsonb);
  if v_result->>'status'<>'processed' or (v_result->>'processed_exits')::int<>1
    or (v_result->>'open_positions')::int<>1 then
    raise exception 'paper_mvp_monitor_tp1_not_processed';
  end if;
  select * into v_plan from nexus.paper_mvp_plans where plan_id='paper-mvp-ledger-smoke';
  if v_plan.remaining_quantity<>7 or v_plan.margin_remaining_usd>=v_plan.entry_margin_usd then
    raise exception 'paper_mvp_partial_margin_not_released';
  end if;
  select * into v_exit from nexus.paper_mvp_fills where plan_id='paper-mvp-ledger-smoke' and stage='TP1';
  if not found or v_exit.side<>'EXIT' or v_exit.quantity<>3
    or v_exit.execution_price=v_exit.reference_price or v_exit.fee_usd<=0
    or v_exit.margin_delta_usd<=0 or v_exit.net_pnl_usd>=v_exit.gross_pnl_usd then
    raise exception 'paper_mvp_exit_fill_accounting_invalid';
  end if;

  v_account:=nexus.nexus_paper_mvp_account_state();
  if (v_account->>'fill_count')::int<>2
    or (v_account->>'fees_usd')::numeric<=0
    or (v_account->>'slippage_usd')::numeric<=0
    or (v_account->>'open_position_count')::int<>1
    or (v_account->>'mark_complete')::boolean is distinct from true
    or v_account->>'equity_usd' is null then
    raise exception 'paper_mvp_account_state_not_reconciled';
  end if;
  select count(*) into v_followup from nexus.tasks
    where task_type='paper.monitor' and requested_by='system:paper-monitor'
      and idempotency_key='paper-monitor:after:'||v_monitor::text and status='queued';
  if v_followup<>1 then raise exception 'paper_mvp_monitor_not_rescheduled'; end if;

  -- A duplicate invocation cannot create another fill for the same staged event.
  v_result:=nexus.nexus_paper_mvp_monitor_cycle(v_monitor,'paper-mvp-smoke',1,'{"BTCUSDT":102.1}'::jsonb);
  if (select count(*) from nexus.paper_mvp_fills where plan_id='paper-mvp-ledger-smoke')<>2 then
    raise exception 'paper_mvp_monitor_replay_created_duplicate_fill';
  end if;

  select pg_get_functiondef('public.nexus_claim_task(text,integer,boolean)'::regprocedure) into v_claim_definition;
  if position('division.audit' in v_claim_definition)=0
    or position('orchestration.handoff' in v_claim_definition)=0
    or position('paper.cycle' in v_claim_definition)=0
    or position('paper.monitor' in v_claim_definition)=0 then
    raise exception 'paper_mvp_claim_function_regressed_existing_task_types';
  end if;
  if has_function_privilege('service_role','nexus.nexus_paper_mvp_record_exit(text,jsonb)','EXECUTE')
    or has_function_privilege('service_role','nexus.nexus_paper_mvp_open_plan(uuid,text,bigint,jsonb)','EXECUTE') then
    raise exception 'paper_mvp_raw_mutation_rpc_must_not_be_directly_executable';
  end if;

  -- A proposed Paper Agent must never claim paper tasks before Divisi approval.
  select id into v_proposed_agent from nexus.agents where division_code='04'
    and name='Paper Trading Agent' and version='1.0.0' and status='proposed';
  update nexus.tasks set status='succeeded',lease_owner=null,lease_expires_at=null
    where task_type in ('paper.cycle','paper.monitor');
  insert into nexus.tasks(task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts)
  values('paper.cycle','paper-proposed-agent-smoke',v_proposed_agent,'queued','propose',
    '{"schema_version":"paper-proposal.v1","decision_id":"66666666-6666-4666-8666-666666666666"}',
    'paper-proposed-agent-claim-denied',0,3);
  select count(*) into v_claimed_count from public.nexus_claim_task('paper-proposed-agent-smoke',90,true);
  if v_claimed_count<>0 or not exists(select 1 from nexus.tasks
    where requested_by='paper-proposed-agent-smoke' and status='queued') then
    raise exception 'paper_mvp_proposed_agent_was_claimed';
  end if;

  -- The independent database gate blocks even an approved Paper Agent while OFF.
  update nexus.runtime_controls set paper_worker_enabled=false where id=true;
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts)
  values(v_disabled_task,'paper.cycle','paper-db-gate-smoke',v_agent,'queued','propose',
    '{"schema_version":"paper-proposal.v1","decision_id":"88888888-8888-4888-8888-888888888888"}',
    'paper-db-gate-disabled',0,3);
  select count(*) into v_claimed_count from public.nexus_claim_task('paper-db-gate-smoke',90,true);
  if v_claimed_count<>0 or not exists(select 1 from nexus.tasks where id=v_disabled_task and status='queued') then
    raise exception 'paper_mvp_database_gate_not_enforced';
  end if;

  if has_table_privilege('anon','nexus.paper_mvp_fills','SELECT')
    or has_table_privilege('authenticated','nexus.paper_mvp_marks','INSERT') then
    raise exception 'paper_mvp_new_ledger_direct_access_not_revoked';
  end if;
end $$;

rollback;
