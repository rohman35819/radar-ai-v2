-- Additive private ledger for the Paper Trading MVP staged-exit layer.
-- Virtual balance only. No exchange client, no order submission, no withdrawal.
-- Applied only to disposable PostgreSQL in tests; not deployed to production here.
begin;

create table nexus.paper_mvp_accounts (
  id boolean primary key default true check (id = true),
  starting_cash_usd numeric(24,8) not null check (starting_cash_usd > 0),
  account_id text not null check (account_id ~ '^[a-z0-9-]{3,64}$'),
  paper_only boolean not null check (paper_only),
  live_trading boolean not null check (not live_trading),
  execute_trade boolean not null check (not execute_trade),
  withdraw boolean not null check (not withdraw),
  autonomy_stage smallint not null check (autonomy_stage = 1),
  daily_budget_usd numeric(24,8) not null check (daily_budget_usd = 0),
  fee_bps numeric(8,4) not null check (fee_bps between 0 and 10),
  slippage_bps numeric(8,4) not null check (slippage_bps between 0 and 10),
  max_exposure numeric(8,6) not null check (max_exposure > 0 and max_exposure <= 0.1),
  created_at timestamptz not null default now()
);

insert into nexus.paper_mvp_accounts (
  id, starting_cash_usd, account_id, paper_only, live_trading, execute_trade,
  withdraw, autonomy_stage, daily_budget_usd, fee_bps, slippage_bps, max_exposure
) values (true, 10000, 'radar-paper-virtual-001', true, false, false, false, 1, 0, 4, 1, 0.1);

create table nexus.paper_mvp_plans (
  plan_id text primary key,
  task_id uuid not null unique references nexus.tasks(id) on delete restrict,
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  side text not null check (side in ('LONG','SHORT')),
  entry_price numeric(24,10) not null check (entry_price > 0),
  entry_quantity numeric(30,12) not null check (entry_quantity > 0),
  notional_usd numeric(24,8) not null check (notional_usd > 0),
  stop_loss_price numeric(24,10) not null check (stop_loss_price > 0),
  tp1_price numeric(24,10) not null check (tp1_price > 0),
  tp2_price numeric(24,10) not null check (tp2_price > 0),
  tp3_price numeric(24,10) not null check (tp3_price > 0),
  provenance_ref text not null check (length(provenance_ref) between 1 and 512),
  remaining_quantity numeric(30,12) not null check (remaining_quantity >= 0),
  status text not null check (status in ('OPEN','CLOSED_TP','CLOSED_SL')),
  plan jsonb not null check (jsonb_typeof(plan) = 'object'),
  created_at timestamptz not null default now()
);

