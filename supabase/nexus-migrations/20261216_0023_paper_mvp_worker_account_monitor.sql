-- Proposal-driven Paper MVP worker, persistent fill/cash ledger and fenced position monitor.
-- Additive only. This migration is for reviewed deployment after PR/Divisi gates; never apply here.
begin;

alter table nexus.paper_mvp_accounts
  add column if not exists leverage numeric(8,4) not null default 3 check (leverage > 0 and leverage <= 10);

alter table nexus.paper_mvp_plans
  add column if not exists entry_execution_price numeric(24,10),
  add column if not exists entry_fee_usd numeric(24,8) not null default 0 check (entry_fee_usd >= 0),
  add column if not exists entry_slippage_usd numeric(24,8) not null default 0 check (entry_slippage_usd >= 0),
  add column if not exists entry_margin_usd numeric(24,8),
  add column if not exists margin_remaining_usd numeric(24,8);
update nexus.paper_mvp_plans
set entry_execution_price=coalesce(entry_execution_price,entry_price),
    entry_margin_usd=coalesce(entry_margin_usd,notional_usd/3),
    margin_remaining_usd=coalesce(margin_remaining_usd,(notional_usd/3)*(remaining_quantity/entry_quantity));
-- Legacy plan rows are backfilled; new rows are populated atomically by the
-- open_plan_with_fill RPC in the same transaction before the task is finalized.

-- Stage the dedicated Paper Trading Agent as PROPOSED only. The claim/enqueue
-- gates require status='approved'; Divisi 01/05 review must happen before approval.
insert into nexus.agents(
  division_code,name,version,status,capability_manifest,permission_profile_id,prompt_revision
) values (
  '04','Paper Trading Agent','1.0.0','proposed',
  '{"read_public_market":true,"run_quant_engine":false,"propose_signal":false,
    "paper_trade":true,"read_private_account":false,"execute_trade":false,"withdraw":false}'::jsonb,
  'paper-proposal-only','paper-mvp-v1'
) on conflict(division_code,name,version) do nothing;

create table nexus.paper_mvp_fills (
  fill_id text primary key,
  idempotency_key text not null unique,
  task_id uuid not null references nexus.tasks(id) on delete restrict,
  plan_id text not null references nexus.paper_mvp_plans(plan_id) on delete restrict,
  stage text not null check (stage in ('ENTRY','TP1','TP2','TP3','SL')),
  side text not null check (side in ('ENTRY_LONG','ENTRY_SHORT','EXIT')),
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  quantity numeric(30,12) not null check (quantity > 0),
  reference_price numeric(24,10) not null check (reference_price > 0),
  execution_price numeric(24,10) not null check (execution_price > 0),
  fee_usd numeric(24,8) not null check (fee_usd >= 0),
  slippage_usd numeric(24,8) not null check (slippage_usd >= 0),
  margin_delta_usd numeric(24,8) not null,
  gross_pnl_usd numeric(24,8) not null default 0,
  net_pnl_usd numeric(24,8) not null default 0,
  provenance_ref text not null check (length(provenance_ref) between 1 and 512),
  fill jsonb not null check (jsonb_typeof(fill)='object'),
  created_at timestamptz not null default clock_timestamp()
);
create index paper_mvp_fills_plan_idx on nexus.paper_mvp_fills(plan_id,created_at);
create index paper_mvp_fills_task_idx on nexus.paper_mvp_fills(task_id);

create table nexus.paper_mvp_marks (
  symbol text primary key check (symbol ~ '^[A-Z0-9]{5,20}$'),
  mark_price numeric(24,10) not null check (mark_price > 0),
  observed_at timestamptz not null,
  source text not null check (source='binance_public_rest'),
  updated_at timestamptz not null default clock_timestamp()
);

do $$
declare t text;
begin
  foreach t in array array['paper_mvp_fills','paper_mvp_marks'] loop
    execute format('alter table nexus.%I enable row level security',t);
    execute format('alter table nexus.%I force row level security',t);
    execute format('revoke all on table nexus.%I from public,anon,authenticated,service_role',t);
  end loop;
end $$;
create trigger paper_mvp_fills_append_only before update or delete on nexus.paper_mvp_fills
  for each row execute function nexus.reject_paper_mvp_history_mutation();
grant usage on schema nexus to service_role;

