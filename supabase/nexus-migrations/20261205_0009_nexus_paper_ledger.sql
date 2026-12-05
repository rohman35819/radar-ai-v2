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
  foreach t in array array['paper_accounts','paper_intents','paper_fills','paper_ledger'] loop
    execute format('alter table nexus.%I enable row level security', t);
    execute format('alter table nexus.%I force row level security', t);
    execute format('revoke all on table nexus.%I from public,anon,authenticated,service_role', t);
  end loop;
end $$;

create or replace function public.nexus_commit_paper_cycle(
  p_task_id uuid,
  p_worker text,
  p_fencing_token bigint,
  p_intent jsonb,
  p_fill jsonb,
  p_state jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, nexus
as $function$
declare
  v_task nexus.tasks%rowtype;
  v_controls nexus.runtime_controls%rowtype;
  v_agent nexus.agents%rowtype;
  v_signal jsonb;
  v_source nexus.tasks%rowtype;
  v_existing nexus.paper_intents%rowtype;
  v_existing_fill nexus.paper_fills%rowtype;
  v_starting_cash numeric(24,8) := 10000;
  v_equity numeric(24,8);
  v_revision bigint;
  v_fee_bps numeric;
  v_slippage_bps numeric;
  v_reference numeric;
  v_quantity numeric;
  v_execution numeric;
  v_fee numeric;
  v_slippage numeric;
  v_side text;
  v_symbol text;
  v_provenance text;
  v_output text;
begin
  if p_task_id is null or p_worker is null or length(trim(p_worker)) not between 1 and 128
     or p_fencing_token is null or p_fencing_token < 1
     or jsonb_typeof(p_intent) <> 'object' or jsonb_typeof(p_fill) <> 'object'
     or jsonb_typeof(p_state) <> 'object' then
    raise exception 'paper_cycle_invalid_arguments';
  end if;

  -- A previously committed cycle is a complete replay only when every durable
  -- effect exists. A partial legacy record is an integrity failure, never success.
  select * into v_existing from nexus.paper_intents where task_id = p_task_id;
  if found then
    select * into v_existing_fill from nexus.paper_fills where task_id = p_task_id;
    if not found or not exists(select 1 from nexus.paper_ledger where task_id = p_task_id)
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
   where id = v_task.assigned_agent_id and status = 'approved'
     and capability_manifest->>'paper_trade' = 'true'
     and capability_manifest->>'execute_trade' = 'false'
     and capability_manifest->>'withdraw' = 'false';
  if not found then raise exception 'paper_cycle_agent_capability_denied'; end if;

  begin
    v_signal := (v_task.input_ref::jsonb)->'signal';
  exception when others then
    raise exception 'paper_cycle_task_input_invalid';
  end;
  if jsonb_typeof(v_signal) <> 'object'
     or v_signal->>'task_id' <> p_task_id::text
     or v_signal->>'valid' <> 'true'
     or v_signal->>'direction' not in ('LONG','SHORT')
     or (v_signal->>'as_of') is null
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
  if (v_source.input_ref::jsonb->>'symbol') is distinct from (v_signal->>'symbol') then
    raise exception 'paper_cycle_source_symbol_mismatch';
  end if;

  v_symbol := v_signal->>'symbol';
  v_provenance := v_signal->>'source_task_id';
  v_reference := (v_signal->>'reference_price')::numeric;
  v_quantity := (p_intent->>'quantity')::numeric;
  v_side := case v_signal->>'direction'
    when 'LONG' then 'ENTRY_LONG' when 'SHORT' then 'ENTRY_SHORT' else 'EXIT' end;
  v_fee_bps := coalesce((v_task.input_ref::jsonb->'execution'->>'fee_bps')::numeric,4);
  v_slippage_bps := coalesce((v_task.input_ref::jsonb->'execution'->>'slippage_bps')::numeric,1);
  if v_symbol !~ '^[A-Z0-9]{5,20}$' or v_reference <= 0
     or v_quantity <= 0 or v_fee_bps < 0 or v_fee_bps > 10
     or v_slippage_bps < 0 or v_slippage_bps > 10
     or (v_signal->>'compositeAlphaScore')::numeric not between -1 and 1 then
    raise exception 'paper_cycle_numeric_bounds_invalid';
  end if;

  if p_intent->>'idempotency_key' <> p_task_id::text || ':paper-cycle'
     or p_intent->>'intent_id' <> p_task_id::text
     or p_intent->>'symbol' <> v_symbol
     or p_intent->>'side' <> v_side
     or (p_intent->>'reference_price')::numeric <> v_reference
     or p_intent->>'provenance_ref' <> v_provenance
     or p_fill->>'fill_id' <> p_task_id::text || ':paper-fill'
     or p_fill->>'intent_id' <> p_task_id::text
     or p_fill->>'symbol' <> v_symbol or p_fill->>'side' <> v_side
     or (p_fill->>'quantity')::numeric <> v_quantity
     or (p_fill->>'reference_price')::numeric <> v_reference
     or p_fill->>'provenance_ref' <> v_provenance
     or p_intent->>'status' <> 'recorded'
     or p_state->>'paperOnly' <> 'true' or p_state->>'liveTrading' <> 'false' then
    raise exception 'paper_cycle_payload_not_bound_to_task';
  end if;

  if not exists(select 1 from nexus.paper_accounts where id = true) then
    insert into nexus.paper_accounts(id,starting_cash_usd,equity_usd,state,revision)
    values(true,v_starting_cash,v_starting_cash,p_state,0);
  end if;
  select starting_cash_usd into v_starting_cash from nexus.paper_accounts where id = true for update;

  if v_quantity > (v_starting_cash * 0.10 / v_reference) then
    raise exception 'paper_cycle_exposure_limit_exceeded';
  end if;
  v_execution := case when v_side = 'ENTRY_SHORT'
    then v_reference * (1 - v_slippage_bps / 10000)
    else v_reference * (1 + v_slippage_bps / 10000) end;
  v_fee := round(v_execution * v_quantity * v_fee_bps / 10000,8);
  v_slippage := round(v_reference * v_quantity * v_slippage_bps / 10000,8);
  if abs((p_fill->>'execution_price')::numeric - v_execution) > 0.00000001
     or abs((p_fill->>'fee_usd')::numeric - v_fee) > 0.00000001
     or abs((p_fill->>'slippage_usd')::numeric - v_slippage) > 0.00000001 then
    raise exception 'paper_cycle_cost_model_mismatch';
  end if;

  v_equity := (p_state->>'equityUsd')::numeric;
  if v_equity <= 0 then raise exception 'paper_cycle_equity_invalid'; end if;
  insert into nexus.paper_intents(task_id,idempotency_key,intent_id,symbol,side,quantity,reference_price,provenance_ref,intent)
  values(p_task_id,p_task_id::text || ':paper-cycle',p_task_id::text,v_symbol,v_side,v_quantity,v_reference,v_provenance,p_intent);
  insert into nexus.paper_fills(task_id,fill_id,symbol,side,quantity,reference_price,execution_price,fee_usd,slippage_usd,realised_pnl_usd,provenance_ref,fill)
  values(p_task_id,p_task_id::text || ':paper-fill',v_symbol,v_side,v_quantity,v_reference,v_execution,v_fee,v_slippage,
    coalesce((p_fill->>'realized_pnl_usd')::numeric,0),v_provenance,p_fill);

  update nexus.paper_accounts set state = p_state, equity_usd = v_equity,
    revision = revision + 1, updated_at = clock_timestamp()
   where id = true returning revision into v_revision;
  insert into nexus.paper_ledger(task_id,event_type,amount_usd,equity_after_usd,account_revision,metadata)
  values(p_task_id,'paper.cycle.committed',-v_fee,v_equity,v_revision,
    jsonb_build_object('symbol',v_symbol,'side',v_side,'source_task_id',v_provenance,
      'fee_usd',v_fee,'slippage_usd',v_slippage));

  v_output := 'paper.cycle:' || p_task_id::text || ':revision:' || v_revision::text;
  update nexus.tasks set status = 'succeeded', output_ref = v_output,
    lease_owner = null, lease_expires_at = null, updated_at = clock_timestamp()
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

revoke all on function public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) to service_role;

comment on table nexus.paper_accounts is 'Single private paper-only account state; never represents an exchange account.';
comment on table nexus.paper_intents is 'Immutable idempotent paper intents, one per canonical task.';
comment on table nexus.paper_fills is 'Immutable simulated fills, atomically committed with account state.';
comment on table nexus.paper_ledger is 'Append-only paper ledger; one commit event per task.';
comment on function public.nexus_commit_paper_cycle(uuid,text,bigint,jsonb,jsonb,jsonb) is
  'Atomically validates a claimed paper.cycle and commits intent, simulated fill, account state, ledger, task finalization and audit. Service-role only; no exchange order path.';
commit;