create table nexus.paper_mvp_exit_events (
  event_id text primary key,
  plan_id text not null references nexus.paper_mvp_plans(plan_id) on delete restrict,
  idempotency_key text not null unique,
  stage text not null check (stage in ('TP1','TP2','TP3','SL')),
  mark_price numeric(24,10) not null check (mark_price > 0),
  execution_price numeric(24,10) not null check (execution_price > 0),
  quantity numeric(30,12) not null check (quantity > 0),
  fee_usd numeric(24,8) not null check (fee_usd >= 0),
  slippage_usd numeric(24,8) not null check (slippage_usd >= 0),
  gross_pnl_usd numeric(24,8) not null,
  net_pnl_usd numeric(24,8) not null,
  provenance_ref text not null check (length(provenance_ref) between 1 and 512),
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['paper_mvp_accounts','paper_mvp_plans','paper_mvp_exit_events'] loop
    execute format('alter table nexus.%I enable row level security', t);
    execute format('alter table nexus.%I force row level security', t);
    execute format('revoke all on table nexus.%I from public,anon,authenticated,service_role', t);
  end loop;
end $$;

create or replace function nexus.reject_paper_mvp_history_mutation()
returns trigger language plpgsql set search_path = pg_catalog
as $function$
begin
  raise exception 'paper_mvp_history_is_append_only';
end
$function$;
revoke all on function nexus.reject_paper_mvp_history_mutation() from public,anon,authenticated,service_role;
-- Plan state transitions are only reachable through the service-role RPC
-- (RLS forced and all direct table privileges revoked); exit history is append-only.
create trigger paper_mvp_exit_events_append_only before update or delete on nexus.paper_mvp_exit_events
  for each row execute function nexus.reject_paper_mvp_history_mutation();

grant usage on schema nexus to service_role;

create or replace function nexus.nexus_paper_mvp_assert_safety()
returns jsonb language sql stable security definer set search_path = pg_catalog, nexus
as $function$
  select jsonb_build_object(
    'starting_cash_usd', starting_cash_usd, 'account_id', account_id,
    'paper_only', paper_only, 'live_trading', live_trading,
    'execute_trade', execute_trade, 'withdraw', withdraw,
    'autonomy_stage', autonomy_stage, 'daily_budget_usd', daily_budget_usd)
  from nexus.paper_mvp_accounts where id = true
$function$;
revoke all on function nexus.nexus_paper_mvp_assert_safety() from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_assert_safety() to service_role;

create or replace function nexus.nexus_paper_mvp_open_plan(
  p_task_id uuid, p_worker text, p_fencing_token bigint, p_plan jsonb
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_account nexus.paper_mvp_accounts%rowtype;
  v_task nexus.tasks%rowtype;
  v_agent nexus.agents%rowtype;
  v_controls nexus.runtime_controls%rowtype;
  v_side text;
  v_entry numeric;
  v_sl numeric;
  v_tp1 numeric;
  v_tp2 numeric;
  v_tp3 numeric;
  v_qty numeric;
  v_notional numeric;
  v_risk numeric;
begin
  if p_task_id is null or p_worker is null or length(trim(p_worker)) not between 1 and 128
     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'paper_mvp_task_lease_input_invalid';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id for update;
  if not found or v_task.task_type <> 'paper.cycle' or v_task.status <> 'running'
     or v_task.lease_owner <> p_worker or v_task.fencing_token <> p_fencing_token
     or v_task.lease_expires_at is null or v_task.lease_expires_at <= clock_timestamp()
     or (v_task.deadline_at is not null and v_task.deadline_at <= clock_timestamp())
     or v_task.autonomy_stage <> 'propose' or v_task.assigned_agent_id is null then
    raise exception 'paper_mvp_task_lease_or_contract_invalid';
  end if;
  select * into v_agent from nexus.agents where id=v_task.assigned_agent_id;
  if not found or v_agent.status <> 'approved' or v_agent.division_code <> '04'
     or v_agent.capability_manifest->>'paper_trade' <> 'true'
     or v_agent.capability_manifest->>'execute_trade' <> 'false'
     or v_agent.capability_manifest->>'withdraw' <> 'false'
     or coalesce(v_agent.capability_manifest->>'read_private_account','false') <> 'false' then
    raise exception 'paper_mvp_agent_capability_denied';
  end if;
  select * into v_controls from nexus.runtime_controls where id=true for share;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.autonomy_stage <> 1 or v_controls.max_concurrency <> 1
     or v_controls.daily_budget_usd <> 0 then
    raise exception 'paper_mvp_runtime_controls_denied';
  end if;
  select * into v_account from nexus.paper_mvp_accounts where id = true;
  if not found then raise exception 'paper_mvp_account_missing'; end if;
  if not v_account.paper_only or v_account.live_trading or v_account.execute_trade
     or v_account.withdraw or v_account.autonomy_stage <> 1
     or v_account.daily_budget_usd <> 0 then
    raise exception 'paper_mvp_safety_flags_violated';
  end if;
  v_side := p_plan->>'side';
  v_entry := (p_plan->>'entry_price')::numeric;
  v_sl := (p_plan->>'stop_loss_price')::numeric;
  v_tp1 := (p_plan->>'tp1_price')::numeric;
  v_tp2 := (p_plan->>'tp2_price')::numeric;
  v_tp3 := (p_plan->>'tp3_price')::numeric;
  v_qty := (p_plan->>'entry_quantity')::numeric;
  v_notional := (p_plan->>'notional_usd')::numeric;
  if v_side not in ('LONG','SHORT') then raise exception 'paper_mvp_side_invalid'; end if;
  if least(v_entry,v_sl,v_tp1,v_tp2,v_tp3,v_qty,v_notional) <= 0 then
    raise exception 'paper_mvp_plan_values_invalid';
  end if;
  if v_side = 'LONG' then
    if not (v_sl < v_entry and v_entry < v_tp1 and v_tp1 < v_tp2 and v_tp2 < v_tp3) then
      raise exception 'paper_mvp_levels_invalid';
    end if;
  else
    if not (v_sl > v_entry and v_entry > v_tp1 and v_tp1 > v_tp2 and v_tp2 > v_tp3) then
      raise exception 'paper_mvp_levels_invalid';
    end if;
  end if;
  if v_notional > v_account.starting_cash_usd * v_account.max_exposure + 1e-8 then
    raise exception 'paper_mvp_notional_cap_exceeded';
  end if;
  -- Conservative stop risk: gross distance plus adverse entry/exit fees and slippage.
  -- Keep in parity with src/paper/decision-sizing.mts.
  v_risk := abs(v_entry - v_sl) * v_qty
    + (v_entry + v_sl) * v_qty
      * (v_account.fee_bps + v_account.slippage_bps) / 10000;
  if v_risk > v_account.starting_cash_usd * 0.01 + 1e-8 then
    raise exception 'paper_mvp_risk_limit_exceeded';
  end if;
  insert into nexus.paper_mvp_plans (
    plan_id, task_id, symbol, side, entry_price, entry_quantity, notional_usd,
    stop_loss_price, tp1_price, tp2_price, tp3_price, provenance_ref,
    remaining_quantity, status, plan
  ) values (
    p_plan->>'id', p_task_id, p_plan->>'symbol', v_side, v_entry, v_qty, v_notional,
    v_sl, v_tp1, v_tp2, v_tp3, p_plan->>'provenance_ref', v_qty, 'OPEN', p_plan
  );
  return jsonb_build_object('status','opened','plan_id',p_plan->>'id');
end
$function$;
revoke all on function nexus.nexus_paper_mvp_open_plan(uuid,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_open_plan(uuid,text,bigint,jsonb) to service_role;

create or replace function nexus.nexus_paper_mvp_record_exit(
  p_plan_id text, p_event jsonb
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_plan nexus.paper_mvp_plans%rowtype;
  v_account nexus.paper_mvp_accounts%rowtype;
  v_stage text;
  v_idem text;
  v_event_id text;
  v_mark numeric;
  v_execution numeric;
  v_qty numeric;
  v_fee numeric;
  v_slippage numeric;
  v_gross numeric;
  v_net numeric;
  v_new_remaining numeric;
  v_new_status text;
  v_expected_qty numeric;
  v_sign numeric;
  v_slippage_rate numeric;
begin
  if p_event is null or jsonb_typeof(p_event) <> 'object' then
    raise exception 'paper_mvp_exit_event_invalid';
  end if;
  select * into v_plan from nexus.paper_mvp_plans where plan_id = p_plan_id for update;
  if not found then raise exception 'paper_mvp_plan_missing'; end if;

  v_idem := p_event->>'idempotency_key';
  v_event_id := p_event->>'event_id';
  -- Idempotency is checked before the closed-state gate so a replay of the
  -- final TP3/SL event is always a harmless duplicate.
  if v_idem is null or length(v_idem) not between 1 and 256
     or v_event_id is null or length(v_event_id) not between 1 and 128 then
    raise exception 'paper_mvp_exit_identity_invalid';
  end if;
  if exists(select 1 from nexus.paper_mvp_exit_events where idempotency_key = v_idem) then
    if exists(select 1 from nexus.paper_mvp_exit_events
      where idempotency_key = v_idem and plan_id = p_plan_id and event_id = v_event_id) then
      return jsonb_build_object('status','duplicate','idempotency_key',v_idem);
    end if;
    raise exception 'paper_mvp_idempotency_conflict';
  end if;
  if v_plan.status <> 'OPEN' then raise exception 'paper_mvp_plan_closed'; end if;

  select * into v_account from nexus.paper_mvp_accounts where id = true;
  if not found or not v_account.paper_only or v_account.live_trading or v_account.execute_trade
     or v_account.withdraw or v_account.autonomy_stage <> 1 or v_account.daily_budget_usd <> 0 then
    raise exception 'paper_mvp_safety_flags_violated';
  end if;

  v_stage := p_event->>'stage';
  v_mark := (p_event->>'mark_price')::numeric;
  if v_stage not in ('TP1','TP2','TP3','SL') or v_mark is null or v_mark <= 0 then
    raise exception 'paper_mvp_exit_invalid';
  end if;
  if coalesce(p_event->>'provenance_ref','') <> v_plan.provenance_ref then
    raise exception 'paper_mvp_exit_provenance_mismatch';
  end if;

  if v_stage = 'TP1' and exists(select 1 from nexus.paper_mvp_exit_events where plan_id=p_plan_id and stage='TP1') then
    raise exception 'paper_mvp_stage_duplicate';
  end if;
  if v_stage = 'TP2' and not exists(select 1 from nexus.paper_mvp_exit_events where plan_id=p_plan_id and stage='TP1') then
    raise exception 'paper_mvp_tp_stage_out_of_order';
  end if;
  if v_stage = 'TP3' and not (
    exists(select 1 from nexus.paper_mvp_exit_events where plan_id=p_plan_id and stage='TP1')
    and exists(select 1 from nexus.paper_mvp_exit_events where plan_id=p_plan_id and stage='TP2')
  ) then raise exception 'paper_mvp_tp_stage_out_of_order'; end if;
  if v_stage in ('TP1','TP2','TP3') and exists(
    select 1 from nexus.paper_mvp_exit_events where plan_id=p_plan_id and stage=v_stage
  ) then raise exception 'paper_mvp_stage_duplicate'; end if;

  v_sign := case when v_plan.side='LONG' then 1 else -1 end;
  if v_stage = 'TP1' then
    if (v_plan.side='LONG' and v_mark < v_plan.tp1_price)
      or (v_plan.side='SHORT' and v_mark > v_plan.tp1_price) then
      raise exception 'paper_mvp_tp_target_not_crossed';
    end if;
    v_expected_qty := round(v_plan.entry_quantity * 0.30, 12);
  elsif v_stage = 'TP2' then
    if (v_plan.side='LONG' and v_mark < v_plan.tp2_price)
      or (v_plan.side='SHORT' and v_mark > v_plan.tp2_price) then
      raise exception 'paper_mvp_tp_target_not_crossed';
    end if;
    v_expected_qty := round(v_plan.entry_quantity * 0.30, 12);
  elsif v_stage = 'TP3' then
    if (v_plan.side='LONG' and v_mark < v_plan.tp3_price)
      or (v_plan.side='SHORT' and v_mark > v_plan.tp3_price) then
      raise exception 'paper_mvp_tp_target_not_crossed';
    end if;
    v_expected_qty := v_plan.remaining_quantity;
  else
    if (v_plan.side='LONG' and v_mark > v_plan.stop_loss_price)
      or (v_plan.side='SHORT' and v_mark < v_plan.stop_loss_price) then
      raise exception 'paper_mvp_stop_not_crossed';
    end if;
    v_expected_qty := v_plan.remaining_quantity;
  end if;
  if v_expected_qty <= 0 or abs(v_expected_qty-v_plan.remaining_quantity) > v_plan.remaining_quantity
    or (v_stage <> 'TP3' and v_stage <> 'SL' and v_expected_qty > v_plan.remaining_quantity + 1e-9) then
    raise exception 'paper_mvp_exit_quantity_invalid';
  end if;

  v_slippage_rate := v_account.slippage_bps / 10000;
  v_execution := case when v_plan.side='LONG'
    then v_mark * (1-v_slippage_rate) else v_mark * (1+v_slippage_rate) end;
  v_execution := round(v_execution, 10);
  v_fee := round(v_execution * v_expected_qty * v_account.fee_bps / 10000, 8);
  v_slippage := round(abs(v_execution-v_mark) * v_expected_qty, 8);
  v_gross := round((v_execution-v_plan.entry_price) * v_expected_qty * v_sign, 8);
  v_net := round(v_gross-v_fee, 8);
  v_new_remaining := round(v_plan.remaining_quantity-v_expected_qty, 12);
  if v_new_remaining <= 1e-9 then
    v_new_remaining := 0;
    v_new_status := case when v_stage='SL' then 'CLOSED_SL' else 'CLOSED_TP' end;
  else
    v_new_status := 'OPEN';
  end if;

  insert into nexus.paper_mvp_exit_events (
    event_id, plan_id, idempotency_key, stage, mark_price, execution_price, quantity,
    fee_usd, slippage_usd, gross_pnl_usd, net_pnl_usd, provenance_ref, event
  ) values (
    v_event_id, p_plan_id, v_idem, v_stage, v_mark, v_execution, v_expected_qty,
    v_fee, v_slippage, v_gross, v_net, v_plan.provenance_ref,
    p_event || jsonb_build_object(
      'execution_price',v_execution,'quantity',v_expected_qty,'fee_usd',v_fee,
      'slippage_usd',v_slippage,'gross_pnl_usd',v_gross,'net_pnl_usd',v_net
    )
  );
  update nexus.paper_mvp_plans set remaining_quantity=v_new_remaining,status=v_new_status
    where plan_id=p_plan_id;
  return jsonb_build_object('status','recorded','stage',v_stage,
    'remaining_quantity',v_new_remaining,'plan_status',v_new_status,
    'execution_price',v_execution,'fee_usd',v_fee,'slippage_usd',v_slippage,
    'gross_pnl_usd',v_gross,'net_pnl_usd',v_net);
end
$function$;
revoke all on function nexus.nexus_paper_mvp_record_exit(text,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_record_exit(text,jsonb) to service_role;

create or replace function nexus.nexus_paper_mvp_state(p_plan_id text)
returns jsonb language sql stable security definer set search_path = pg_catalog, nexus
as $function$
  select jsonb_build_object(
    'plan', to_jsonb(p),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at) from nexus.paper_mvp_exit_events e where e.plan_id = p.plan_id), '[]'::jsonb),
    'safety', nexus.nexus_paper_mvp_assert_safety())
  from nexus.paper_mvp_plans p where p.plan_id = p_plan_id
$function$;
revoke all on function nexus.nexus_paper_mvp_state(text) from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_state(text) to service_role;

commit;