create or replace function nexus.nexus_paper_mvp_account_state()
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus
as $fn$
declare
  v_account nexus.paper_mvp_accounts%rowtype;
  v_cash numeric;
  v_open_margin numeric;
  v_fees numeric;
  v_slippage numeric;
  v_realised_gross numeric;
  v_unrealised numeric := 0;
  v_missing_marks integer;
  v_open_notional numeric;
  v_realised_net numeric;
begin
  select * into v_account from nexus.paper_mvp_accounts where id=true;
  if not found then raise exception 'paper_mvp_account_missing'; end if;
  select
    v_account.starting_cash_usd + coalesce(sum(f.margin_delta_usd + f.gross_pnl_usd - f.fee_usd),0),
    coalesce(sum(f.fee_usd),0),coalesce(sum(f.slippage_usd),0),
    coalesce(sum(case when f.stage<>'ENTRY' then f.gross_pnl_usd else 0 end),0),
    coalesce(sum(case when f.stage<>'ENTRY' then f.net_pnl_usd else 0 end),0)
  into v_cash,v_fees,v_slippage,v_realised_gross,v_realised_net
  from nexus.paper_mvp_fills f;
  select coalesce(sum(p.margin_remaining_usd),0),
         coalesce(sum(p.remaining_quantity*p.entry_execution_price),0)
    into v_open_margin,v_open_notional
  from nexus.paper_mvp_plans p where p.status='OPEN' and p.remaining_quantity>0;
  select count(*) into v_missing_marks
  from nexus.paper_mvp_plans p
  left join nexus.paper_mvp_marks m on m.symbol=p.symbol
    and m.observed_at>clock_timestamp()-interval '90 seconds'
  where p.status='OPEN' and p.remaining_quantity>0 and m.symbol is null;
  if v_missing_marks=0 then
    select coalesce(sum(
      ((m.mark_price-p.entry_execution_price)*p.remaining_quantity
        * case when p.side='LONG' then 1 else -1 end)
      - (m.mark_price*p.remaining_quantity*v_account.fee_bps/10000)
      - (m.mark_price*p.remaining_quantity*v_account.slippage_bps/10000)
    ),0) into v_unrealised
    from nexus.paper_mvp_plans p join nexus.paper_mvp_marks m on m.symbol=p.symbol
    where p.status='OPEN' and p.remaining_quantity>0;
  end if;
  return jsonb_build_object(
    'account_id',v_account.account_id,'paper_only',v_account.paper_only,
    'live_trading',v_account.live_trading,'execute_trade',v_account.execute_trade,
    'withdraw',v_account.withdraw,'autonomy_stage',v_account.autonomy_stage,
    'starting_cash_usd',v_account.starting_cash_usd,'cash_usd',round(v_cash,8),
    'open_margin_usd',round(v_open_margin,8),'open_notional_usd',round(v_open_notional,8),
    'fees_usd',round(v_fees,8),'slippage_usd',round(v_slippage,8),
    'realised_gross_pnl_usd',round(v_realised_gross,8),
    'realised_net_pnl_usd',round(v_realised_net,8),
    'unrealised_pnl_usd',case when v_missing_marks=0 then round(v_unrealised,8) else null end,
    'equity_usd',case when v_missing_marks=0 then round(v_cash+v_open_margin+v_unrealised,8) else null end,
    'mark_complete',v_missing_marks=0,'missing_mark_count',v_missing_marks,
    'fill_count',(select count(*) from nexus.paper_mvp_fills),
    'open_position_count',(select count(*) from nexus.paper_mvp_plans where status='OPEN' and remaining_quantity>0)
  );
end
$fn$;
revoke all on function nexus.nexus_paper_mvp_account_state() from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_account_state() to service_role;

