begin;

create table nexus.quant_ict_schedule_config (
  timeframe text primary key check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,3600,14400,86400,604800)),
  enabled boolean not null default false,
  universe_offset integer not null default 0 check (universe_offset between 0 and 10000),
  priority smallint not null default 10 check (priority between -100 and 100),
  updated_at timestamptz not null default clock_timestamp(),
  check (
    (timeframe='M5' and timeframe_seconds=300) or
    (timeframe='M15' and timeframe_seconds=900) or
    (timeframe='H1' and timeframe_seconds=3600) or
    (timeframe='H4' and timeframe_seconds=14400) or
    (timeframe='D1' and timeframe_seconds=86400) or
    (timeframe='W1' and timeframe_seconds=604800)
  )
);
insert into nexus.quant_ict_schedule_config(timeframe,timeframe_seconds,enabled,priority)
values ('M5',300,true,60),('M15',900,true,50),('H1',3600,true,40),
       ('H4',14400,true,30),('D1',86400,true,20),('W1',604800,true,10)
on conflict (timeframe) do nothing;

create table nexus.quant_ict_scans (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null unique references nexus.tasks(id) on delete restrict,
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  scanned_at timestamptz not null default clock_timestamp(),
  candidate_count integer not null check (candidate_count between 0 and 50),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create table nexus.quant_ict_scan_candidates (
  id bigint generated always as identity primary key,
  scan_id uuid not null references nexus.quant_ict_scans(id) on delete cascade,
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol),
  unique(scan_id,rank),
  unique(timeframe,symbol)
);
create table nexus.quant_ict_scan_results (
  id bigint generated always as identity primary key,
  scan_id uuid not null references nexus.quant_ict_scans(id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT$'),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe),
  unique(timeframe,symbol)
);

create index quant_ict_scans_timeframe_scanned_idx on nexus.quant_ict_scans(timeframe,scanned_at desc);
create index quant_ict_candidates_symbol_idx on nexus.quant_ict_scan_candidates(symbol,created_at desc);
create index quant_ict_results_timeframe_status_idx on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index quant_ict_results_symbol_idx on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
alter table nexus.quant_ict_scans enable row level security;
alter table nexus.quant_ict_scans force row level security;
alter table nexus.quant_ict_scan_candidates enable row level security;
alter table nexus.quant_ict_scan_candidates force row level security;
alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
revoke all on nexus.quant_ict_schedule_config,nexus.quant_ict_scans,nexus.quant_ict_scan_candidates,nexus.quant_ict_scan_results from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scans,nexus.quant_ict_scan_candidates,nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_candidates_id_seq,nexus.quant_ict_scan_results_id_seq to service_role;

create or replace function public.nexus_enqueue_due_ict_scan_tasks(p_now timestamptz default null)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare
 v_now timestamptz := coalesce(p_now,clock_timestamp());
 v_controls nexus.runtime_controls%rowtype;
 v_agent nexus.agents%rowtype;
 v_schedule nexus.quant_ict_schedule_config%rowtype;
 v_boundary timestamptz; v_bar_open timestamptz; v_key text; v_input text;
 v_task_id uuid; v_existing uuid; v_active integer;
 v_enqueued integer:=0; v_seen integer:=0; v_backpressure integer:=0; v_grace integer:=0;
 v_items jsonb:='[]'::jsonb; v_reason text;
begin
 if p_now is not null and abs(extract(epoch from (clock_timestamp()-p_now)))>900 then
  raise exception 'ICT scheduler timestamp outside allowed test window' using errcode='22023';
 end if;
 if not pg_try_advisory_xact_lock(hashtextextended('nexus.quant.ict.scheduler',0)) then
  return jsonb_build_object('status','busy','enqueued',0,'reason','scheduler_lock_held');
 end if;
 select * into v_controls from nexus.runtime_controls where id=true;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric
  or v_controls.max_concurrency<>1 or v_controls.autonomy_stage<>1 then
  v_reason:='runtime_controls_denied';
 end if;
 if v_reason is null then
  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and status='approved'
    and permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1')
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'read_private_account'='false'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
   order by updated_at desc limit 1;
  if not found then v_reason:='quant_agent_not_approved_or_not_proposal_only'; end if;
 end if;
 if v_reason is not null then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-ict-scheduler','quant.ict_scheduler.denied','quant_ict_schedule',null,'denied',
   gen_random_uuid()::text,jsonb_build_object('reason',v_reason));
  return jsonb_build_object('status','blocked','enqueued',0,'reason',v_reason);
 end if;
 for v_schedule in select * from nexus.quant_ict_schedule_config where enabled order by priority desc,timeframe
 loop
  -- Binance weekly candles open on Monday 00:00 UTC (not the Unix epoch weekday).
  if v_schedule.timeframe='W1' then
   v_boundary:=date_trunc('week',v_now at time zone 'UTC') at time zone 'UTC';
  else
   v_boundary:=date_bin(make_interval(secs=>v_schedule.timeframe_seconds),v_now,timestamptz 'epoch');
  end if;
  if v_now<v_boundary+interval '10 seconds' then v_grace:=v_grace+1; continue; end if;
  v_bar_open:=v_boundary-make_interval(secs=>v_schedule.timeframe_seconds);
  v_key:='quant-ict:'||v_schedule.timeframe||':'||to_char(v_bar_open at time zone 'UTC','YYYYMMDDHH24MISS');
  select id into v_existing from nexus.tasks where requested_by='system:ict-scanner' and idempotency_key=v_key;
  if found then v_seen:=v_seen+1; continue; end if;
  select count(*) into v_active from nexus.tasks
   where task_type='quant.analyze' and status in ('queued','claimed','running');
  if v_active>=2 then v_backpressure:=v_backpressure+1; continue; end if;
  v_input:=jsonb_build_object('schema_version','ict-universe-scan.v1','timeframe',v_schedule.timeframe,
   'max_symbols',50,'universe_offset',v_schedule.universe_offset,'min_quote_volume_usd',5000000,'source','nexus.quant.ict.scheduler',
   'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))::text;
  v_task_id:=public.nexus_enqueue_task('quant.analyze'::text,'system:ict-scanner'::text,v_key::text,v_input::text,v_schedule.priority::smallint);
  v_enqueued:=v_enqueued+1;
  v_items:=v_items||jsonb_build_array(jsonb_build_object('task_id',v_task_id,'timeframe',v_schedule.timeframe,
   'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
 end loop;
 if v_enqueued>0 or v_backpressure>0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-ict-scheduler','quant.ict_scheduler.tick','quant_ict_schedule',null,'success',
   gen_random_uuid()::text,jsonb_build_object('enqueued',v_enqueued,'already_scheduled',v_seen,
    'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2));
 end if;
 return jsonb_build_object('status','ok','enqueued',v_enqueued,'already_scheduled',v_seen,
  'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2,'tasks',v_items);
end;
$fn$;

create or replace function public.nexus_store_ict_universe_scan(
 p_task_id uuid,p_worker text,p_fencing_token bigint,p_timeframe text,
 p_candidates jsonb,p_results jsonb,p_scanned_at timestamptz,p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog,nexus
as $fn$
declare v_scan_id uuid; v_bad integer; v_current_offset integer; v_timeframe_seconds integer; v_bar_open timestamptz; v_expected_close timestamptz; v_existing_timeframe text;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then raise exception 'ICT timeframe invalid'; end if;
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50
  or jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results)>50 then
  raise exception 'ICT scan payload must contain at most fifty candidates and results';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.analyze' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and t.input_ref::jsonb->>'schema_version'='ict-universe-scan.v1'
   and a.division_code='04' and a.status='approved' and a.permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1')
   and a.capability_manifest->>'read_public_market'='true'
   and a.capability_manifest->>'run_quant_engine'='true'
   and a.capability_manifest->>'read_private_account'='false'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'ICT scan task lease or agent invalid'; end if;
 select id,timeframe into v_scan_id,v_existing_timeframe from nexus.quant_ict_scans where task_id=p_task_id;
 if found then
  if v_existing_timeframe<>p_timeframe then raise exception 'ICT scan task timeframe conflict'; end if;
  return v_scan_id;
 end if;
 select universe_offset,timeframe_seconds into v_current_offset,v_timeframe_seconds
  from nexus.quant_ict_schedule_config where timeframe=p_timeframe for update;
 if not found then raise exception 'ICT timeframe schedule config missing'; end if;
 select (input_ref::jsonb->>'closed_bar_open')::timestamptz into v_bar_open
  from nexus.tasks where id=p_task_id;
 if not found or v_bar_open is null
  or coalesce((select (input_ref::jsonb->>'universe_offset')::integer from nexus.tasks where id=p_task_id),-1)<>v_current_offset then
  raise exception 'ICT universe cursor or scheduled candle changed before persistence';
 end if;
 v_expected_close:=v_bar_open+make_interval(secs=>v_timeframe_seconds)-interval '1 millisecond';
 select count(*) into v_bad from jsonb_array_elements(p_candidates) c
  where coalesce(c->>'symbol','') !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000
   or coalesce((c->>'rank')::integer,0) not between 1 and 50;
 if v_bad>0 then raise exception 'ICT universe candidate validation failed'; end if;
 select count(*) into v_bad from jsonb_array_elements(p_results) r
  where coalesce(r->>'symbol','') !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce(r->>'status','') not in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')
   or coalesce(r->>'bias','') not in ('BULLISH','BEARISH','NEUTRAL')
   or coalesce((r->>'confluenceScore')::integer,-1) not between 0 and 100
   or (nullif(r->>'closedCandleAt','') is not null and nullif(r->>'closedCandleAt','')::timestamptz<>v_expected_close)
   or not exists(select 1 from jsonb_array_elements(p_candidates) c where c->>'symbol'=r->>'symbol');
 if v_bad>0 then raise exception 'ICT result validation failed'; end if;
 insert into nexus.quant_ict_scans(task_id,timeframe,scanned_at,candidate_count,metadata)
 values(p_task_id,p_timeframe,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_ict_scan_candidates(scan_id,timeframe,symbol,rank,quote_volume_usd)
 select v_scan_id,p_timeframe,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c
 on conflict (timeframe,symbol) do update set scan_id=excluded.scan_id,rank=excluded.rank,
  quote_volume_usd=excluded.quote_volume_usd,created_at=clock_timestamp();
 insert into nexus.quant_ict_scan_results(scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,last_price,closed_candle_at,details)
 select v_scan_id,r->>'symbol',p_timeframe,r->>'status',r->>'bias',coalesce((r->>'confluenceScore')::smallint,0),
  array(select jsonb_array_elements_text(coalesce(r->'setupTypes','[]'::jsonb))),
  nullif(r->>'lastPrice','')::numeric,nullif(r->>'closedCandleAt','')::timestamptz,coalesce(r->'details','{}'::jsonb)
 from jsonb_array_elements(p_results) r
 on conflict (timeframe,symbol) do update set scan_id=excluded.scan_id,status=excluded.status,
  bias=excluded.bias,confluence_score=excluded.confluence_score,setup_types=excluded.setup_types,
  last_price=excluded.last_price,closed_candle_at=excluded.closed_candle_at,
  details=excluded.details,created_at=clock_timestamp();
 update nexus.quant_ict_schedule_config
  set universe_offset=case
       when exists(select 1 from jsonb_array_elements(p_results) r
         where r->'details'->>'reason' in ('BINANCE_RATE_LIMITED','BINANCE_RATE_LIMITED_COOLDOWN'))
        then universe_offset
       when jsonb_array_length(p_candidates)<50 then 0
       else least(universe_offset+50,10000) end,
      updated_at=clock_timestamp()
  where timeframe=p_timeframe;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.ict_scan.persisted','quant_ict_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'timeframe',p_timeframe,
   'candidate_count',jsonb_array_length(p_candidates),'result_count',jsonb_array_length(p_results),
   'signal_count',(select count(*) from jsonb_array_elements(p_results) r where r->>'status'='SIGNAL_READY'),
   'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

create or replace function public.nexus_get_quant_ict_scanner(p_timeframe text,p_limit integer default 500)
returns jsonb
language plpgsql security definer set search_path = pg_catalog,nexus
as $fn$
declare v_seconds integer; v_latest_scan_id uuid; v_latest_scanned_at timestamptz; v_limit integer;
 v_candidate_count integer; v_signal_count integer; v_results jsonb;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then raise exception 'ICT timeframe invalid'; end if;
 select timeframe_seconds into v_seconds from nexus.quant_ict_schedule_config where timeframe=p_timeframe;
 if not found then raise exception 'ICT timeframe schedule config missing'; end if;
 v_limit:=greatest(1,least(coalesce(p_limit,500),500));
 select id,scanned_at into v_latest_scan_id,v_latest_scanned_at
  from nexus.quant_ict_scans where timeframe=p_timeframe order by scanned_at desc limit 1;
 with latest as (
  select r.symbol,r.timeframe,r.status,r.bias,r.confluence_score,r.setup_types,r.last_price,
   r.closed_candle_at,r.details,s.scanned_at,s.id as scan_id,
   case when r.status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED')
      and s.scanned_at<clock_timestamp()-make_interval(secs=>v_seconds*2)
    then 'STALE' else r.status end as display_status
  from nexus.quant_ict_scan_results r
  join nexus.quant_ict_scans s on s.id=r.scan_id
  where r.timeframe=p_timeframe and s.scanned_at>=clock_timestamp()-interval '14 days'
 )
 select count(*),count(*) filter(where display_status='SIGNAL_READY'),
  coalesce(jsonb_agg(jsonb_build_object(
   'symbol',symbol,'timeframe',timeframe,'status',display_status,'bias',bias,
   'confluence_score',confluence_score,'setup_types',setup_types,'last_price',last_price,
   'closed_candle_at',closed_candle_at,'scanned_at',scanned_at,'details',details
  ) order by case when display_status='SIGNAL_READY' then 0 else 1 end,
    confluence_score desc,symbol) filter(where row_number<=v_limit),'[]'::jsonb)
 into v_candidate_count,v_signal_count,v_results
 from (
  select latest.*,row_number() over(order by case when display_status='SIGNAL_READY' then 0 else 1 end,
    confluence_score desc,symbol) as row_number
  from latest
 ) ranked;
 return jsonb_build_object('scan_id',v_latest_scan_id,'timeframe',p_timeframe,
  'scanned_at',v_latest_scanned_at,'candidate_count',coalesce(v_candidate_count,0),
  'signal_count',coalesce(v_signal_count,0),'results',coalesce(v_results,'[]'::jsonb),
  'universe_mode','ROTATING_LATEST_PER_SYMBOL','history_window_days',14);
end;
$fn$;

revoke all on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) to service_role;
revoke all on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_get_quant_ict_scanner(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_get_quant_ict_scanner(text,integer) to service_role;

commit;
),
  rank smallint not null check (rank between 1 and 50),
  quote_volume_usd numeric(30,8) not null check (quote_volume_usd >= 5000000),
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol),
  unique(scan_id,rank),
  unique(timeframe,symbol)
);
create table nexus.quant_ict_scan_results (
  id bigint generated always as identity primary key,
  scan_id uuid not null references nexus.quant_ict_scans(id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT$'),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe),
  unique(timeframe,symbol)
);

create index quant_ict_scans_timeframe_scanned_idx on nexus.quant_ict_scans(timeframe,scanned_at desc);
create index quant_ict_candidates_symbol_idx on nexus.quant_ict_scan_candidates(symbol,created_at desc);
create index quant_ict_results_timeframe_status_idx on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index quant_ict_results_symbol_idx on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
alter table nexus.quant_ict_scans enable row level security;
alter table nexus.quant_ict_scans force row level security;
alter table nexus.quant_ict_scan_candidates enable row level security;
alter table nexus.quant_ict_scan_candidates force row level security;
alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
revoke all on nexus.quant_ict_schedule_config,nexus.quant_ict_scans,nexus.quant_ict_scan_candidates,nexus.quant_ict_scan_results from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scans,nexus.quant_ict_scan_candidates,nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_candidates_id_seq,nexus.quant_ict_scan_results_id_seq to service_role;

create or replace function public.nexus_enqueue_due_ict_scan_tasks(p_now timestamptz default null)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare
 v_now timestamptz := coalesce(p_now,clock_timestamp());
 v_controls nexus.runtime_controls%rowtype;
 v_agent nexus.agents%rowtype;
 v_schedule nexus.quant_ict_schedule_config%rowtype;
 v_boundary timestamptz; v_bar_open timestamptz; v_key text; v_input text;
 v_task_id uuid; v_existing uuid; v_active integer;
 v_enqueued integer:=0; v_seen integer:=0; v_backpressure integer:=0; v_grace integer:=0;
 v_items jsonb:='[]'::jsonb; v_reason text;
begin
 if p_now is not null and abs(extract(epoch from (clock_timestamp()-p_now)))>900 then
  raise exception 'ICT scheduler timestamp outside allowed test window' using errcode='22023';
 end if;
 if not pg_try_advisory_xact_lock(hashtextextended('nexus.quant.ict.scheduler',0)) then
  return jsonb_build_object('status','busy','enqueued',0,'reason','scheduler_lock_held');
 end if;
 select * into v_controls from nexus.runtime_controls where id=true;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric
  or v_controls.max_concurrency<>1 or v_controls.autonomy_stage<>1 then
  v_reason:='runtime_controls_denied';
 end if;
 if v_reason is null then
  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and status='approved'
    and permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1')
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'read_private_account'='false'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
   order by updated_at desc limit 1;
  if not found then v_reason:='quant_agent_not_approved_or_not_proposal_only'; end if;
 end if;
 if v_reason is not null then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-ict-scheduler','quant.ict_scheduler.denied','quant_ict_schedule',null,'denied',
   gen_random_uuid()::text,jsonb_build_object('reason',v_reason));
  return jsonb_build_object('status','blocked','enqueued',0,'reason',v_reason);
 end if;
 for v_schedule in select * from nexus.quant_ict_schedule_config where enabled order by priority desc,timeframe
 loop
  -- Binance weekly candles open on Monday 00:00 UTC (not the Unix epoch weekday).
  if v_schedule.timeframe='W1' then
   v_boundary:=date_trunc('week',v_now at time zone 'UTC') at time zone 'UTC';
  else
   v_boundary:=date_bin(make_interval(secs=>v_schedule.timeframe_seconds),v_now,timestamptz 'epoch');
  end if;
  if v_now<v_boundary+interval '10 seconds' then v_grace:=v_grace+1; continue; end if;
  v_bar_open:=v_boundary-make_interval(secs=>v_schedule.timeframe_seconds);
  v_key:='quant-ict:'||v_schedule.timeframe||':'||to_char(v_bar_open at time zone 'UTC','YYYYMMDDHH24MISS');
  select id into v_existing from nexus.tasks where requested_by='system:ict-scanner' and idempotency_key=v_key;
  if found then v_seen:=v_seen+1; continue; end if;
  select count(*) into v_active from nexus.tasks
   where task_type='quant.analyze' and status in ('queued','claimed','running');
  if v_active>=2 then v_backpressure:=v_backpressure+1; continue; end if;
  v_input:=jsonb_build_object('schema_version','ict-universe-scan.v1','timeframe',v_schedule.timeframe,
   'max_symbols',50,'universe_offset',v_schedule.universe_offset,'min_quote_volume_usd',5000000,'source','nexus.quant.ict.scheduler',
   'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))::text;
  v_task_id:=public.nexus_enqueue_task('quant.analyze'::text,'system:ict-scanner'::text,v_key::text,v_input::text,v_schedule.priority::smallint);
  v_enqueued:=v_enqueued+1;
  v_items:=v_items||jsonb_build_array(jsonb_build_object('task_id',v_task_id,'timeframe',v_schedule.timeframe,
   'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
 end loop;
 if v_enqueued>0 or v_backpressure>0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-ict-scheduler','quant.ict_scheduler.tick','quant_ict_schedule',null,'success',
   gen_random_uuid()::text,jsonb_build_object('enqueued',v_enqueued,'already_scheduled',v_seen,
    'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2));
 end if;
 return jsonb_build_object('status','ok','enqueued',v_enqueued,'already_scheduled',v_seen,
  'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2,'tasks',v_items);
end;
$fn$;

create or replace function public.nexus_store_ict_universe_scan(
 p_task_id uuid,p_worker text,p_fencing_token bigint,p_timeframe text,
 p_candidates jsonb,p_results jsonb,p_scanned_at timestamptz,p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog,nexus
as $fn$
declare v_scan_id uuid; v_bad integer; v_current_offset integer; v_timeframe_seconds integer; v_bar_open timestamptz; v_expected_close timestamptz; v_existing_timeframe text;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then raise exception 'ICT timeframe invalid'; end if;
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50
  or jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results)>50 then
  raise exception 'ICT scan payload must contain at most fifty candidates and results';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.analyze' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and t.input_ref::jsonb->>'schema_version'='ict-universe-scan.v1'
   and a.division_code='04' and a.status='approved' and a.permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1')
   and a.capability_manifest->>'read_public_market'='true'
   and a.capability_manifest->>'run_quant_engine'='true'
   and a.capability_manifest->>'read_private_account'='false'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'ICT scan task lease or agent invalid'; end if;
 select id,timeframe into v_scan_id,v_existing_timeframe from nexus.quant_ict_scans where task_id=p_task_id;
 if found then
  if v_existing_timeframe<>p_timeframe then raise exception 'ICT scan task timeframe conflict'; end if;
  return v_scan_id;
 end if;
 select universe_offset,timeframe_seconds into v_current_offset,v_timeframe_seconds
  from nexus.quant_ict_schedule_config where timeframe=p_timeframe for update;
 if not found then raise exception 'ICT timeframe schedule config missing'; end if;
 select (input_ref::jsonb->>'closed_bar_open')::timestamptz into v_bar_open
  from nexus.tasks where id=p_task_id;
 if not found or v_bar_open is null
  or coalesce((select (input_ref::jsonb->>'universe_offset')::integer from nexus.tasks where id=p_task_id),-1)<>v_current_offset then
  raise exception 'ICT universe cursor or scheduled candle changed before persistence';
 end if;
 v_expected_close:=v_bar_open+make_interval(secs=>v_timeframe_seconds)-interval '1 millisecond';
 select count(*) into v_bad from jsonb_array_elements(p_candidates) c
  where coalesce(c->>'symbol','') !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000
   or coalesce((c->>'rank')::integer,0) not between 1 and 50;
 if v_bad>0 then raise exception 'ICT universe candidate validation failed'; end if;
 select count(*) into v_bad from jsonb_array_elements(p_results) r
  where coalesce(r->>'symbol','') !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce(r->>'status','') not in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')
   or coalesce(r->>'bias','') not in ('BULLISH','BEARISH','NEUTRAL')
   or coalesce((r->>'confluenceScore')::integer,-1) not between 0 and 100
   or (nullif(r->>'closedCandleAt','') is not null and nullif(r->>'closedCandleAt','')::timestamptz<>v_expected_close)
   or not exists(select 1 from jsonb_array_elements(p_candidates) c where c->>'symbol'=r->>'symbol');
 if v_bad>0 then raise exception 'ICT result validation failed'; end if;
 insert into nexus.quant_ict_scans(task_id,timeframe,scanned_at,candidate_count,metadata)
 values(p_task_id,p_timeframe,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_ict_scan_candidates(scan_id,timeframe,symbol,rank,quote_volume_usd)
 select v_scan_id,p_timeframe,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c
 on conflict (timeframe,symbol) do update set scan_id=excluded.scan_id,rank=excluded.rank,
  quote_volume_usd=excluded.quote_volume_usd,created_at=clock_timestamp();
 insert into nexus.quant_ict_scan_results(scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,last_price,closed_candle_at,details)
 select v_scan_id,r->>'symbol',p_timeframe,r->>'status',r->>'bias',coalesce((r->>'confluenceScore')::smallint,0),
  array(select jsonb_array_elements_text(coalesce(r->'setupTypes','[]'::jsonb))),
  nullif(r->>'lastPrice','')::numeric,nullif(r->>'closedCandleAt','')::timestamptz,coalesce(r->'details','{}'::jsonb)
 from jsonb_array_elements(p_results) r
 on conflict (timeframe,symbol) do update set scan_id=excluded.scan_id,status=excluded.status,
  bias=excluded.bias,confluence_score=excluded.confluence_score,setup_types=excluded.setup_types,
  last_price=excluded.last_price,closed_candle_at=excluded.closed_candle_at,
  details=excluded.details,created_at=clock_timestamp();
 update nexus.quant_ict_schedule_config
  set universe_offset=case
       when exists(select 1 from jsonb_array_elements(p_results) r
         where r->'details'->>'reason' in ('BINANCE_RATE_LIMITED','BINANCE_RATE_LIMITED_COOLDOWN'))
        then universe_offset
       when jsonb_array_length(p_candidates)<50 then 0
       else least(universe_offset+50,10000) end,
      updated_at=clock_timestamp()
  where timeframe=p_timeframe;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.ict_scan.persisted','quant_ict_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'timeframe',p_timeframe,
   'candidate_count',jsonb_array_length(p_candidates),'result_count',jsonb_array_length(p_results),
   'signal_count',(select count(*) from jsonb_array_elements(p_results) r where r->>'status'='SIGNAL_READY'),
   'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

create or replace function public.nexus_get_quant_ict_scanner(p_timeframe text,p_limit integer default 500)
returns jsonb
language plpgsql security definer set search_path = pg_catalog,nexus
as $fn$
declare v_seconds integer; v_latest_scan_id uuid; v_latest_scanned_at timestamptz; v_limit integer;
 v_candidate_count integer; v_signal_count integer; v_results jsonb;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then raise exception 'ICT timeframe invalid'; end if;
 select timeframe_seconds into v_seconds from nexus.quant_ict_schedule_config where timeframe=p_timeframe;
 if not found then raise exception 'ICT timeframe schedule config missing'; end if;
 v_limit:=greatest(1,least(coalesce(p_limit,500),500));
 select id,scanned_at into v_latest_scan_id,v_latest_scanned_at
  from nexus.quant_ict_scans where timeframe=p_timeframe order by scanned_at desc limit 1;
 with latest as (
  select r.symbol,r.timeframe,r.status,r.bias,r.confluence_score,r.setup_types,r.last_price,
   r.closed_candle_at,r.details,s.scanned_at,s.id as scan_id,
   case when r.status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED')
      and s.scanned_at<clock_timestamp()-make_interval(secs=>v_seconds*2)
    then 'STALE' else r.status end as display_status
  from nexus.quant_ict_scan_results r
  join nexus.quant_ict_scans s on s.id=r.scan_id
  where r.timeframe=p_timeframe and s.scanned_at>=clock_timestamp()-interval '14 days'
 )
 select count(*),count(*) filter(where display_status='SIGNAL_READY'),
  coalesce(jsonb_agg(jsonb_build_object(
   'symbol',symbol,'timeframe',timeframe,'status',display_status,'bias',bias,
   'confluence_score',confluence_score,'setup_types',setup_types,'last_price',last_price,
   'closed_candle_at',closed_candle_at,'scanned_at',scanned_at,'details',details
  ) order by case when display_status='SIGNAL_READY' then 0 else 1 end,
    confluence_score desc,symbol) filter(where row_number<=v_limit),'[]'::jsonb)
 into v_candidate_count,v_signal_count,v_results
 from (
  select latest.*,row_number() over(order by case when display_status='SIGNAL_READY' then 0 else 1 end,
    confluence_score desc,symbol) as row_number
  from latest
 ) ranked;
 return jsonb_build_object('scan_id',v_latest_scan_id,'timeframe',p_timeframe,
  'scanned_at',v_latest_scanned_at,'candidate_count',coalesce(v_candidate_count,0),
  'signal_count',coalesce(v_signal_count,0),'results',coalesce(v_results,'[]'::jsonb),
  'universe_mode','ROTATING_LATEST_PER_SYMBOL','history_window_days',14);
end;
$fn$;

revoke all on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) to service_role;
revoke all on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_get_quant_ict_scanner(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_get_quant_ict_scanner(text,integer) to service_role;

commit;
