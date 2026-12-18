-- Additive Paper Trading persistent data + NEXUS learning layer.
-- Reuses existing nexus.paper_* ledger; adds signal context, leverage accounting,
-- events, evaluations and proposal-only recommendations. No execution path.
begin;

create table if not exists nexus.paper_learning_signals (
  id uuid primary key default gen_random_uuid(),
  provenance_ref text not null unique check (length(provenance_ref) between 1 and 512),
  task_id uuid,
  owner_subject text not null check (length(owner_subject) between 1 and 256),
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  timeframe text not null check (timeframe in ('M5','M15','M30','H1','H4','D1','W1')),
  signal_state text not null check (signal_state in ('SIGNAL_READY','NO_SIGNAL','WARMUP_REQUIRED','REJECTED')),
  direction text not null check (direction in ('LONG','SHORT','NEUTRAL')),
  composite_alpha_score numeric(12,8),
  risk_filter_strength numeric(12,8),
  market_context jsonb not null check (jsonb_typeof(market_context) = 'object'),
  formula_ids text[] not null default '{}'::text[],
  strategy_version text not null check (length(strategy_version) between 1 and 64),
  engine_version text not null check (length(engine_version) between 1 and 64),
  created_at timestamptz not null default clock_timestamp()
);

create table if not exists nexus.paper_learning_positions (
  id uuid primary key default gen_random_uuid(),
  signal_id uuid references nexus.paper_learning_signals(id) on delete restrict,
  provenance_ref text not null unique check (length(provenance_ref) between 1 and 512),
  symbol text not null check (symbol ~ '^[A-Z0-9]{5,20}$'),
  owner_subject text not null check (length(owner_subject) between 1 and 256),
  side text not null check (side in ('LONG','SHORT')),
  leverage numeric(12,8) not null check (leverage >= 1 and leverage <= 125),
  notional_usd numeric(24,8) not null check (notional_usd > 0),
  initial_margin_usd numeric(24,8) not null check (initial_margin_usd > 0),
  maintenance_margin_usd numeric(24,8) not null check (maintenance_margin_usd > 0),
  liquidation_price numeric(24,10) not null check (liquidation_price > 0),
  entry_price numeric(24,10) not null check (entry_price > 0),
  stop_loss_price numeric(24,10) not null check (stop_loss_price > 0),
  tp1_price numeric(24,10) not null check (tp1_price > 0),
  tp2_price numeric(24,10) not null check (tp2_price > 0),
  tp3_price numeric(24,10) not null check (tp3_price > 0),
  status text not null default 'OPEN' check (status in ('OPEN','CLOSED','LIQUIDATED')),
  raw_input jsonb not null check (jsonb_typeof(raw_input) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);

create table if not exists nexus.paper_learning_events (
  id bigint generated always as identity primary key,
  position_id uuid not null references nexus.paper_learning_positions(id) on delete restrict,
  owner_subject text not null check (length(owner_subject) between 1 and 256),
  provenance_ref text not null unique check (length(provenance_ref) between 1 and 512),
  event_type text not null check (event_type in ('ENTRY','TP1','TP2','TP3','SL','LIQUIDATION','FUNDING','FEE')),
  price numeric(24,10) check (price is null or price > 0),
  quantity numeric(30,12) check (quantity is null or quantity > 0),
  fee_usd numeric(24,8) not null default 0 check (fee_usd >= 0),
  slippage_usd numeric(24,8) not null default 0 check (slippage_usd >= 0),
  funding_usd numeric(24,8) not null default 0,
  pnl_usd numeric(24,8) not null default 0,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);

create table if not exists nexus.paper_learning_evaluations (
  id bigint generated always as identity primary key,
  provenance_ref text not null unique check (length(provenance_ref) between 1 and 512),
  owner_subject text not null check (length(owner_subject) between 1 and 256),
  scope jsonb not null check (jsonb_typeof(scope) = 'object'),
  metrics jsonb not null check (jsonb_typeof(metrics) = 'object'),
  sample_count integer not null check (sample_count >= 0),
  generated_at timestamptz not null default clock_timestamp()
);

create table if not exists nexus.paper_learning_recommendations (
  id uuid primary key default gen_random_uuid(),
  evaluation_id bigint not null references nexus.paper_learning_evaluations(id) on delete restrict,
  owner_subject text not null check (length(owner_subject) between 1 and 256),
  provenance_ref text not null unique check (length(provenance_ref) between 1 and 512),
  recommendation text not null check (length(recommendation) between 1 and 4000),
  rationale jsonb not null check (jsonb_typeof(rationale) = 'object'),
  status text not null default 'PROPOSED' check (status = 'PROPOSED'),
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists paper_learning_signals_recent_idx
  on nexus.paper_learning_signals(symbol, timeframe, created_at desc);
create index if not exists paper_learning_positions_recent_idx
  on nexus.paper_learning_positions(symbol, side, created_at desc);
create index if not exists paper_learning_events_position_idx
  on nexus.paper_learning_events(position_id, created_at);

do $$
declare t text;
begin
  for t in select unnest(array[
    'paper_learning_signals','paper_learning_positions','paper_learning_events',
    'paper_learning_evaluations','paper_learning_recommendations'])
  loop
    execute format('alter table nexus.%I enable row level security', t);
    execute format('alter table nexus.%I force row level security', t);
    execute format('revoke all on table nexus.%I from public,anon,authenticated,service_role', t);
  end loop;
end $$;

create or replace function nexus.reject_paper_learning_mutation()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  -- Only the controlled close RPC may transition a position status; no direct client write.
  if tg_op = 'UPDATE' and current_setting('nexus.paper_learning_internal', true) = 'on' then
    return new;
  end if;
  raise exception 'paper learning history is append-only through service-role RPCs' using errcode = '42501';
end $$;
revoke all on function nexus.reject_paper_learning_mutation() from public,anon,authenticated,service_role;

do $$
declare t text;
begin
  for t in select unnest(array[
    'paper_learning_signals','paper_learning_positions','paper_learning_events',
    'paper_learning_evaluations','paper_learning_recommendations'])
  loop
    execute format('drop trigger if exists reject_paper_learning_mutation on nexus.%I', t);
    execute format('create trigger reject_paper_learning_mutation before update or delete on nexus.%I for each row execute function nexus.reject_paper_learning_mutation()', t);
  end loop;
end $$;

create or replace function nexus.nexus_record_paper_signal(
  p_owner_subject text, p_provenance_ref text, p_task_id uuid, p_symbol text, p_timeframe text,
  p_signal_state text, p_direction text, p_composite numeric, p_risk numeric,
  p_market_context jsonb, p_formula_ids text[], p_strategy_version text, p_engine_version text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_id uuid;
begin
  if p_owner_subject is null or length(trim(p_owner_subject)) not between 1 and 256
    or p_provenance_ref is null or length(trim(p_provenance_ref)) not between 1 and 512
    or jsonb_typeof(p_market_context) is distinct from 'object' then
    raise exception 'paper signal input invalid' using errcode = '22023';
  end if;
  insert into nexus.paper_learning_signals(owner_subject,provenance_ref,task_id,symbol,timeframe,
    signal_state,direction,composite_alpha_score,risk_filter_strength,market_context,formula_ids,
    strategy_version,engine_version)
  values (p_owner_subject,p_provenance_ref,p_task_id,p_symbol,p_timeframe,p_signal_state,p_direction,
    p_composite,p_risk,p_market_context,coalesce(p_formula_ids,'{}'::text[]),p_strategy_version,p_engine_version)
  on conflict (provenance_ref) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from nexus.paper_learning_signals where provenance_ref=p_provenance_ref;
    return jsonb_build_object('status','existing','signal_id',v_id);
  end if;
  return jsonb_build_object('status','recorded','signal_id',v_id);
end $$;
revoke all on function nexus.nexus_record_paper_signal(text,text,uuid,text,text,text,text,numeric,numeric,jsonb,text[],text,text) from public,anon,authenticated;
grant execute on function nexus.nexus_record_paper_signal(text,text,uuid,text,text,text,text,numeric,numeric,jsonb,text[],text,text) to service_role;

create or replace function nexus.nexus_record_paper_position(
  p_owner_subject text, p_signal_id uuid, p_provenance_ref text, p_symbol text, p_side text, p_leverage numeric,
  p_notional numeric, p_initial_margin numeric, p_maintenance_margin numeric, p_liquidation_price numeric,
  p_entry numeric, p_sl numeric, p_tp1 numeric, p_tp2 numeric, p_tp3 numeric, p_raw jsonb
) returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_id uuid;
begin
  if p_owner_subject is null or length(trim(p_owner_subject)) not between 1 and 256
    or p_signal_id is null or not exists (select 1 from nexus.paper_learning_signals
      where id=p_signal_id and owner_subject=p_owner_subject)
    or jsonb_typeof(p_raw) is distinct from 'object' then
    raise exception 'paper position provenance invalid' using errcode = '22023';
  end if;
  insert into nexus.paper_learning_positions(owner_subject,signal_id,provenance_ref,symbol,side,leverage,notional_usd,
    initial_margin_usd,maintenance_margin_usd,liquidation_price,entry_price,stop_loss_price,
    tp1_price,tp2_price,tp3_price,raw_input)
  values (p_owner_subject,p_signal_id,p_provenance_ref,p_symbol,p_side,p_leverage,p_notional,p_initial_margin,
    p_maintenance_margin,p_liquidation_price,p_entry,p_sl,p_tp1,p_tp2,p_tp3,p_raw)
  on conflict (provenance_ref) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from nexus.paper_learning_positions where provenance_ref=p_provenance_ref;
    return jsonb_build_object('status','existing','position_id',v_id);
  end if;
  return jsonb_build_object('status','recorded','position_id',v_id);
end $$;
revoke all on function nexus.nexus_record_paper_position(text,uuid,text,text,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_record_paper_position(text,uuid,text,text,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,jsonb) to service_role;

create or replace function nexus.nexus_record_paper_event(
  p_owner_subject text, p_position_id uuid, p_provenance_ref text, p_event_type text, p_price numeric, p_quantity numeric,
  p_fee numeric, p_slippage numeric, p_funding numeric, p_pnl numeric, p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_id bigint;
begin
  if p_owner_subject is null or length(trim(p_owner_subject)) not between 1 and 256
    or p_position_id is null or not exists (select 1 from nexus.paper_learning_positions
      where id=p_position_id and owner_subject=p_owner_subject)
    or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'paper event provenance invalid' using errcode = '22023';
  end if;
  insert into nexus.paper_learning_events(owner_subject,position_id,provenance_ref,event_type,price,quantity,
    fee_usd,slippage_usd,funding_usd,pnl_usd,payload)
  values (p_owner_subject,p_position_id,p_provenance_ref,p_event_type,p_price,p_quantity,
    coalesce(p_fee,0),coalesce(p_slippage,0),coalesce(p_funding,0),coalesce(p_pnl,0),p_payload)
  on conflict (provenance_ref) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from nexus.paper_learning_events where provenance_ref=p_provenance_ref;
    return jsonb_build_object('status','existing','event_id',v_id);
  end if;
  return jsonb_build_object('status','recorded','event_id',v_id);
end $$;
revoke all on function nexus.nexus_record_paper_event(text,uuid,text,text,numeric,numeric,numeric,numeric,numeric,numeric,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_record_paper_event(text,uuid,text,text,numeric,numeric,numeric,numeric,numeric,numeric,jsonb) to service_role;

create or replace function nexus.nexus_record_paper_evaluation(
  p_owner_subject text, p_provenance_ref text, p_scope jsonb, p_metrics jsonb, p_sample_count integer
) returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_id bigint;
begin
  if p_owner_subject is null or length(trim(p_owner_subject)) not between 1 and 256
    or jsonb_typeof(p_scope) is distinct from 'object' or jsonb_typeof(p_metrics) is distinct from 'object'
    or p_sample_count is null or p_sample_count < 0 then
    raise exception 'paper evaluation input invalid' using errcode = '22023';
  end if;
  insert into nexus.paper_learning_evaluations(owner_subject,provenance_ref,scope,metrics,sample_count)
  values (p_owner_subject,p_provenance_ref,p_scope,p_metrics,p_sample_count)
  on conflict (provenance_ref) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from nexus.paper_learning_evaluations where provenance_ref=p_provenance_ref;
    return jsonb_build_object('status','existing','evaluation_id',v_id);
  end if;
  return jsonb_build_object('status','recorded','evaluation_id',v_id);
end $$;
revoke all on function nexus.nexus_record_paper_evaluation(text,text,jsonb,jsonb,integer) from public,anon,authenticated;
grant execute on function nexus.nexus_record_paper_evaluation(text,text,jsonb,jsonb,integer) to service_role;

create or replace function nexus.nexus_propose_paper_recommendation(
  p_owner_subject text, p_evaluation_id bigint, p_provenance_ref text, p_recommendation text, p_rationale jsonb
) returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_id uuid;
begin
  if p_owner_subject is null or length(trim(p_owner_subject)) not between 1 and 256
    or not exists (select 1 from nexus.paper_learning_evaluations
      where id=p_evaluation_id and owner_subject=p_owner_subject)
    or jsonb_typeof(p_rationale) is distinct from 'object' then
    raise exception 'paper recommendation provenance invalid' using errcode = '22023';
  end if;
  insert into nexus.paper_learning_recommendations(owner_subject,evaluation_id,provenance_ref,
    recommendation,rationale)
  values (p_owner_subject,p_evaluation_id,p_provenance_ref,p_recommendation,p_rationale)
  on conflict (provenance_ref) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from nexus.paper_learning_recommendations where provenance_ref=p_provenance_ref;
    return jsonb_build_object('status','existing','recommendation_id',v_id);
  end if;
  return jsonb_build_object('status','recorded','recommendation_id',v_id);
end $$;
revoke all on function nexus.nexus_propose_paper_recommendation(text,bigint,text,text,jsonb) from public,anon,authenticated;
grant execute on function nexus.nexus_propose_paper_recommendation(text,bigint,text,text,jsonb) to service_role;

-- Controlled status transition. Only status may change; all other columns stay append-only.
create or replace function nexus.nexus_close_paper_position(
  p_owner_subject text, p_position_id uuid, p_status text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_status text;
begin
  if p_owner_subject is null or length(trim(p_owner_subject)) not between 1 and 256 then
    raise exception 'owner subject required' using errcode = '42501';
  end if;
  if p_status not in ('CLOSED','LIQUIDATED') then
    raise exception 'invalid paper position close status' using errcode = '22023';
  end if;
  select status into v_status from nexus.paper_learning_positions
    where id = p_position_id and owner_subject = p_owner_subject for update;
  if v_status is null then
    raise exception 'paper position not found' using errcode = '22023';
  end if;
  if v_status = 'OPEN' then
    perform set_config('nexus.paper_learning_internal', 'on', true);
    update nexus.paper_learning_positions set status = p_status where id = p_position_id;
    perform set_config('nexus.paper_learning_internal', '', true);
  end if;
  return jsonb_build_object('status', 'recorded', 'position_id', p_position_id,
    'position_status', coalesce(v_status, p_status), 'requested_status', p_status);
end $$;
revoke all on function nexus.nexus_close_paper_position(text,uuid,text) from public,anon,authenticated;
grant execute on function nexus.nexus_close_paper_position(text,uuid,text) to service_role;

-- Read-only NEXUS access. Only simulated data is returned; no account/order data exists here.
create or replace function public.nexus_paper_learning_report(
  p_owner_subject text, p_symbol text default null, p_timeframe text default null, p_limit integer default 100
) returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_limit integer := least(greatest(coalesce(p_limit,100),1),500); v_result jsonb;
begin
  if p_owner_subject is null or length(trim(p_owner_subject)) not between 1 and 256 then
    raise exception 'owner subject required' using errcode = '42501';
  end if;
  with closed as (
    select p.*, (select coalesce(sum(e.pnl_usd),0) from nexus.paper_learning_events e
        where e.position_id=p.id and e.event_type in ('TP1','TP2','TP3','SL','LIQUIDATION','FEE')) as net_pnl
    from nexus.paper_learning_positions p
    join nexus.paper_learning_signals s on s.id=p.signal_id
    where p.status <> 'OPEN'
      and p.owner_subject = p_owner_subject
      and s.owner_subject = p_owner_subject
      and (p_symbol is null or p.symbol=p_symbol)
      and (p_timeframe is null or s.timeframe=p_timeframe)
  )
  select jsonb_build_object(
    'owner_scope', 'authenticated-read-only',
    'filters', jsonb_build_object('symbol',p_symbol,'timeframe',p_timeframe,'limit',v_limit),
    'counts', jsonb_build_object(
      'signals',(select count(*) from nexus.paper_learning_signals where owner_subject=p_owner_subject),
      'positions',(select count(*) from nexus.paper_learning_positions where owner_subject=p_owner_subject),
      'events',(select count(*) from nexus.paper_learning_events where owner_subject=p_owner_subject),
      'evaluations',(select count(*) from nexus.paper_learning_evaluations where owner_subject=p_owner_subject),
      'recommendations',(select count(*) from nexus.paper_learning_recommendations where owner_subject=p_owner_subject)),
    'sample_count', (select count(*) from closed),
    'win_rate', (select case when count(*)=0 then null else round(100.0*count(*) filter (where net_pnl>0)/count(*),4) end from closed),
    'expectancy_usd', (select case when count(*)=0 then null else round(avg(net_pnl),6) end from closed),
    'profit_factor', (select case when sum(net_pnl) filter (where net_pnl<0)=0 then null else
      round(abs(sum(net_pnl) filter (where net_pnl>0) / sum(net_pnl) filter (where net_pnl<0)),6) end from closed),
    'max_drawdown_usd', (select coalesce(round(max(a.peak - a.running),6),0) from (
      select b.running, max(b.running) over (order by b.created_at rows between unbounded preceding and current row) as peak
      from (select created_at, sum(net_pnl) over (order by created_at rows between unbounded preceding and current row) as running
        from closed) b) a),
    'by_symbol', (select coalesce(jsonb_object_agg(sym, jsonb_build_object('trades',cnt,'pnl_usd',pnl)),'{}'::jsonb)
      from (select symbol sym, count(*) cnt, round(sum(net_pnl),6) pnl from closed group by symbol) x),
    'by_timeframe', (select coalesce(jsonb_object_agg(tf, jsonb_build_object('trades',cnt,'pnl_usd',pnl)),'{}'::jsonb)
      from (select s.timeframe tf, count(*) cnt, round(sum(c.net_pnl),6) pnl from closed c
        join nexus.paper_learning_signals s on s.id=c.signal_id group by s.timeframe) x),
    'by_side', (select coalesce(jsonb_object_agg(side, jsonb_build_object('trades',cnt,'pnl_usd',pnl)),'{}'::jsonb)
      from (select side, count(*) cnt, round(sum(net_pnl),6) pnl from closed group by side) x),
    'by_strategy', (select coalesce(jsonb_object_agg(strategy_version, jsonb_build_object('trades',cnt,'pnl_usd',pnl)),'{}'::jsonb)
      from (select coalesce(s.strategy_version,'unknown') strategy_version, count(*) cnt,
        round(sum(c.net_pnl),6) pnl from closed c
        join nexus.paper_learning_signals s on s.id=c.signal_id group by coalesce(s.strategy_version,'unknown')) x),
    'by_leverage', (select coalesce(jsonb_object_agg(lev, jsonb_build_object('trades',cnt,'pnl_usd',pnl)),'{}'::jsonb)
      from (select (case when leverage = trunc(leverage) then trunc(leverage)::text
        else trim(to_char(leverage,'FM999999990.99999999')) end) lev,
        count(*) cnt, round(sum(net_pnl),6) pnl from closed group by leverage) x),
    'recent_signals', (select coalesce(jsonb_agg(jsonb_build_object('symbol',x.symbol,'timeframe',x.timeframe,
      'signal_state',x.signal_state,'direction',x.direction,'strategy_version',x.strategy_version,
      'engine_version',x.engine_version,'created_at',x.created_at) order by x.created_at desc),'[]'::jsonb)
      from (select * from nexus.paper_learning_signals where owner_subject=p_owner_subject
        order by created_at desc limit v_limit) x),
    'recent_evaluations', (select coalesce(jsonb_agg(jsonb_build_object('scope',x.scope,'metrics',x.metrics,
      'sample_count',x.sample_count,'generated_at',x.generated_at) order by x.generated_at desc),'[]'::jsonb)
      from (select * from nexus.paper_learning_evaluations where owner_subject=p_owner_subject
        order by generated_at desc limit v_limit) x),
    'recent_recommendations', (select coalesce(jsonb_agg(jsonb_build_object('recommendation',x.recommendation,
      'rationale',x.rationale,'status',x.status,'created_at',x.created_at) order by x.created_at desc),'[]'::jsonb)
      from (select * from nexus.paper_learning_recommendations where owner_subject=p_owner_subject
        order by created_at desc limit v_limit) x)
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.nexus_paper_learning_report(text,text,text,integer) from public,anon;
grant execute on function public.nexus_paper_learning_report(text,text,text,integer) to authenticated,service_role;

commit;