create or replace function nexus.nexus_paper_mvp_open_plan_with_fill(
  p_task_id uuid,p_worker text,p_fencing_token bigint,p_plan jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus
as $fn$
declare
  v_open jsonb;
  v_plan nexus.paper_mvp_plans%rowtype;
  v_account nexus.paper_mvp_accounts%rowtype;
  v_execution numeric;
  v_fee numeric;
  v_slippage numeric;
  v_margin numeric;
  v_cash numeric;
  v_fill_id text;
  v_open_notional numeric;
  v_existing_fill nexus.paper_mvp_fills%rowtype;
  v_task nexus.tasks%rowtype;
  v_agent nexus.agents%rowtype;
  v_controls nexus.runtime_controls%rowtype;
begin
  -- Validate the current lease even on replay; an old worker may not reuse
  -- a prior successful entry result after losing its fencing token.
  select * into v_task from nexus.tasks where id=p_task_id and task_type='paper.cycle'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at>clock_timestamp() and (deadline_at is null or deadline_at>clock_timestamp())
    and autonomy_stage='propose' for update;
  if not found then raise exception 'paper_mvp_task_lease_or_contract_invalid'; end if;
  select * into v_agent from nexus.agents where id=v_task.assigned_agent_id
    and division_code='04' and status='approved'
    and capability_manifest->>'paper_trade'='true'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'withdraw'='false'
    and coalesce(capability_manifest->>'read_private_account','false')='false';
  if not found then raise exception 'paper_mvp_agent_capability_denied'; end if;
  select * into v_controls from nexus.runtime_controls where id=true for share;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
    or v_controls.autonomy_stage<>1 or v_controls.max_concurrency<>1 or v_controls.daily_budget_usd<>0 then
    raise exception 'paper_mvp_runtime_controls_denied';
  end if;
  select * into v_plan from nexus.paper_mvp_plans where plan_id=p_plan->>'id' for update;
  if found then
    if v_plan.task_id<>p_task_id or v_plan.symbol is distinct from p_plan->>'symbol'
      or v_plan.side is distinct from p_plan->>'side'
      or v_plan.provenance_ref is distinct from p_plan->>'provenance_ref'
      or (v_plan.plan->>'entry_price')::numeric is distinct from (p_plan->>'entry_price')::numeric
      or v_plan.entry_quantity is distinct from (p_plan->>'entry_quantity')::numeric
      or v_plan.notional_usd is distinct from (p_plan->>'notional_usd')::numeric then
      raise exception 'paper_mvp_entry_idempotency_conflict';
    end if;
    select * into v_existing_fill from nexus.paper_mvp_fills
      where idempotency_key=p_task_id::text||':paper-entry';
    if not found or v_existing_fill.plan_id<>v_plan.plan_id then
      raise exception 'paper_mvp_entry_partial_commit_detected';
    end if;
    return jsonb_build_object('status','opened','duplicate',true,
      'plan_id',v_plan.plan_id,'entry_fill_id',v_existing_fill.fill_id,
      'entry_execution_price',v_existing_fill.execution_price,
      'entry_fee_usd',v_existing_fill.fee_usd,'entry_slippage_usd',v_existing_fill.slippage_usd,
      'account_state',nexus.nexus_paper_mvp_account_state());
  end if;
  select coalesce(sum(remaining_quantity*entry_execution_price),0) into v_open_notional
    from nexus.paper_mvp_plans where status='OPEN' and remaining_quantity>0;
  select * into v_account from nexus.paper_mvp_accounts where id=true;
  if v_open_notional+(p_plan->>'notional_usd')::numeric
    > v_account.starting_cash_usd*v_account.max_exposure+1e-8 then
    raise exception 'paper_mvp_total_exposure_cap_exceeded';
  end if;
  if abs((p_plan->>'notional_usd')::numeric
    - (p_plan->>'entry_price')::numeric*(p_plan->>'entry_quantity')::numeric)>0.00000001 then
    raise exception 'paper_mvp_entry_notional_quantity_mismatch';
  end if;
  v_open:=nexus.nexus_paper_mvp_open_plan(p_task_id,p_worker,p_fencing_token,p_plan);
  select * into v_plan from nexus.paper_mvp_plans where plan_id=p_plan->>'id' for update;
  select * into v_account from nexus.paper_mvp_accounts where id=true;
  v_execution:=round(case when v_plan.side='LONG'
    then v_plan.entry_price*(1+v_account.slippage_bps/10000)
    else v_plan.entry_price*(1-v_account.slippage_bps/10000) end,10);
  v_fee:=round(v_execution*v_plan.entry_quantity*v_account.fee_bps/10000,8);
  v_slippage:=round(abs(v_execution-v_plan.entry_price)*v_plan.entry_quantity,8);
  v_margin:=round(v_plan.notional_usd/v_account.leverage,8);
  v_cash:=(nexus.nexus_paper_mvp_account_state()->>'cash_usd')::numeric;
  if v_cash < v_margin+v_fee then raise exception 'paper_mvp_virtual_cash_insufficient'; end if;
  update nexus.paper_mvp_plans set
    entry_price=v_execution,entry_execution_price=v_execution,
    entry_fee_usd=v_fee,entry_slippage_usd=v_slippage,
    entry_margin_usd=v_margin,margin_remaining_usd=v_margin,
    plan=plan||jsonb_build_object('entry_execution_price',v_execution,
      'entry_fee_usd',v_fee,'entry_slippage_usd',v_slippage,'entry_margin_usd',v_margin)
  where plan_id=v_plan.plan_id;
  v_fill_id:=v_plan.plan_id||':ENTRY';
  insert into nexus.paper_mvp_fills(
    fill_id,idempotency_key,task_id,plan_id,stage,side,symbol,quantity,
    reference_price,execution_price,fee_usd,slippage_usd,margin_delta_usd,
    gross_pnl_usd,net_pnl_usd,provenance_ref,fill
  ) values (
    v_fill_id,v_plan.task_id::text||':paper-entry',v_plan.task_id,v_plan.plan_id,'ENTRY',
    case when v_plan.side='LONG' then 'ENTRY_LONG' else 'ENTRY_SHORT' end,
    v_plan.symbol,v_plan.entry_quantity,v_plan.entry_price,v_execution,v_fee,v_slippage,
    -v_margin,0,0,v_plan.provenance_ref,
    jsonb_build_object('reference_price',v_plan.entry_price,'execution_price',v_execution,
      'quantity',v_plan.entry_quantity,'fee_usd',v_fee,'slippage_usd',v_slippage,'margin_usd',v_margin)
  );
  insert into nexus.tasks(task_type,requested_by,assigned_agent_id,autonomy_stage,
    idempotency_key,input_ref,priority,max_attempts,available_at,deadline_at)
  values('paper.monitor','system:paper-monitor',(
    select assigned_agent_id from nexus.tasks where id=p_task_id
  ),'propose','paper-monitor:entry:'||v_plan.plan_id,
    jsonb_build_object('schema_version','paper-monitor.v1')::text,20,10,
    clock_timestamp()+interval '15 seconds',null)
  on conflict(requested_by,idempotency_key) do nothing;
  return v_open||jsonb_build_object('entry_fill_id',v_fill_id,
    'entry_execution_price',v_execution,'entry_fee_usd',v_fee,'entry_slippage_usd',v_slippage,
    'margin_usd',v_margin,'account_state',nexus.nexus_paper_mvp_account_state());
end
$fn$;
revoke all on function nexus.nexus_paper_mvp_open_plan_with_fill(uuid,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_open_plan_with_fill(uuid,text,bigint,jsonb) to service_role;

create or replace function nexus.nexus_paper_mvp_open_plans()
returns jsonb language sql stable security definer set search_path=pg_catalog,nexus
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'plan_id',p.plan_id,'symbol',p.symbol,'side',p.side,
    'entry_price',p.entry_execution_price,'remaining_quantity',p.remaining_quantity,
    'stop_loss_price',p.stop_loss_price,'tp1_price',p.tp1_price,'tp2_price',p.tp2_price,
    'tp3_price',p.tp3_price,'provenance_ref',p.provenance_ref,
    'completed_stages',(select coalesce(jsonb_agg(e.stage),'[]'::jsonb)
      from nexus.paper_mvp_exit_events e where e.plan_id=p.plan_id)
  ) order by p.created_at),'[]'::jsonb)
  from nexus.paper_mvp_plans p where p.status='OPEN' and p.remaining_quantity>0
