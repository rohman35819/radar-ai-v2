-- Atomic, private Supabase ledger for proposal-only Paper Trading.
-- No exchange client, credentials, private account access, live order or withdrawal path.
begin;

create table nexus.paper_accounts (
  id boolean primary key default true check (id = true),
  starting_cash_usd numeric(24,8) not null check (starting_cash_usd > 0),
  equity_usd numeric(24,8) not null check (equity_usd > 0),
  state jsonb not null check (jsonb_typeof(state) = 'object'
    and state->>'paperOnly' = 'true' and state->>'liveTrading' = 'false'),
  revision bigint not null default 0 check (revision >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table nexus.paper_intents (
  task_id uuid primary key references nexus.tasks(id) on delete restrict,
  idempotency_key text not null unique,
  intent_id text not null unique,
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  side text not null check (side in ('ENTRY_LONG','ENTRY_SHORT','EXIT')),
  quantity numeric(30,12) not null check (quantity > 0),
  reference_price numeric(24,10) not null check (reference_price > 0),
  provenance_ref text not null check (length(provenance_ref) between 1 and 512),
  intent jsonb not null check (jsonb_typeof(intent) = 'object'),
  created_at timestamptz not null default now()
);

create table nexus.paper_orders (
  task_id uuid primary key references nexus.tasks(id) on delete restrict,
  client_order_id text not null unique,
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  side text not null check (side in ('ENTRY_LONG','ENTRY_SHORT','EXIT')),
  quantity numeric(30,12) not null check (quantity > 0),
  order_status text not null check (order_status = 'SIMULATED_FILLED'),
  order_payload jsonb not null check (jsonb_typeof(order_payload) = 'object'),
  created_at timestamptz not null default now()
);

create table nexus.paper_positions (
  position_id text primary key,
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  timeframe text not null,
  side text not null check (side in ('LONG','SHORT')),
  entry_price numeric(24,10) not null check (entry_price > 0),
  margin_usd numeric(24,8) not null check (margin_usd > 0),
  notional_usd numeric(24,8) not null check (notional_usd > 0),
  quantity numeric(30,12) not null check (quantity > 0),
  take_profit_price numeric(24,10) not null check (take_profit_price > 0),
  stop_loss_price numeric(24,10) not null check (stop_loss_price > 0),
  opened_at timestamptz not null,
  score numeric(12,8) not null,
  kelly_fraction numeric(12,8) not null check (kelly_fraction between 0 and 1),
  margin_mode text not null check (margin_mode = 'ISOLATED'),
  payload jsonb not null check (jsonb_typeof(payload) = 'object')
);

create table nexus.paper_fills (
  task_id uuid primary key references nexus.tasks(id) on delete restrict,
  fill_id text not null unique,
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  side text not null check (side in ('ENTRY_LONG','ENTRY_SHORT','EXIT')),
  quantity numeric(30,12) not null check (quantity > 0),
  reference_price numeric(24,10) not null check (reference_price > 0),
  execution_price numeric(24,10) not null check (execution_price > 0),
  fee_usd numeric(24,8) not null check (fee_usd >= 0),
  slippage_usd numeric(24,8) not null check (slippage_usd >= 0),
  realised_pnl_usd numeric(24,8) not null default 0,
  provenance_ref text not null check (length(provenance_ref) between 1 and 512),
  fill jsonb not null check (jsonb_typeof(fill) = 'object'),
  created_at timestamptz not null default now()
);

create table nexus.paper_ledger (
  id bigint generated always as identity primary key,
  task_id uuid not null unique references nexus.tasks(id) on delete restrict,
  event_type text not null check (event_type = 'paper.cycle.committed'),
  amount_usd numeric(24,8) not null,
  equity_after_usd numeric(24,8) not null check (equity_after_usd > 0),
  account_revision bigint not null check (account_revision > 0),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['paper_accounts','paper_intents','paper_orders','paper_positions','paper_fills','paper_ledger'] loop
    execute format('alter table nexus.%I enable row level security', t);
    execute format('alter table nexus.%I force row level security', t);
    execute format('revoke all on table nexus.%I from public,anon,authenticated,service_role', t);
  end loop;
end $$;

-- Intent/order/fill/ledger history is append-only even for privileged worker paths.
create or replace function nexus.reject_paper_history_mutation()
returns trigger language plpgsql set search_path = pg_catalog
as $function$
begin
  raise exception 'paper_history_is_append_only';
end
$function$;
revoke all on function nexus.reject_paper_history_mutation() from public,anon,authenticated,service_role;
create trigger paper_intents_append_only before update or delete on nexus.paper_intents
  for each row execute function nexus.reject_paper_history_mutation();
create trigger paper_orders_append_only before update or delete on nexus.paper_orders
  for each row execute function nexus.reject_paper_history_mutation();
create trigger paper_fills_append_only before update or delete on nexus.paper_fills
  for each row execute function nexus.reject_paper_history_mutation();
create trigger paper_ledger_append_only before update or delete on nexus.paper_ledger
  for each row execute function nexus.reject_paper_history_mutation();

grant usage on schema nexus to service_role;

create or replace function nexus.nexus_commit_paper_cycle(
  p_task_id uuid, p_worker text, p_fencing_token bigint,
  p_intent jsonb, p_fill jsonb, p_state jsonb
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_task nexus.tasks%rowtype; v_controls nexus.runtime_controls%rowtype;
  v_agent nexus.agents%rowtype; v_signal jsonb; v_source nexus.tasks%rowtype;
  v_existing nexus.paper_intents%rowtype; v_existing_fill nexus.paper_fills%rowtype;
  v_starting_cash numeric(24,8) := 10000; v_equity numeric(24,8); v_prior_equity numeric(24,8); v_revision bigint;
  v_fee_bps numeric; v_slippage_bps numeric; v_reference numeric; v_quantity numeric;
  v_execution numeric; v_fee numeric; v_slippage numeric; v_side text; v_symbol text;
  v_provenance text; v_position jsonb; v_trade jsonb; v_position_side text; v_margin numeric;
  v_leverage numeric; v_notional numeric; v_entry_execution numeric; v_expected_gross numeric;
  v_prior_state jsonb; v_prior_realised numeric; v_output text;
begin
  if p_task_id is null or p_worker is null or length(trim(p_worker)) not between 1 and 128
     or p_fencing_token is null or p_fencing_token < 1
     or jsonb_typeof(p_intent) is distinct from 'object'
     or jsonb_typeof(p_fill) is distinct from 'object'
     or jsonb_typeof(p_state) is distinct from 'object' then
    raise exception 'paper_cycle_invalid_arguments';
  end if;

  -- Atomic replay: never treat an intent-only record as a completed effect.
  select * into v_existing from nexus.paper_intents where task_id = p_task_id;
  if found then
    select * into v_existing_fill from nexus.paper_fills where task_id = p_task_id;
    if not found or not exists(select 1 from nexus.paper_orders where task_id = p_task_id)
       or not exists(select 1 from nexus.paper_ledger where task_id = p_task_id)
       or not exists(select 1 from nexus.paper_accounts where id = true) then
      raise exception 'paper_cycle_partial_effect_detected';
    end if;
    if v_existing.intent <> p_intent or v_existing_fill.fill <> p_fill then
      raise exception 'paper_cycle_idempotency_conflict';
    end if;
    return jsonb_build_object('status','replayed','task_id',p_task_id);
  end if;

  select * into v_controls from nexus.runtime_controls where id = true for update;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric
     or v_controls.max_concurrency <> 1 or v_controls.autonomy_stage <> 1 then
    raise exception 'paper_cycle_runtime_controls_denied';
  end if;

  select * into v_task from nexus.tasks
   where id = p_task_id and task_type = 'paper.cycle' and autonomy_stage = 'propose'
     and status = 'running' and lease_owner = p_worker and fencing_token = p_fencing_token
     and lease_expires_at > clock_timestamp()
     and (deadline_at is null or deadline_at > clock_timestamp())
   for update;
  if not found then raise exception 'paper_cycle_lease_or_fence_invalid'; end if;

  select * into v_agent from nexus.agents
   where id = v_task.assigned_agent_id and division_code = '04' and status = 'approved'
     and capability_manifest->>'paper_trade' = 'true'
     and capability_manifest->>'execute_trade' = 'false'
     and capability_manifest->>'withdraw' = 'false';
  if not found then raise exception 'paper_cycle_agent_capability_denied'; end if;

  begin
    if (v_task.input_ref::jsonb)->>'schema_version' is distinct from 'paper-cycle.v1' then
      raise exception 'paper_cycle_contract_version_invalid';
    end if;
    v_signal := (v_task.input_ref::jsonb)->'signal';
  exception when others then raise exception 'paper_cycle_task_input_invalid'; end;
  if jsonb_typeof(v_signal) is distinct from 'object'
     or v_signal->>'task_id' is distinct from p_task_id::text
     or v_signal->>'valid' is distinct from 'true'
     or v_signal->>'direction' is null
     or (v_signal->>'direction' not in ('LONG','SHORT','NEUTRAL'))
     or v_signal->>'as_of' is null
     or (v_signal->>'as_of')::timestamptz > clock_timestamp()
     or (v_signal->>'as_of')::timestamptz < clock_timestamp() - interval '90 seconds' then
    raise exception 'paper_cycle_signal_invalid_or_stale';
  end if;
  if coalesce(v_signal->>'source_task_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'paper_cycle_source_provenance_missing';
  end if;
  select * into v_source from nexus.tasks
   where id = (v_signal->>'source_task_id')::uuid and task_type = 'quant.analyze'
     and status = 'succeeded' and output_ref like 'quant.analyze:%';
  if not found then raise exception 'paper_cycle_source_task_unverified'; end if;
  if v_source.assigned_agent_id is distinct from v_task.assigned_agent_id
     or (v_source.input_ref::jsonb->>'symbol') is distinct from (v_signal->>'symbol')
     or v_signal->>'provenance_ref' is distinct from v_signal->>'source_task_id' then
    raise exception 'paper_cycle_source_provenance_mismatch';
  end if;

  v_symbol := v_signal->>'symbol'; v_provenance := v_signal->>'source_task_id';
  v_reference := (v_signal->>'reference_price')::numeric;
  v_quantity := (p_intent->>'quantity')::numeric;
  v_side := p_intent->>'side';
  v_fee_bps := coalesce((v_task.input_ref::jsonb->'execution'->>'fee_bps')::numeric,4);
  v_slippage_bps := coalesce((v_task.input_ref::jsonb->'execution'->>'slippage_bps')::numeric,1);
  if coalesce(v_symbol,'') !~ '^[A-Z0-9]{5,20}$' or v_reference is null or v_reference <= 0
     or v_quantity is null or v_quantity <= 0 or v_fee_bps < 0 or v_fee_bps > 10
     or v_slippage_bps < 0 or v_slippage_bps > 10
     or (v_signal->>'compositeAlphaScore') is null
     or (v_signal->>'compositeAlphaScore')::numeric not between -1 and 1
     or v_side not in ('ENTRY_LONG','ENTRY_SHORT','EXIT')
     or (v_side = 'ENTRY_LONG' and v_signal->>'direction' <> 'LONG')
     or (v_side = 'ENTRY_SHORT' and v_signal->>'direction' <> 'SHORT') then
    raise exception 'paper_cycle_numeric_bounds_invalid';
  end if;

  if p_intent->>'idempotency_key' is distinct from (p_task_id::text || ':paper-cycle')
     or p_intent->>'intent_id' is distinct from p_task_id::text
     or p_intent->>'symbol' is distinct from v_symbol
     or p_intent->>'side' is distinct from v_side
     or (p_intent->>'reference_price')::numeric is distinct from v_reference
     or p_intent->>'provenance_ref' is distinct from v_provenance
     or p_fill->>'fill_id' is distinct from (p_task_id::text || ':paper-fill')
     or p_fill->>'intent_id' is distinct from p_task_id::text
     or p_fill->>'symbol' is distinct from v_symbol or p_fill->>'side' is distinct from v_side
     or (p_fill->>'quantity')::numeric is distinct from v_quantity
     or (p_fill->>'reference_price')::numeric is distinct from v_reference
     or p_fill->>'provenance_ref' is distinct from v_provenance
     or p_fill->>'realized_pnl_usd' is null
     or p_intent->>'status' is distinct from 'recorded'
     or p_state->>'paperOnly' is distinct from 'true'
     or p_state->>'liveTrading' is distinct from 'false'
     or p_state->>'realisedPnlUsd' is null
     or jsonb_typeof(p_state->'openPositions') is distinct from 'array' then
    raise exception 'paper_cycle_payload_not_bound_to_task';
  end if;

  if not exists(select 1 from nexus.paper_accounts where id = true) then
    insert into nexus.paper_accounts(id,starting_cash_usd,equity_usd,state,revision)
    values(true,v_starting_cash,v_starting_cash,p_state,0);
  end if;
  select starting_cash_usd,equity_usd,state into v_starting_cash,v_prior_equity,v_prior_state
    from nexus.paper_accounts where id = true for update;
  v_prior_realised := coalesce((v_prior_state->>'realisedPnlUsd')::numeric,0);
  if v_side = 'EXIT' then
    select payload into v_position from nexus.paper_positions
     where position_id = p_fill->>'position_id' and symbol = v_symbol for update;
    if not found then raise exception 'paper_cycle_exit_position_missing'; end if;
    v_position_side := v_position->>'side';
    v_quantity := (v_position->>'quantity')::numeric;
    v_margin := (v_position->>'marginUsd')::numeric;
    v_leverage := (v_position->>'leverage')::numeric;
    v_notional := (v_position->>'notionalUsd')::numeric;
    v_entry_execution := (v_position->>'entryPrice')::numeric;
    select value into v_trade from jsonb_array_elements(p_state->'log')
     where value->>'id' = p_fill->>'position_id';
    if not found then raise exception 'paper_cycle_exit_trade_log_missing'; end if;
    if exists(select 1 from jsonb_array_elements(p_state->'openPositions') x
      where x->>'id' = p_fill->>'position_id') then
      raise exception 'paper_cycle_exit_position_still_open';
    end if;
  else
    select value into v_position from jsonb_array_elements(p_state->'openPositions')
     where value->>'id' = p_fill->>'position_id' and value->>'symbol' = v_symbol;
    if not found then raise exception 'paper_cycle_entry_position_missing'; end if;
    v_position_side := v_position->>'side';
    v_quantity := (v_position->>'quantity')::numeric;
    v_margin := (v_position->>'marginUsd')::numeric;
    v_leverage := (v_position->>'leverage')::numeric;
    v_notional := (v_position->>'notionalUsd')::numeric;
    v_entry_execution := (v_position->>'entryPrice')::numeric;
    if (v_side = 'ENTRY_LONG' and v_position_side <> 'LONG')
       or (v_side = 'ENTRY_SHORT' and v_position_side <> 'SHORT') then
      raise exception 'paper_cycle_entry_direction_mismatch';
    end if;
  end if;

  if (p_intent->>'quantity')::numeric is distinct from v_quantity
     or (p_fill->>'quantity')::numeric is distinct from v_quantity
     or (p_fill->>'margin_usd')::numeric is distinct from v_margin
     or (p_fill->>'leverage')::numeric is distinct from v_leverage
     or (p_fill->>'notional_usd')::numeric is distinct from v_notional
     or v_margin is null or v_margin <= 0 or v_leverage is null or v_leverage <= 0 or v_leverage > 10
     or v_notional is null or abs(v_notional - v_margin * v_leverage) > 0.00000001
     or v_entry_execution is null or v_entry_execution <= 0
     or abs(v_notional - v_quantity * v_entry_execution) > 0.00000001 then
    raise exception 'paper_cycle_position_sizing_mismatch';
  end if;
  if v_side <> 'EXIT' and v_notional > v_starting_cash * 0.10 + 0.00000001 then
    raise exception 'paper_cycle_exposure_limit_exceeded';
  end if;

  v_execution := round(case
    when v_side = 'ENTRY_LONG' then v_reference * (1 + v_slippage_bps / 10000)
    when v_side = 'ENTRY_SHORT' then v_reference * (1 - v_slippage_bps / 10000)
    when v_position_side = 'LONG' then v_reference * (1 - v_slippage_bps / 10000)
    else v_reference * (1 + v_slippage_bps / 10000)
  end,10);
  v_fee := round(v_execution * v_quantity * v_fee_bps / 10000,8);
  v_slippage := round(abs(v_execution - v_reference) * v_quantity,8);
  if (p_fill->>'execution_price')::numeric is distinct from v_execution
     or (p_fill->>'fee_usd')::numeric is distinct from v_fee
     or (p_fill->>'slippage_usd')::numeric is distinct from v_slippage then
    raise exception 'paper_cycle_cost_model_mismatch';
  end if;
  if v_side = 'EXIT' then
    v_expected_gross := case when v_position_side = 'LONG'
      then (v_execution - v_entry_execution) * v_quantity
      else (v_entry_execution - v_execution) * v_quantity end;
    if abs(coalesce((p_fill->>'realized_pnl_usd')::numeric,0) - v_expected_gross) > 0.00000001
       or (v_trade->>'entryPrice')::numeric is distinct from v_entry_execution
       or (v_trade->>'quantity')::numeric is distinct from v_quantity
       or (v_trade->>'marginUsd')::numeric is distinct from v_margin
       or (v_trade->>'leverage')::numeric is distinct from v_leverage
       or (v_trade->>'notionalUsd')::numeric is distinct from v_notional
       or (v_trade->>'referenceExitPrice')::numeric is distinct from v_reference
       or (v_trade->>'exitPrice')::numeric is distinct from v_execution
       or (v_trade->>'grossPnlUsd')::numeric is distinct from v_expected_gross
       or (v_trade->>'entryFeeUsd')::numeric is distinct from coalesce((v_position->>'entryFeeUsd')::numeric,0)
       or (v_trade->>'entrySlippageUsd')::numeric is distinct from coalesce((v_position->>'entrySlippageUsd')::numeric,0)
       or (v_trade->>'exitFeeUsd')::numeric is distinct from v_fee
       or (v_trade->>'exitSlippageUsd')::numeric is distinct from v_slippage
       or abs((v_trade->>'feeUsd')::numeric
         - (coalesce((v_position->>'entryFeeUsd')::numeric,0) + v_fee)) > 0.00000001
       or abs((v_trade->>'slippageUsd')::numeric
         - (coalesce((v_position->>'entrySlippageUsd')::numeric,0) + v_slippage)) > 0.00000001
       or abs((v_trade->>'pnlUsd')::numeric
         - (v_expected_gross - coalesce((v_position->>'entryFeeUsd')::numeric,0) - v_fee)) > 0.00000001
       or abs(coalesce((p_state->>'realisedPnlUsd')::numeric,0) - v_prior_realised
         - (v_expected_gross - coalesce((v_position->>'entryFeeUsd')::numeric,0) - v_fee)) > 0.00000001 then
      raise exception 'paper_cycle_realized_pnl_mismatch';
    end if;
  elsif coalesce((p_fill->>'realized_pnl_usd')::numeric,0) <> 0
     or abs(coalesce((p_state->>'realisedPnlUsd')::numeric,0) - v_prior_realised) > 0.00000001 then
    raise exception 'paper_cycle_entry_pnl_mismatch';
  end if;
  v_equity := (p_state->>'equityUsd')::numeric;
  if v_equity is null or v_equity <= 0 then raise exception 'paper_cycle_equity_invalid'; end if;

  insert into nexus.paper_intents(task_id,idempotency_key,intent_id,symbol,side,quantity,reference_price,provenance_ref,intent)
  values(p_task_id,p_task_id::text || ':paper-cycle',p_task_id::text,v_symbol,v_side,v_quantity,v_reference,v_provenance,p_intent);
  insert into nexus.paper_orders(task_id,client_order_id,symbol,side,quantity,order_status,order_payload)
  values(p_task_id,p_task_id::text || ':paper-order',v_symbol,v_side,v_quantity,'SIMULATED_FILLED',p_intent);
  insert into nexus.paper_fills(task_id,fill_id,symbol,side,quantity,reference_price,execution_price,fee_usd,slippage_usd,realised_pnl_usd,provenance_ref,fill)
  values(p_task_id,p_task_id::text || ':paper-fill',v_symbol,v_side,v_quantity,v_reference,v_execution,v_fee,v_slippage,
    coalesce((p_fill->>'realized_pnl_usd')::numeric,0),v_provenance,p_fill);

  delete from nexus.paper_positions;
  for v_position in select value from jsonb_array_elements(p_state->'openPositions') loop
    insert into nexus.paper_positions(position_id,symbol,timeframe,side,entry_price,margin_usd,notional_usd,
      quantity,take_profit_price,stop_loss_price,opened_at,score,kelly_fraction,margin_mode,payload)
    values(v_position->>'id',v_position->>'symbol',v_position->>'timeframe',v_position->>'side',
      (v_position->>'entryPrice')::numeric,(v_position->>'marginUsd')::numeric,(v_position->>'notionalUsd')::numeric,
      (v_position->>'quantity')::numeric,(v_position->>'takeProfitPrice')::numeric,(v_position->>'stopLossPrice')::numeric,
      to_timestamp((v_position->>'openedAt')::numeric / 1000),(v_position->>'score')::numeric,
      (v_position->>'kellyFraction')::numeric,v_position->>'marginMode',v_position);
  end loop;

  update nexus.paper_accounts set state = p_state,equity_usd = v_equity,
    revision = revision + 1,updated_at = clock_timestamp()
   where id = true returning revision into v_revision;
  insert into nexus.paper_ledger(task_id,event_type,amount_usd,equity_after_usd,account_revision,metadata)
  values(p_task_id,'paper.cycle.committed',v_equity-v_prior_equity,v_equity,v_revision,
    jsonb_build_object('symbol',v_symbol,'side',v_side,'source_task_id',v_provenance,
      'fee_usd',v_fee,'slippage_usd',v_slippage));

  v_output := 'paper.cycle:' || p_task_id::text || ':revision:' || v_revision::text;
  update nexus.tasks set status = 'succeeded',output_ref = v_output,lease_owner = null,
    lease_expires_at = null,updated_at = clock_timestamp()
   where id = p_task_id and lease_owner = p_worker and fencing_token = p_fencing_token
     and status = 'running' and lease_expires_at > clock_timestamp();
  if not found then raise exception 'paper_cycle_finalize_fence_lost'; end if;
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'paper.cycle.committed','task',p_task_id::text,'success',
    p_task_id::text,jsonb_build_object('revision',v_revision,'symbol',v_symbol,'side',v_side,
      'fee_usd',v_fee,'slippage_usd',v_slippage,'source_task_id',v_provenance));
  return jsonb_build_object('status','completed','task_id',p_task_id,'revision',v_revision,
    'equity_usd',v_equity,'fee_usd',v_fee,'slippage_usd',v_slippage);
end
$function$;

revoke all on function nexus.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) to service_role;

-- PostgREST exposes public by default. This invoker-only wrapper keeps
-- the privileged implementation private while allowing the service-role worker
-- to call it through the standard Supabase RPC endpoint.
create or replace function public.nexus_commit_paper_cycle(
  p_task_id uuid, p_worker text, p_fencing_token bigint,
  p_intent jsonb, p_fill jsonb, p_state jsonb
) returns jsonb
language sql security invoker
set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_commit_paper_cycle(p_task_id,p_worker,p_fencing_token,p_intent,p_fill,p_state);
$function$;
revoke all on function public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) to service_role;

-- Worker-only read path for restart-safe engine hydration. The account tables remain private.
create or replace function nexus.nexus_read_paper_state()
returns jsonb
language sql
security definer
set search_path = pg_catalog, nexus
as $function$
  select jsonb_build_object(
    'state', state,
    'revision', revision,
    'starting_cash_usd', starting_cash_usd,
    'equity_usd', equity_usd
  )
  from nexus.paper_accounts
  where id = true;
$function$;
revoke all on function nexus.nexus_read_paper_state() from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_read_paper_state() to service_role;

create or replace function public.nexus_read_paper_state()
returns jsonb
language sql
security invoker
set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_read_paper_state();
$function$;
revoke all on function public.nexus_read_paper_state() from public,anon,authenticated;
grant execute on function public.nexus_read_paper_state() to service_role;

-- Enqueue only from a succeeded, provenance-bearing Quant result. This RPC is
-- service-role only; the current Division 04 manifest still has paper_trade=false.
create or replace function nexus.nexus_enqueue_paper_cycle_from_quant(
  p_source_task_id uuid, p_fee_bps numeric default 4, p_slippage_bps numeric default 1
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_source nexus.tasks%rowtype;
  v_agent nexus.agents%rowtype; v_result jsonb; v_market jsonb; v_signal jsonb; v_input jsonb;
  v_task_id uuid := gen_random_uuid(); v_existing nexus.tasks%rowtype;
  v_symbol text; v_timeframe text; v_direction text; v_score numeric; v_reference numeric;
  v_as_of timestamptz; v_now_ms bigint;
begin
  if p_source_task_id is null or p_fee_bps is null or p_fee_bps < 0 or p_fee_bps > 10
     or p_slippage_bps is null or p_slippage_bps < 0 or p_slippage_bps > 10 then
    raise exception 'paper_cycle_enqueue_arguments_invalid';
  end if;
  select * into v_controls from nexus.runtime_controls where id = true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric
     or v_controls.max_concurrency <> 1 or v_controls.autonomy_stage <> 1 then
    raise exception 'paper_cycle_enqueue_runtime_controls_denied';
  end if;
  select * into v_source from nexus.tasks
   where id = p_source_task_id and task_type = 'quant.analyze' and status = 'succeeded'
     and output_ref like 'quant.analyze:%';
  if not found then raise exception 'paper_cycle_enqueue_source_not_succeeded'; end if;
  select * into v_agent from nexus.agents
   where id = v_source.assigned_agent_id and division_code = '04' and status = 'approved'
     and capability_manifest->>'paper_trade' = 'true'
     and capability_manifest->>'execute_trade' = 'false'
     and capability_manifest->>'withdraw' = 'false';
  if not found then raise exception 'paper_cycle_enqueue_agent_capability_denied'; end if;

  begin
    v_result := substring(v_source.output_ref from 15)::jsonb;
  exception when others then raise exception 'paper_cycle_enqueue_quant_output_invalid'; end;
  v_symbol := v_result->>'symbol';
  v_timeframe := v_result->>'timeframe';
  v_direction := v_result->>'direction';
  v_score := (v_result->>'composite_alpha_score')::numeric;
  v_reference := (v_result->>'reference_price')::numeric;
  v_as_of := (v_result->>'generated_at')::timestamptz;
  v_market := v_result->'market';
  v_now_ms := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  if v_result->>'signal_state' is distinct from 'SIGNAL_CONFIRMED'
     or v_direction not in ('LONG','SHORT','NEUTRAL')
     or v_score is null or v_score not between -1 and 1
     or v_reference is null or v_reference <= 0
     or v_as_of is null or v_as_of > clock_timestamp()
     or v_as_of < clock_timestamp() - interval '90 seconds'
     or v_symbol !~ '^[A-Z0-9]{5,20}$'
     or v_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or (v_source.input_ref::jsonb->>'symbol') is distinct from v_symbol
     or (v_source.input_ref::jsonb->>'timeframe') is distinct from v_timeframe
     or jsonb_typeof(v_market) is distinct from 'object'
     or v_market->>'symbol' is distinct from v_symbol
     or (v_market->>'lastPrice') is null
     or (v_market->>'lastPrice')::numeric is distinct from v_reference
     or (v_market->>'updatedAt') is null
     or (v_market->>'updatedAt')::numeric > v_now_ms
     or (v_now_ms - (v_market->>'updatedAt')::numeric) > 90000
     or (case when jsonb_typeof(v_market->'orderBook'->'bids') = 'array'
       then jsonb_array_length(v_market->'orderBook'->'bids') < 5 else true end)
     or (case when jsonb_typeof(v_market->'orderBook'->'asks') = 'array'
       then jsonb_array_length(v_market->'orderBook'->'asks') < 5 else true end)
     or (v_market->'ticker'->>'bidPrice') is null
     or (v_market->'ticker'->>'askPrice') is null
     or (v_market->'ticker'->>'bidPrice')::numeric <= 0
     or (v_market->'ticker'->>'askPrice')::numeric < (v_market->'ticker'->>'bidPrice')::numeric
     or (v_result->'diagnostics'->>'atr') is null
     or (v_result->'diagnostics'->>'atr')::numeric < 0
     or (v_result->>'risk_filter_strength') is null
     or (v_result->>'risk_filter_strength')::numeric not between 0 and 1 then
    raise exception 'paper_cycle_enqueue_signal_or_market_not_ready';
  end if;

  select * into v_existing from nexus.tasks
   where idempotency_key = 'paper-cycle:' || p_source_task_id::text;
  if found then
    return jsonb_build_object('status','existing','task_id',v_existing.id,'source_task_id',p_source_task_id);
  end if;

  v_signal := jsonb_build_object(
    'task_id',v_task_id::text,'source_task_id',p_source_task_id::text,
    'provenance_ref',p_source_task_id::text,'symbol',v_symbol,'timeframe',v_timeframe,
    'direction',v_direction,'compositeAlphaScore',v_score,'reference_price',v_reference,
    'as_of',v_as_of,'valid',true,
    'risk_filter_strength',(v_result->>'risk_filter_strength')::numeric,
    'atr',coalesce((v_result->'diagnostics'->>'atr')::numeric,0),
    'kelly_fraction',0.03
  );
  v_input := jsonb_build_object(
    'schema_version','paper-cycle.v1','signal',v_signal,'market',v_market,
    'execution',jsonb_build_object('fee_bps',p_fee_bps,'slippage_bps',p_slippage_bps)
  );
  insert into nexus.tasks(id,task_type,requested_by,assigned_agent_id,status,autonomy_stage,input_ref,
    idempotency_key,attempt_count,max_attempts,deadline_at)
  values(v_task_id,'paper.cycle','nexus-quant-agent',v_source.assigned_agent_id,'queued','propose',
    v_input::text,'paper-cycle:' || p_source_task_id::text,0,3,clock_timestamp()+interval '10 minutes');
  return jsonb_build_object('status','enqueued','task_id',v_task_id,'source_task_id',p_source_task_id);
end
$function$;
revoke all on function nexus.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric) to service_role;

create or replace function public.nexus_enqueue_paper_cycle_from_quant(
  p_source_task_id uuid, p_fee_bps numeric default 4, p_slippage_bps numeric default 1
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_enqueue_paper_cycle_from_quant(p_source_task_id,p_fee_bps,p_slippage_bps);
$function$;
revoke all on function public.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_paper_cycle_from_quant(uuid,numeric,numeric) to service_role;

comment on table nexus.paper_accounts is 'Single private paper-only account state; never represents an exchange account.';
comment on table nexus.paper_intents is 'Immutable idempotent paper intents, one per canonical task.';
comment on table nexus.paper_orders is 'Simulated orders only; this table has no exchange dispatch semantics.';
comment on table nexus.paper_positions is 'Current paper positions materialized atomically from the paper engine state.';
comment on table nexus.paper_fills is 'Immutable simulated fills, atomically committed with account state.';
comment on table nexus.paper_ledger is 'Append-only paper ledger; one commit event per task.';
comment on function nexus.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) is
  'Atomically validates a claimed paper.cycle and commits intent, simulated order/fill, positions, account state, ledger, task finalization and audit. Service-role only; no exchange order path.';
commit;
