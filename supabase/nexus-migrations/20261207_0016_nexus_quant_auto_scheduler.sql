-- Proposal-only automatic Quant task production on the canonical NEXUS worker.
-- Creates quant.analyze tasks only; never enables Paper, Testnet, live orders or withdrawals.
begin;

create table nexus.quant_schedule_config (
  schedule_key text primary key check (schedule_key ~ '^quant-[a-z0-9-]{2,60}$'),
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT$'),
  timeframe text not null check (timeframe in ('M5','M15','M30','H1','H4','D1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,1800,3600,14400,86400)),
  enabled boolean not null default false,
  priority smallint not null default 10 check (priority between -100 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(symbol,timeframe),
  check (
    (timeframe='M5' and timeframe_seconds=300) or
    (timeframe='M15' and timeframe_seconds=900) or
    (timeframe='M30' and timeframe_seconds=1800) or
    (timeframe='H1' and timeframe_seconds=3600) or
    (timeframe='H4' and timeframe_seconds=14400) or
    (timeframe='D1' and timeframe_seconds=86400)
  )
);
alter table nexus.quant_schedule_config enable row level security;
alter table nexus.quant_schedule_config force row level security;
revoke all on table nexus.quant_schedule_config from public,anon,authenticated,service_role;
comment on table nexus.quant_schedule_config is
  'Private allowlisted symbols/timeframes for proposal-only automatic Quant analysis. Worker accesses through a service-role-only RPC.';

-- A deliberately small BTC/ETH M5 pilot. Applying this migration does not
-- activate production by itself; the migration and Edge Function must be
-- separately reviewed and deployed together.
insert into nexus.quant_schedule_config
  (schedule_key,symbol,timeframe,timeframe_seconds,enabled,priority)
values
  ('quant-btc-m5','BTCUSDT','M5',300,true,20),
  ('quant-eth-m5','ETHUSDT','M5',300,true,10)
on conflict (schedule_key) do nothing;

create or replace function public.nexus_enqueue_due_quant_tasks(p_now timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, nexus
as $function$
declare
  v_now timestamptz := coalesce(p_now,clock_timestamp());
  v_controls nexus.runtime_controls%rowtype;
  v_agent nexus.agents%rowtype;
  v_schedule nexus.quant_schedule_config%rowtype;
  v_boundary timestamptz;
  v_bar_open timestamptz;
  v_key text;
  v_input text;
  v_task_id uuid;
  v_existing uuid;
  v_active integer;
  v_enqueued integer := 0;
  v_seen integer := 0;
  v_backpressure integer := 0;
  v_grace integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_blocked_reason text;
begin
  -- p_now exists only to make the closed-candle boundary deterministic in
  -- disposable SQL tests. The worker never supplies it; bound it to 15 minutes.
  if p_now is not null and abs(extract(epoch from (clock_timestamp()-p_now))) > 900 then
    raise exception 'scheduler timestamp outside allowed test window' using errcode='22023';
  end if;

  if not pg_try_advisory_xact_lock(hashtextextended('nexus.quant.scheduler',0)) then
    return jsonb_build_object('status','busy','enqueued',0,'reason','scheduler_lock_held');
  end if;

  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric
     or v_controls.max_concurrency <> 1 or v_controls.autonomy_stage <> 1 then
    v_blocked_reason := 'runtime_controls_denied';
  end if;

  if v_blocked_reason is null then
    select * into v_agent
      from nexus.agents
     where division_code='04' and name='Quant Trading Agent'
       and status='approved'
       and capability_manifest->>'read_public_market'='true'
       and capability_manifest->>'run_quant_engine'='true'
       and capability_manifest->>'execute_trade'='false'
       and capability_manifest->>'withdraw'='false'
     order by updated_at desc
     limit 1;
    if not found then v_blocked_reason := 'quant_agent_not_approved_or_not_proposal_only'; end if;
  end if;

  if v_blocked_reason is not null then
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    values('worker','nexus-quant-scheduler','quant.scheduler.denied','quant_schedule',null,'denied',
      gen_random_uuid()::text,jsonb_build_object('reason',v_blocked_reason));
    return jsonb_build_object('status','blocked','enqueued',0,'reason',v_blocked_reason);
  end if;

  for v_schedule in
    select * from nexus.quant_schedule_config
     where enabled
     order by priority desc,symbol,timeframe
  loop
    v_boundary := date_bin(make_interval(secs=>v_schedule.timeframe_seconds),v_now,timestamptz 'epoch');

    -- Wait ten seconds after a timeframe boundary so the exchange has time to
    -- publish the final OHLCV candle. Only the immediately preceding closed bar
    -- is ever submitted to the Quant agent.
    if v_now < v_boundary + interval '10 seconds' then
      v_grace := v_grace + 1;
      continue;
    end if;

    v_bar_open := v_boundary - make_interval(secs=>v_schedule.timeframe_seconds);
    v_key := 'quant-auto:'||v_schedule.symbol||':'||v_schedule.timeframe||':'||
      to_char(v_bar_open at time zone 'UTC','YYYYMMDDHH24MISS');

    select id into v_existing from nexus.tasks
     where requested_by='system:quant-scheduler' and idempotency_key=v_key;
    if found then
      v_seen := v_seen + 1;
      continue;
    end if;

    select count(*) into v_active from nexus.tasks
     where task_type='quant.analyze' and status in ('queued','claimed','running');
    if v_active >= 2 then
      v_backpressure := v_backpressure + 1;
      continue;
    end if;

    v_input := jsonb_build_object(
      'symbol',v_schedule.symbol,
      'timeframe',v_schedule.timeframe,
      'source','nexus.quant.scheduler',
      'schedule_key',v_schedule.schedule_key,
      'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
    )::text;

    v_task_id := public.nexus_enqueue_task(
      'quant.analyze','system:quant-scheduler',v_key,v_input,v_schedule.priority
    );
    v_enqueued := v_enqueued + 1;
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'task_id',v_task_id,'symbol',v_schedule.symbol,'timeframe',v_schedule.timeframe,
      'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
    ));
  end loop;

  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-quant-scheduler','quant.scheduler.tick','quant_schedule',null,'success',
    gen_random_uuid()::text,jsonb_build_object(
      'enqueued',v_enqueued,'already_scheduled',v_seen,
      'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,
      'active_quant_limit',2,'configured_symbols',(
        select count(*) from nexus.quant_schedule_config where enabled
      )
    ));

  return jsonb_build_object(
    'status','ok','enqueued',v_enqueued,'already_scheduled',v_seen,
    'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,
    'active_quant_limit',2,'tasks',v_items
  );
end;
$function$;

revoke all on function public.nexus_enqueue_due_quant_tasks(timestamptz) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_due_quant_tasks(timestamptz) to service_role;

commit;