$fn$;
revoke all on function nexus.nexus_paper_mvp_open_plans() from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_open_plans() to service_role;

create or replace function nexus.nexus_paper_mvp_monitor_cycle(
  p_task_id uuid,p_worker text,p_fencing_token bigint,p_marks jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus
as $fn$
declare
  v_task nexus.tasks%rowtype;
  v_agent nexus.agents%rowtype;
  v_controls nexus.runtime_controls%rowtype;
  v_account nexus.paper_mvp_accounts%rowtype;
  v_plan nexus.paper_mvp_plans%rowtype;
  v_mark numeric;
  v_stage text;
  v_event jsonb;
  v_exit jsonb;
  v_event_row nexus.paper_mvp_exit_events%rowtype;
  v_qty numeric;
  v_margin_release numeric;
  v_processed integer:=0;
  v_open integer;
begin
  if jsonb_typeof(p_marks) is distinct from 'object' then raise exception 'paper_mvp_marks_invalid'; end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='paper.monitor'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at>clock_timestamp() and (deadline_at is null or deadline_at>clock_timestamp())
    and autonomy_stage='propose' for update;
  if not found then raise exception 'paper_mvp_monitor_lease_invalid'; end if;
  select * into v_agent from nexus.agents where id=v_task.assigned_agent_id
    and division_code='04' and status='approved'
    and capability_manifest->>'paper_trade'='true'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'withdraw'='false'
    and coalesce(capability_manifest->>'read_private_account','false')='false';
  if not found then raise exception 'paper_mvp_monitor_agent_denied'; end if;
  select * into v_controls from nexus.runtime_controls where id=true for share;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
    or v_controls.autonomy_stage<>1 or v_controls.max_concurrency<>1 or v_controls.daily_budget_usd<>0 then
    raise exception 'paper_mvp_monitor_runtime_denied';
  end if;
  select * into v_account from nexus.paper_mvp_accounts where id=true;
  if not found or not v_account.paper_only or v_account.live_trading or v_account.execute_trade
    or v_account.withdraw or v_account.autonomy_stage<>1 or v_account.daily_budget_usd<>0 then
    raise exception 'paper_mvp_monitor_account_unsafe';
  end if;

  for v_plan in select * from nexus.paper_mvp_plans where status='OPEN' and remaining_quantity>0 order by created_at for update loop
    begin
      v_mark:=(p_marks->>v_plan.symbol)::numeric;
    exception when others then v_mark:=null;
    end;
    if v_mark is null or v_mark<=0 then continue; end if;
    insert into nexus.paper_mvp_marks(symbol,mark_price,observed_at,source)
      values(v_plan.symbol,v_mark,clock_timestamp(),'binance_public_rest')
      on conflict(symbol) do update set mark_price=excluded.mark_price,
        observed_at=excluded.observed_at,source=excluded.source,updated_at=clock_timestamp();

    v_stage:=null;
    if v_plan.side='LONG' then
      if v_mark<=v_plan.stop_loss_price then v_stage:='SL';
      elsif not exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP1')
        and v_mark>=v_plan.tp1_price then v_stage:='TP1';
      elsif exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP1')
        and not exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP2')
        and v_mark>=v_plan.tp2_price then v_stage:='TP2';
      elsif exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP2')
        and v_mark>=v_plan.tp3_price then v_stage:='TP3'; end if;
    else
      if v_mark>=v_plan.stop_loss_price then v_stage:='SL';
      elsif not exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP1')
        and v_mark<=v_plan.tp1_price then v_stage:='TP1';
      elsif exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP1')
        and not exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP2')
        and v_mark<=v_plan.tp2_price then v_stage:='TP2';
      elsif exists(select 1 from nexus.paper_mvp_exit_events where plan_id=v_plan.plan_id and stage='TP2')
        and v_mark<=v_plan.tp3_price then v_stage:='TP3'; end if;
    end if;
    if v_stage is null then continue; end if;
    v_event:=jsonb_build_object(
      'event_id',left(v_plan.plan_id||':'||p_task_id::text||':'||v_stage,128),
      'idempotency_key',left(v_plan.plan_id||':'||p_task_id::text||':'||v_stage,256),
      'stage',v_stage,'mark_price',v_mark,'provenance_ref',v_plan.provenance_ref);
    v_exit:=nexus.nexus_paper_mvp_record_exit(v_plan.plan_id,v_event);
    if v_exit->>'status'='recorded' then
      select * into v_event_row from nexus.paper_mvp_exit_events
        where idempotency_key=v_event->>'idempotency_key';
      v_qty:=v_event_row.quantity;
      v_margin_release:=round(v_plan.entry_margin_usd*(v_qty/v_plan.entry_quantity),8);
      insert into nexus.paper_mvp_fills(
        fill_id,idempotency_key,task_id,plan_id,stage,side,symbol,quantity,
        reference_price,execution_price,fee_usd,slippage_usd,margin_delta_usd,
        gross_pnl_usd,net_pnl_usd,provenance_ref,fill
      ) values (
        v_event_row.event_id,v_event_row.idempotency_key,p_task_id,v_plan.plan_id,v_stage,'EXIT',
        v_plan.symbol,v_qty,v_event_row.mark_price,v_event_row.execution_price,
        v_event_row.fee_usd,v_event_row.slippage_usd,v_margin_release,
        v_event_row.gross_pnl_usd,
        v_event_row.gross_pnl_usd-v_event_row.fee_usd
          - round(v_plan.entry_fee_usd*(v_qty/v_plan.entry_quantity),8),
        v_plan.provenance_ref,v_event_row.event
      );
      update nexus.paper_mvp_plans set margin_remaining_usd=greatest(0,margin_remaining_usd-v_margin_release)
        where plan_id=v_plan.plan_id;
      v_processed:=v_processed+1;
    end if;
  end loop;

  select count(*) into v_open from nexus.paper_mvp_plans where status='OPEN' and remaining_quantity>0;
  if v_open>0 then
    insert into nexus.tasks(task_type,requested_by,assigned_agent_id,autonomy_stage,
      idempotency_key,input_ref,priority,max_attempts,available_at,deadline_at)
    values('paper.monitor','system:paper-monitor',v_task.assigned_agent_id,'propose',
      'paper-monitor:after:'||p_task_id::text,
      jsonb_build_object('schema_version','paper-monitor.v1')::text,20,10,
      clock_timestamp()+interval '15 seconds',null)
    on conflict(requested_by,idempotency_key) do nothing;
  end if;
  return jsonb_build_object('status','processed','processed_exits',v_processed,
    'open_positions',v_open,'account_state',nexus.nexus_paper_mvp_account_state());
end
$fn$;
revoke all on function nexus.nexus_paper_mvp_monitor_cycle(uuid,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_monitor_cycle(uuid,text,bigint,jsonb) to service_role;

create or replace function nexus.nexus_paper_mvp_get_proposal(p_decision_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus
as $fn$
declare v_decision nexus.quant_ict_quant_decisions%rowtype;
begin
  select * into v_decision from nexus.quant_ict_quant_decisions where id=p_decision_id;
  if not found or v_decision.decision_status<>'ACCEPTED' or cardinality(v_decision.reason_codes)<>0
    or v_decision.trade_plan is null then raise exception 'paper_mvp_proposal_not_accepted'; end if;
  if not exists(select 1 from nexus.tasks t where t.id=v_decision.quant_task_id
    and t.task_type='quant.analyze' and t.status='succeeded'
    and t.output_ref like 'quant.analyze:%') then
    raise exception 'paper_mvp_quant_source_not_finalized';
  end if;
  return jsonb_build_object(
    'decision_status',v_decision.decision_status,'reason_codes',to_jsonb(v_decision.reason_codes),
    'symbol',v_decision.symbol,'timeframe',v_decision.timeframe,'ict_bias',v_decision.ict_bias,
    'ict_closed_candle_at',v_decision.ict_closed_candle_at,
    'idempotency_key',v_decision.idempotency_key,'trade_plan',v_decision.trade_plan,
    'quant_result',v_decision.quant_result,'decision_id',v_decision.id,
    'source_task_id',v_decision.quant_task_id
  );
end
$fn$;
revoke all on function nexus.nexus_paper_mvp_get_proposal(uuid) from public,anon,authenticated;
grant execute on function nexus.nexus_paper_mvp_get_proposal(uuid) to service_role;

create or replace function public.nexus_enqueue_paper_proposal(p_decision_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus
as $fn$
declare
  v_decision nexus.quant_ict_quant_decisions%rowtype;
  v_agent uuid;
  v_controls nexus.runtime_controls%rowtype;
  v_task uuid;
begin
  select * into v_decision from nexus.quant_ict_quant_decisions where id=p_decision_id;
  if not found or v_decision.decision_status<>'ACCEPTED' or cardinality(v_decision.reason_codes)<>0
    or v_decision.trade_plan is null then return jsonb_build_object('status','denied','reason','proposal_not_accepted'); end if;
  if not exists(select 1 from nexus.tasks t where t.id=v_decision.quant_task_id
    and t.task_type='quant.analyze' and t.status='succeeded'
    and t.output_ref like 'quant.analyze:%') then
    return jsonb_build_object('status','denied','reason','quant_source_task_not_finalized');
  end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
    or v_controls.autonomy_stage<>1 or v_controls.max_concurrency<>1 or v_controls.daily_budget_usd<>0 then
    return jsonb_build_object('status','denied','reason','runtime_controls_denied'); end if;
  select id into v_agent from nexus.agents where division_code='04'
    and name='Paper Trading Agent' and status='approved'
    and capability_manifest->>'paper_trade'='true'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'withdraw'='false'
    and coalesce(capability_manifest->>'read_private_account','false')='false'
    limit 1;
  if v_agent is null then return jsonb_build_object('status','denied','reason','paper_agent_not_approved'); end if;
  insert into nexus.tasks(task_type,requested_by,assigned_agent_id,autonomy_stage,
    idempotency_key,input_ref,priority,max_attempts,available_at,deadline_at)
  values('paper.cycle','system:paper-proposal',v_agent,'propose',
    'paper-proposal:'||p_decision_id::text,
    jsonb_build_object('schema_version','paper-proposal.v1','decision_id',p_decision_id)::text,
    15,3,clock_timestamp(),clock_timestamp()+interval '15 minutes')
  on conflict(requested_by,idempotency_key) do update set updated_at=clock_timestamp()
    where existing.task_type=excluded.task_type and existing.input_ref=excluded.input_ref
  returning id into v_task;
  if v_task is null then
    raise exception 'paper_proposal_task_idempotency_conflict';
  end if;
  return jsonb_build_object('status','enqueued','task_id',v_task);
end
$fn$;
revoke all on function public.nexus_enqueue_paper_proposal(uuid) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_paper_proposal(uuid) to service_role;

-- Direct service-role callers must use the fenced monitor-cycle RPC; only its
-- SECURITY DEFINER owner may invoke the raw staged-exit mutation.
revoke all on function nexus.nexus_paper_mvp_record_exit(text,jsonb) from service_role;
revoke all on function nexus.nexus_paper_mvp_open_plan(uuid,text,bigint,jsonb) from service_role;

create or replace function public.nexus_claim_task(p_worker text,p_lease_seconds integer default 90)
returns setof nexus.tasks language plpgsql security definer set search_path=pg_catalog,nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype; v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer)
    else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,
    'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
 end loop;
 update nexus.tasks set status='dead_letter',output_ref='task_deadline_expired',lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status='queued' and deadline_at is not null and deadline_at<=clock_timestamp();
 get diagnostics v_active=row_count;
 if v_active>0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.deadline_expired','task',null,'failure',gen_random_uuid()::text,jsonb_build_object('count',v_active));
 end if;
 select count(*) into v_active from nexus.tasks where status in ('claimed','running') and lease_expires_at>clock_timestamp();
 if v_active>=v_controls.max_concurrency then return; end if;
 with picked as (
  select t.id from nexus.tasks t where t.status='queued' and t.available_at<=clock_timestamp()
   and t.attempt_count<t.max_attempts and (t.deadline_at is null or t.deadline_at>clock_timestamp())
   and (
    (v_controls.autonomy_stage=0 and t.task_type='system.healthcheck' and t.autonomy_stage='observe')
    or (v_controls.autonomy_stage=1 and (
     (t.task_type in ('system.healthcheck','knowledge.ingest') and t.autonomy_stage in ('observe','propose'))
     or (t.task_type in ('quant.analyze','quant.universe_scan') and t.autonomy_stage='propose' and exists(
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved' and a.division_code='04'
       and a.capability_manifest->>'read_public_market'='true' and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false' and a.capability_manifest->>'withdraw'='false'
     ))
     or (t.task_type in ('division.audit','division.research','orchestration.handoff') and t.autonomy_stage='propose' and exists(
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved'
       and a.division_code ~ '^0[1-8]
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved' and a.division_code='04'
       and a.capability_manifest->>'paper_trade'='true'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'execute_trade'='false' and a.capability_manifest->>'withdraw'='false'
       and coalesce(a.capability_manifest->>'read_private_account','false')='false'
     ))
    ))
   )
  order by t.priority desc,t.available_at,t.created_at for update skip locked limit 1
 ), claimed as (
  update nexus.tasks t set status='claimed',lease_owner=left(p_worker,128),
   lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
   fencing_token=t.fencing_token+1,attempt_count=t.attempt_count+1,updated_at=clock_timestamp()
  from picked where t.id=picked.id returning t.*
 ), audited as (
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  select 'worker',left(p_worker,128),'task.claim','task',c.id::text,'success',gen_random_uuid()::text,
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,
    'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end
$fn$;

revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;


-- Public-schema RPC shims are the only Data API entry points; underlying
-- ledger tables stay private in nexus with forced RLS and no direct grants.
create or replace function public.nexus_paper_mvp_get_proposal(p_decision_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_get_proposal(p_decision_id) $fn$;
create or replace function public.nexus_paper_mvp_open_plan_with_fill(
  p_task_id uuid,p_worker text,p_fencing_token bigint,p_plan jsonb
) returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_open_plan_with_fill(p_task_id,p_worker,p_fencing_token,p_plan) $fn$;
create or replace function public.nexus_paper_mvp_open_plans()
returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_open_plans() $fn$;
create or replace function public.nexus_paper_mvp_monitor_cycle(
  p_task_id uuid,p_worker text,p_fencing_token bigint,p_marks jsonb
) returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_monitor_cycle(p_task_id,p_worker,p_fencing_token,p_marks) $fn$;
create or replace function public.nexus_paper_mvp_account_state()
returns jsonb language sql stable security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_account_state() $fn$;

revoke all on function public.nexus_paper_mvp_get_proposal(uuid) from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_open_plan_with_fill(uuid,text,bigint,jsonb) from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_open_plans() from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_monitor_cycle(uuid,text,bigint,jsonb) from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_account_state() from public,anon,authenticated;
grant execute on function public.nexus_paper_mvp_get_proposal(uuid) to service_role;
grant execute on function public.nexus_paper_mvp_open_plan_with_fill(uuid,text,bigint,jsonb) to service_role;
grant execute on function public.nexus_paper_mvp_open_plans() to service_role;
grant execute on function public.nexus_paper_mvp_monitor_cycle(uuid,text,bigint,jsonb) to service_role;
grant execute on function public.nexus_paper_mvp_account_state() to service_role;

commit;

       and a.capability_manifest->>'merge_code' is distinct from 'true'
       and a.capability_manifest->>'deploy' is distinct from 'true'
       and a.capability_manifest->>'change_permissions' is distinct from 'true'
       and a.capability_manifest->>'read_secrets' is distinct from 'true'
       and a.capability_manifest->>'execute_trade' is distinct from 'true'
       and a.capability_manifest->>'withdraw' is distinct from 'true'
     ))
     or (t.task_type in ('paper.cycle','paper.monitor') and t.autonomy_stage='propose' and exists(
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved' and a.division_code='04'
       and a.capability_manifest->>'paper_trade'='true'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'execute_trade'='false' and a.capability_manifest->>'withdraw'='false'
       and coalesce(a.capability_manifest->>'read_private_account','false')='false'
     ))
    ))
   )
  order by t.priority desc,t.available_at,t.created_at for update skip locked limit 1
 ), claimed as (
  update nexus.tasks t set status='claimed',lease_owner=left(p_worker,128),
   lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
   fencing_token=t.fencing_token+1,attempt_count=t.attempt_count+1,updated_at=clock_timestamp()
  from picked where t.id=picked.id returning t.*
 ), audited as (
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  select 'worker',left(p_worker,128),'task.claim','task',c.id::text,'success',gen_random_uuid()::text,
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,
    'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end
$fn$;

revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;


-- Public-schema RPC shims are the only Data API entry points; underlying
-- ledger tables stay private in nexus with forced RLS and no direct grants.
create or replace function public.nexus_paper_mvp_get_proposal(p_decision_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_get_proposal(p_decision_id) $fn$;
create or replace function public.nexus_paper_mvp_open_plan_with_fill(
  p_task_id uuid,p_worker text,p_fencing_token bigint,p_plan jsonb
) returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_open_plan_with_fill(p_task_id,p_worker,p_fencing_token,p_plan) $fn$;
create or replace function public.nexus_paper_mvp_open_plans()
returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_open_plans() $fn$;
create or replace function public.nexus_paper_mvp_monitor_cycle(
  p_task_id uuid,p_worker text,p_fencing_token bigint,p_marks jsonb
) returns jsonb language sql security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_monitor_cycle(p_task_id,p_worker,p_fencing_token,p_marks) $fn$;
create or replace function public.nexus_paper_mvp_account_state()
returns jsonb language sql stable security definer set search_path=pg_catalog,nexus
as $fn$ select nexus.nexus_paper_mvp_account_state() $fn$;

revoke all on function public.nexus_paper_mvp_get_proposal(uuid) from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_open_plan_with_fill(uuid,text,bigint,jsonb) from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_open_plans() from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_monitor_cycle(uuid,text,bigint,jsonb) from public,anon,authenticated;
revoke all on function public.nexus_paper_mvp_account_state() from public,anon,authenticated;
grant execute on function public.nexus_paper_mvp_get_proposal(uuid) to service_role;
grant execute on function public.nexus_paper_mvp_open_plan_with_fill(uuid,text,bigint,jsonb) to service_role;
grant execute on function public.nexus_paper_mvp_open_plans() to service_role;
grant execute on function public.nexus_paper_mvp_monitor_cycle(uuid,text,bigint,jsonb) to service_role;
grant execute on function public.nexus_paper_mvp_account_state() to service_role;

commit;
