begin;

create table if not exists nexus.quant_universe_scans (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null unique references nexus.tasks(id) on delete restrict,
  source text not null default 'binance_usdm_public',
  scanned_at timestamptz not null default clock_timestamp(),
  candidate_count integer not null check (candidate_count between 0 and 50),
  timeframe text not null default 'M5' check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create table if not exists nexus.quant_universe_scan_candidates (
  id bigint generated always as identity primary key,
  scan_id uuid not null references nexus.quant_universe_scans(id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT$'),
  rank smallint not null check (rank between 1 and 50),
  quote_volume_usd numeric(30,8) not null check (quote_volume_usd >= 5000000),
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id, symbol),
  unique(scan_id, rank)
);
create table if not exists nexus.quant_ict_scan_results (
  id bigint generated always as identity primary key,
  scan_id uuid not null references nexus.quant_universe_scans(id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT  on nexus.quant_universe_scans(scanned_at desc);
create index if not exists quant_universe_candidates_symbol_idx
  on nexus.quant_universe_scan_candidates(symbol, created_at desc);

alter table nexus.quant_universe_scans enable row level security;
alter table nexus.quant_universe_scans force row level security;
alter table nexus.quant_universe_scan_candidates enable row level security;
alter table nexus.quant_universe_scan_candidates force row level security;
revoke all on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates from public, anon, authenticated;
grant select, insert, update, delete on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates to service_role;
grant usage, select on sequence nexus.quant_universe_scan_candidates_id_seq to service_role;

create or replace function public.nexus_enqueue_task(
 p_task_type text, p_requested_by text, p_idempotency_key text,
 p_input_ref text default null, p_priority smallint default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
   raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0'
    and status='approved' and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
  limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_task_type='quant.analyze' and (p_input_ref is null or octet_length(p_input_ref)>2048) then
    raise exception 'quant input required or too large';
  end if;
  if p_task_type='quant.universe_scan' and (
    p_input_ref is null or octet_length(p_input_ref)>1024
    or coalesce((p_input_ref::jsonb)->>'schema_version','') not in ('binance-universe-scan.v1','ict-universe-scan.v1')
    or ((p_input_ref::jsonb)->>'schema_version'='ict-universe-scan.v1' and (
      coalesce((p_input_ref::jsonb)->>'timeframe','') not in ('M5','M15','H1','H4','D1','W1')
      or coalesce((p_input_ref::jsonb)->>'max_symbols','')<>'50'
    ))
  ) then raise exception 'universe scan input invalid'; end if;
 end if;
 insert into nexus.tasks as existing
  (task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values (p_task_type,p_requested_by,v_agent_id,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end;
$fn$;

create or replace function public.nexus_claim_task(p_worker text, p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype;
 v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer) else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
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
       and a.permission_profile_id='quant-proposal-only-v1'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false'
       and a.capability_manifest->>'paper_trade'='false'
       and a.capability_manifest->>'withdraw'='false'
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
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end;
$fn$;

create or replace function public.nexus_store_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint,
 p_candidates jsonb, p_scanned_at timestamptz, p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer;
begin
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50 then
  raise exception 'universe candidates must be an array of at most fifty';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'universe scan task lease or agent invalid'; end if;
 select count(*) into v_count from jsonb_array_elements(p_candidates) c
  where coalesce(c->>'symbol','') !~ '^[A-Z0-9]{2,15}USDT;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;


-- Timeframe-aware ICT scan persistence is tied to the same task lease/fencing contract.
create or replace function public.nexus_store_ict_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint, p_timeframe text,
 p_candidates jsonb, p_results jsonb, p_scanned_at timestamptz,
 p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer; v_bad integer;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then
  raise exception 'ICT timeframe invalid';
 end if;
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50
  or jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results)>50 then
  raise exception 'ICT scan payload must contain at most fifty candidates and results';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'read_public_market'='true'
   and a.capability_manifest->>'run_quant_engine'='true'
   and a.capability_manifest->>'propose_signal'='true'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'ICT scan task lease or agent invalid'; end if;

 select count(*) into v_bad from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;
),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe)
);
create table if not exists nexus.quant_ict_schedule_config (
  timeframe text primary key check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,3600,14400,86400,604800)),
  enabled boolean not null default false,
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

create index if not exists quant_ict_scan_results_timeframe_status_idx
  on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index if not exists quant_ict_scan_results_symbol_idx
  on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
revoke all on nexus.quant_ict_scan_results,nexus.quant_ict_schedule_config from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_results_id_seq to service_role;

create index if not exists quant_universe_scans_scanned_at_idx
  on nexus.quant_universe_scans(scanned_at desc);
create index if not exists quant_universe_candidates_symbol_idx
  on nexus.quant_universe_scan_candidates(symbol, created_at desc);

alter table nexus.quant_universe_scans enable row level security;
alter table nexus.quant_universe_scans force row level security;
alter table nexus.quant_universe_scan_candidates enable row level security;
alter table nexus.quant_universe_scan_candidates force row level security;
revoke all on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates from public, anon, authenticated;
grant select, insert, update, delete on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates to service_role;
grant usage, select on sequence nexus.quant_universe_scan_candidates_id_seq to service_role;

create or replace function public.nexus_enqueue_task(
 p_task_type text, p_requested_by text, p_idempotency_key text,
 p_input_ref text default null, p_priority smallint default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
   raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0'
    and status='approved' and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
  limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_task_type='quant.analyze' and (p_input_ref is null or octet_length(p_input_ref)>2048) then
    raise exception 'quant input required or too large';
  end if;
  if p_task_type='quant.universe_scan' and (
    p_input_ref is null or octet_length(p_input_ref)>1024
    or (p_input_ref::jsonb)->>'schema_version' not in ('binance-universe-scan.v1','ict-universe-scan.v1')
  ) then raise exception 'universe scan input invalid'; end if;
 end if;
 insert into nexus.tasks as existing
  (task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values (p_task_type,p_requested_by,v_agent_id,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end;
$fn$;

create or replace function public.nexus_claim_task(p_worker text, p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype;
 v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer) else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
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
       and a.permission_profile_id='quant-proposal-only-v1'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false'
       and a.capability_manifest->>'paper_trade'='false'
       and a.capability_manifest->>'withdraw'='false'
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
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end;
$fn$;

create or replace function public.nexus_store_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint,
 p_candidates jsonb, p_scanned_at timestamptz, p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer;
begin
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50 then
  raise exception 'universe candidates must be an array of at most fifty';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'universe scan task lease or agent invalid'; end if;
 select count(*) into v_count from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;

   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000
   or coalesce((c->>'rank')::integer,0) not between 1 and 50;
 if v_bad>0 then raise exception 'ICT universe candidate validation failed'; end if;

 select count(*) into v_bad from jsonb_array_elements(p_results) r
  where r->>'symbol' !~ '^[A-Z0-9]{2,15}USDT(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;
),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe)
);
create table if not exists nexus.quant_ict_schedule_config (
  timeframe text primary key check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,3600,14400,86400,604800)),
  enabled boolean not null default false,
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

create index if not exists quant_ict_scan_results_timeframe_status_idx
  on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index if not exists quant_ict_scan_results_symbol_idx
  on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
revoke all on nexus.quant_ict_scan_results,nexus.quant_ict_schedule_config from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_results_id_seq to service_role;

create index if not exists quant_universe_scans_scanned_at_idx
  on nexus.quant_universe_scans(scanned_at desc);
create index if not exists quant_universe_candidates_symbol_idx
  on nexus.quant_universe_scan_candidates(symbol, created_at desc);

alter table nexus.quant_universe_scans enable row level security;
alter table nexus.quant_universe_scans force row level security;
alter table nexus.quant_universe_scan_candidates enable row level security;
alter table nexus.quant_universe_scan_candidates force row level security;
revoke all on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates from public, anon, authenticated;
grant select, insert, update, delete on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates to service_role;
grant usage, select on sequence nexus.quant_universe_scan_candidates_id_seq to service_role;

create or replace function public.nexus_enqueue_task(
 p_task_type text, p_requested_by text, p_idempotency_key text,
 p_input_ref text default null, p_priority smallint default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
   raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0'
    and status='approved' and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
  limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_task_type='quant.analyze' and (p_input_ref is null or octet_length(p_input_ref)>2048) then
    raise exception 'quant input required or too large';
  end if;
  if p_task_type='quant.universe_scan' and (
    p_input_ref is null or octet_length(p_input_ref)>1024
    or (p_input_ref::jsonb)->>'schema_version' not in ('binance-universe-scan.v1','ict-universe-scan.v1')
  ) then raise exception 'universe scan input invalid'; end if;
 end if;
 insert into nexus.tasks as existing
  (task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values (p_task_type,p_requested_by,v_agent_id,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end;
$fn$;

create or replace function public.nexus_claim_task(p_worker text, p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype;
 v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer) else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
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
       and a.permission_profile_id='quant-proposal-only-v1'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false'
       and a.capability_manifest->>'paper_trade'='false'
       and a.capability_manifest->>'withdraw'='false'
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
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end;
$fn$;

create or replace function public.nexus_store_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint,
 p_candidates jsonb, p_scanned_at timestamptz, p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer;
begin
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50 then
  raise exception 'universe candidates must be an array of at most fifty';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'universe scan task lease or agent invalid'; end if;
 select count(*) into v_count from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;

   or r->>'status' not in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')
   or r->>'bias' not in ('BULLISH','BEARISH','NEUTRAL')
   or coalesce((r->>'confluenceScore')::integer,-1) not between 0 and 100
   or not exists(select 1 from jsonb_array_elements(p_candidates) c where c->>'symbol'=r->>'symbol');
 if v_bad>0 then raise exception 'ICT result validation failed'; end if;

 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,timeframe,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),p_timeframe,coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.quant_ict_scan_results(scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,last_price,closed_candle_at,details)
 select v_scan_id,r->>'symbol',p_timeframe,r->>'status',r->>'bias',
  coalesce((r->>'confluenceScore')::smallint,0),
  array(select jsonb_array_elements_text(coalesce(r->'setupTypes','[]'::jsonb))),
  nullif(r->>'lastPrice','')::numeric,
  nullif(r->>'closedCandleAt','')::timestamptz,
  coalesce(r->'details','{}'::jsonb)
 from jsonb_array_elements(p_results) r;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.ict_scan.persisted','quant_ict_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'timeframe',p_timeframe,
   'candidate_count',jsonb_array_length(p_candidates),'result_count',jsonb_array_length(p_results),
   'signal_count',(select count(*) from jsonb_array_elements(p_results) r where r->>'status'='SIGNAL_READY'),
   'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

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
 v_enqueued integer := 0; v_seen integer := 0; v_backpressure integer := 0; v_grace integer := 0;
 v_items jsonb := '[]'::jsonb; v_reason text;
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
  v_reason := 'runtime_controls_denied';
 end if;
 if v_reason is null then
  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and status='approved'
    and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'propose_signal'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
   order by updated_at desc limit 1;
  if not found then v_reason := 'quant_agent_not_approved_or_not_proposal_only'; end if;
 end if;
 if v_reason is not null then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-ict-scheduler','quant.ict_scheduler.denied','quant_ict_schedule',null,'denied',
   gen_random_uuid()::text,jsonb_build_object('reason',v_reason));
  return jsonb_build_object('status','blocked','enqueued',0,'reason',v_reason);
 end if;
 for v_schedule in select * from nexus.quant_ict_schedule_config where enabled order by priority desc,timeframe
 loop
  v_boundary := date_bin(make_interval(secs=>v_schedule.timeframe_seconds),v_now,timestamptz 'epoch');
  if v_now < v_boundary + interval '10 seconds' then
   v_grace := v_grace + 1;
   continue;
  end if;
  v_bar_open := v_boundary - make_interval(secs=>v_schedule.timeframe_seconds);
  v_key := 'quant-ict:'||v_schedule.timeframe||':'||to_char(v_bar_open at time zone 'UTC','YYYYMMDDHH24MISS');
  select id into v_existing from nexus.tasks
   where requested_by='system:ict-scanner' and idempotency_key=v_key;
  if found then v_seen := v_seen + 1; continue; end if;
  select count(*) into v_active from nexus.tasks
   where task_type in ('quant.analyze','quant.universe_scan') and status in ('queued','claimed','running');
  if v_active>=2 then v_backpressure := v_backpressure + 1; continue; end if;
  v_input := jsonb_build_object(
   'schema_version','ict-universe-scan.v1','timeframe',v_schedule.timeframe,
   'max_symbols',50,'min_quote_volume_usd',5000000,
   'source','nexus.quant.ict.scheduler',
   'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
  )::text;
  v_task_id := public.nexus_enqueue_task(
   'quant.universe_scan','system:ict-scanner',v_key,v_input,v_schedule.priority
  );
  v_enqueued := v_enqueued + 1;
  v_items := v_items || jsonb_build_array(jsonb_build_object(
   'task_id',v_task_id,'timeframe',v_schedule.timeframe,'closed_bar_open',
   to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
  ));
 end loop;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker','nexus-ict-scheduler','quant.ict_scheduler.tick','quant_ict_schedule',null,'success',
  gen_random_uuid()::text,jsonb_build_object('enqueued',v_enqueued,'already_scheduled',v_seen,
   'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2));
 return jsonb_build_object('status','ok','enqueued',v_enqueued,'already_scheduled',v_seen,
  'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2,'tasks',v_items);
end;
$fn$;

create or replace function public.nexus_get_quant_ict_scanner(p_timeframe text default 'M5',p_limit integer default 50)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_result jsonb;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then
  raise exception 'ICT timeframe invalid' using errcode='22023';
 end if;
 select id into v_scan_id from nexus.quant_universe_scans
  where timeframe=p_timeframe order by scanned_at desc limit 1;
 if v_scan_id is null then
  return jsonb_build_object('timeframe',p_timeframe,'scan_id',null,'scanned_at',null,
   'candidate_count',0,'signal_count',0,'results','[]'::jsonb);
 end if;
 select jsonb_build_object(
  'timeframe',s.timeframe,'scan_id',s.id,'scanned_at',s.scanned_at,
  'candidate_count',s.candidate_count,
  'signal_count',(select count(*) from nexus.quant_ict_scan_results r
    where r.scan_id=s.id and r.status='SIGNAL_READY'),
  'results',coalesce((
    select jsonb_agg(jsonb_build_object(
      'symbol',r.symbol,'status',r.status,'bias',r.bias,'confluence_score',r.confluence_score,
      'setup_types',r.setup_types,'last_price',r.last_price,'closed_candle_at',r.closed_candle_at,
      'details',r.details
    ) order by case when r.status='SIGNAL_READY' then 0 else 1 end,r.confluence_score desc,r.symbol)
    from (
      select * from nexus.quant_ict_scan_results
       where scan_id=s.id and timeframe=s.timeframe
       order by case when status='SIGNAL_READY' then 0 else 1 end,confluence_score desc,symbol
       limit greatest(1,least(coalesce(p_limit,50),50))
    ) r
  ),'[]'::jsonb)
 ) into v_result
 from nexus.quant_universe_scans s
 where s.id=v_scan_id;
 return v_result;
end;
$fn$;

revoke all on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) to service_role;
revoke all on function public.nexus_get_quant_ict_scanner(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_get_quant_ict_scanner(text,integer) to service_role;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;
),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe)
);
create table if not exists nexus.quant_ict_schedule_config (
  timeframe text primary key check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,3600,14400,86400,604800)),
  enabled boolean not null default false,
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

create index if not exists quant_ict_scan_results_timeframe_status_idx
  on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index if not exists quant_ict_scan_results_symbol_idx
  on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
revoke all on nexus.quant_ict_scan_results,nexus.quant_ict_schedule_config from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_results_id_seq to service_role;

create index if not exists quant_universe_scans_scanned_at_idx
  on nexus.quant_universe_scans(scanned_at desc);
create index if not exists quant_universe_candidates_symbol_idx
  on nexus.quant_universe_scan_candidates(symbol, created_at desc);

alter table nexus.quant_universe_scans enable row level security;
alter table nexus.quant_universe_scans force row level security;
alter table nexus.quant_universe_scan_candidates enable row level security;
alter table nexus.quant_universe_scan_candidates force row level security;
revoke all on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates from public, anon, authenticated;
grant select, insert, update, delete on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates to service_role;
grant usage, select on sequence nexus.quant_universe_scan_candidates_id_seq to service_role;

create or replace function public.nexus_enqueue_task(
 p_task_type text, p_requested_by text, p_idempotency_key text,
 p_input_ref text default null, p_priority smallint default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
   raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0'
    and status='approved' and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
  limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_task_type='quant.analyze' and (p_input_ref is null or octet_length(p_input_ref)>2048) then
    raise exception 'quant input required or too large';
  end if;
  if p_task_type='quant.universe_scan' and (
    p_input_ref is null or octet_length(p_input_ref)>1024
    or (p_input_ref::jsonb)->>'schema_version' not in ('binance-universe-scan.v1','ict-universe-scan.v1')
  ) then raise exception 'universe scan input invalid'; end if;
 end if;
 insert into nexus.tasks as existing
  (task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values (p_task_type,p_requested_by,v_agent_id,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end;
$fn$;

create or replace function public.nexus_claim_task(p_worker text, p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype;
 v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer) else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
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
       and a.permission_profile_id='quant-proposal-only-v1'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false'
       and a.capability_manifest->>'paper_trade'='false'
       and a.capability_manifest->>'withdraw'='false'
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
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end;
$fn$;

create or replace function public.nexus_store_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint,
 p_candidates jsonb, p_scanned_at timestamptz, p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer;
begin
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50 then
  raise exception 'universe candidates must be an array of at most fifty';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'universe scan task lease or agent invalid'; end if;
 select count(*) into v_count from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;

   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;


-- Timeframe-aware ICT scan persistence is tied to the same task lease/fencing contract.
create or replace function public.nexus_store_ict_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint, p_timeframe text,
 p_candidates jsonb, p_results jsonb, p_scanned_at timestamptz,
 p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer; v_bad integer;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then
  raise exception 'ICT timeframe invalid';
 end if;
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50
  or jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results)>50 then
  raise exception 'ICT scan payload must contain at most fifty candidates and results';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'read_public_market'='true'
   and a.capability_manifest->>'run_quant_engine'='true'
   and a.capability_manifest->>'propose_signal'='true'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'ICT scan task lease or agent invalid'; end if;

 select count(*) into v_bad from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;
),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe)
);
create table if not exists nexus.quant_ict_schedule_config (
  timeframe text primary key check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,3600,14400,86400,604800)),
  enabled boolean not null default false,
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

create index if not exists quant_ict_scan_results_timeframe_status_idx
  on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index if not exists quant_ict_scan_results_symbol_idx
  on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
revoke all on nexus.quant_ict_scan_results,nexus.quant_ict_schedule_config from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_results_id_seq to service_role;

create index if not exists quant_universe_scans_scanned_at_idx
  on nexus.quant_universe_scans(scanned_at desc);
create index if not exists quant_universe_candidates_symbol_idx
  on nexus.quant_universe_scan_candidates(symbol, created_at desc);

alter table nexus.quant_universe_scans enable row level security;
alter table nexus.quant_universe_scans force row level security;
alter table nexus.quant_universe_scan_candidates enable row level security;
alter table nexus.quant_universe_scan_candidates force row level security;
revoke all on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates from public, anon, authenticated;
grant select, insert, update, delete on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates to service_role;
grant usage, select on sequence nexus.quant_universe_scan_candidates_id_seq to service_role;

create or replace function public.nexus_enqueue_task(
 p_task_type text, p_requested_by text, p_idempotency_key text,
 p_input_ref text default null, p_priority smallint default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
   raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0'
    and status='approved' and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
  limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_task_type='quant.analyze' and (p_input_ref is null or octet_length(p_input_ref)>2048) then
    raise exception 'quant input required or too large';
  end if;
  if p_task_type='quant.universe_scan' and (
    p_input_ref is null or octet_length(p_input_ref)>1024
    or (p_input_ref::jsonb)->>'schema_version' not in ('binance-universe-scan.v1','ict-universe-scan.v1')
  ) then raise exception 'universe scan input invalid'; end if;
 end if;
 insert into nexus.tasks as existing
  (task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values (p_task_type,p_requested_by,v_agent_id,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end;
$fn$;

create or replace function public.nexus_claim_task(p_worker text, p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype;
 v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer) else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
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
       and a.permission_profile_id='quant-proposal-only-v1'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false'
       and a.capability_manifest->>'paper_trade'='false'
       and a.capability_manifest->>'withdraw'='false'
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
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end;
$fn$;

create or replace function public.nexus_store_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint,
 p_candidates jsonb, p_scanned_at timestamptz, p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer;
begin
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50 then
  raise exception 'universe candidates must be an array of at most fifty';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'universe scan task lease or agent invalid'; end if;
 select count(*) into v_count from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;

   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000
   or coalesce((c->>'rank')::integer,0) not between 1 and 50;
 if v_bad>0 then raise exception 'ICT universe candidate validation failed'; end if;

 select count(*) into v_bad from jsonb_array_elements(p_results) r
  where r->>'symbol' !~ '^[A-Z0-9]{2,15}USDT(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;
),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe)
);
create table if not exists nexus.quant_ict_schedule_config (
  timeframe text primary key check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,3600,14400,86400,604800)),
  enabled boolean not null default false,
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

create index if not exists quant_ict_scan_results_timeframe_status_idx
  on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index if not exists quant_ict_scan_results_symbol_idx
  on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
revoke all on nexus.quant_ict_scan_results,nexus.quant_ict_schedule_config from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_results_id_seq to service_role;

create index if not exists quant_universe_scans_scanned_at_idx
  on nexus.quant_universe_scans(scanned_at desc);
create index if not exists quant_universe_candidates_symbol_idx
  on nexus.quant_universe_scan_candidates(symbol, created_at desc);

alter table nexus.quant_universe_scans enable row level security;
alter table nexus.quant_universe_scans force row level security;
alter table nexus.quant_universe_scan_candidates enable row level security;
alter table nexus.quant_universe_scan_candidates force row level security;
revoke all on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates from public, anon, authenticated;
grant select, insert, update, delete on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates to service_role;
grant usage, select on sequence nexus.quant_universe_scan_candidates_id_seq to service_role;

create or replace function public.nexus_enqueue_task(
 p_task_type text, p_requested_by text, p_idempotency_key text,
 p_input_ref text default null, p_priority smallint default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
   raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0'
    and status='approved' and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
  limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_task_type='quant.analyze' and (p_input_ref is null or octet_length(p_input_ref)>2048) then
    raise exception 'quant input required or too large';
  end if;
  if p_task_type='quant.universe_scan' and (
    p_input_ref is null or octet_length(p_input_ref)>1024
    or (p_input_ref::jsonb)->>'schema_version' not in ('binance-universe-scan.v1','ict-universe-scan.v1')
  ) then raise exception 'universe scan input invalid'; end if;
 end if;
 insert into nexus.tasks as existing
  (task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values (p_task_type,p_requested_by,v_agent_id,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end;
$fn$;

create or replace function public.nexus_claim_task(p_worker text, p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype;
 v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer) else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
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
       and a.permission_profile_id='quant-proposal-only-v1'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false'
       and a.capability_manifest->>'paper_trade'='false'
       and a.capability_manifest->>'withdraw'='false'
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
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end;
$fn$;

create or replace function public.nexus_store_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint,
 p_candidates jsonb, p_scanned_at timestamptz, p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer;
begin
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50 then
  raise exception 'universe candidates must be an array of at most fifty';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'universe scan task lease or agent invalid'; end if;
 select count(*) into v_count from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;

   or r->>'status' not in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')
   or r->>'bias' not in ('BULLISH','BEARISH','NEUTRAL')
   or coalesce((r->>'confluenceScore')::integer,-1) not between 0 and 100
   or not exists(select 1 from jsonb_array_elements(p_candidates) c where c->>'symbol'=r->>'symbol');
 if v_bad>0 then raise exception 'ICT result validation failed'; end if;

 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,timeframe,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),p_timeframe,coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.quant_ict_scan_results(scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,last_price,closed_candle_at,details)
 select v_scan_id,r->>'symbol',p_timeframe,r->>'status',r->>'bias',
  coalesce((r->>'confluenceScore')::smallint,0),
  array(select jsonb_array_elements_text(coalesce(r->'setupTypes','[]'::jsonb))),
  nullif(r->>'lastPrice','')::numeric,
  nullif(r->>'closedCandleAt','')::timestamptz,
  coalesce(r->'details','{}'::jsonb)
 from jsonb_array_elements(p_results) r;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.ict_scan.persisted','quant_ict_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'timeframe',p_timeframe,
   'candidate_count',jsonb_array_length(p_candidates),'result_count',jsonb_array_length(p_results),
   'signal_count',(select count(*) from jsonb_array_elements(p_results) r where r->>'status'='SIGNAL_READY'),
   'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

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
 v_enqueued integer := 0; v_seen integer := 0; v_backpressure integer := 0; v_grace integer := 0;
 v_items jsonb := '[]'::jsonb; v_reason text;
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
  v_reason := 'runtime_controls_denied';
 end if;
 if v_reason is null then
  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and status='approved'
    and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'propose_signal'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
   order by updated_at desc limit 1;
  if not found then v_reason := 'quant_agent_not_approved_or_not_proposal_only'; end if;
 end if;
 if v_reason is not null then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-ict-scheduler','quant.ict_scheduler.denied','quant_ict_schedule',null,'denied',
   gen_random_uuid()::text,jsonb_build_object('reason',v_reason));
  return jsonb_build_object('status','blocked','enqueued',0,'reason',v_reason);
 end if;
 for v_schedule in select * from nexus.quant_ict_schedule_config where enabled order by priority desc,timeframe
 loop
  v_boundary := date_bin(make_interval(secs=>v_schedule.timeframe_seconds),v_now,timestamptz 'epoch');
  if v_now < v_boundary + interval '10 seconds' then
   v_grace := v_grace + 1;
   continue;
  end if;
  v_bar_open := v_boundary - make_interval(secs=>v_schedule.timeframe_seconds);
  v_key := 'quant-ict:'||v_schedule.timeframe||':'||to_char(v_bar_open at time zone 'UTC','YYYYMMDDHH24MISS');
  select id into v_existing from nexus.tasks
   where requested_by='system:ict-scanner' and idempotency_key=v_key;
  if found then v_seen := v_seen + 1; continue; end if;
  select count(*) into v_active from nexus.tasks
   where task_type in ('quant.analyze','quant.universe_scan') and status in ('queued','claimed','running');
  if v_active>=2 then v_backpressure := v_backpressure + 1; continue; end if;
  v_input := jsonb_build_object(
   'schema_version','ict-universe-scan.v1','timeframe',v_schedule.timeframe,
   'max_symbols',50,'min_quote_volume_usd',5000000,
   'source','nexus.quant.ict.scheduler',
   'closed_bar_open',to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
  )::text;
  v_task_id := public.nexus_enqueue_task(
   'quant.universe_scan','system:ict-scanner',v_key,v_input,v_schedule.priority
  );
  v_enqueued := v_enqueued + 1;
  v_items := v_items || jsonb_build_array(jsonb_build_object(
   'task_id',v_task_id,'timeframe',v_schedule.timeframe,'closed_bar_open',
   to_char(v_bar_open at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
  ));
 end loop;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker','nexus-ict-scheduler','quant.ict_scheduler.tick','quant_ict_schedule',null,'success',
  gen_random_uuid()::text,jsonb_build_object('enqueued',v_enqueued,'already_scheduled',v_seen,
   'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2));
 return jsonb_build_object('status','ok','enqueued',v_enqueued,'already_scheduled',v_seen,
  'backpressure_skipped',v_backpressure,'candle_grace_skipped',v_grace,'active_quant_limit',2,'tasks',v_items);
end;
$fn$;

create or replace function public.nexus_get_quant_ict_scanner(p_timeframe text default 'M5',p_limit integer default 50)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_result jsonb;
begin
 if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then
  raise exception 'ICT timeframe invalid' using errcode='22023';
 end if;
 select id into v_scan_id from nexus.quant_universe_scans
  where timeframe=p_timeframe order by scanned_at desc limit 1;
 if v_scan_id is null then
  return jsonb_build_object('timeframe',p_timeframe,'scan_id',null,'scanned_at',null,
   'candidate_count',0,'signal_count',0,'results','[]'::jsonb);
 end if;
 select jsonb_build_object(
  'timeframe',s.timeframe,'scan_id',s.id,'scanned_at',s.scanned_at,
  'candidate_count',s.candidate_count,
  'signal_count',count(*) filter(where r.status='SIGNAL_READY'),
  'results',coalesce(jsonb_agg(jsonb_build_object(
   'symbol',r.symbol,'status',r.status,'bias',r.bias,'confluence_score',r.confluence_score,
   'setup_types',r.setup_types,'last_price',r.last_price,'closed_candle_at',r.closed_candle_at,
   'details',r.details
  ) order by case when r.status='SIGNAL_READY' then 0 else 1 end,r.confluence_score desc,r.symbol)
   filter(where r.id is not null),'[]'::jsonb)
 ) into v_result
 from nexus.quant_universe_scans s
 left join nexus.quant_ict_scan_results r on r.scan_id=s.id and r.timeframe=s.timeframe
 where s.id=v_scan_id group by s.id;
 return v_result;
end;
$fn$;

revoke all on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_due_ict_scan_tasks(timestamptz) to service_role;
revoke all on function public.nexus_get_quant_ict_scanner(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_get_quant_ict_scanner(text,integer) to service_role;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;
),
  timeframe text not null check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  status text not null check (status in ('SIGNAL_READY','NO_SIGNAL','BLOCKED','STALE','FAILED')),
  bias text not null check (bias in ('BULLISH','BEARISH','NEUTRAL')),
  confluence_score smallint not null check (confluence_score between 0 and 100),
  setup_types text[] not null default '{}',
  last_price numeric(30,12),
  closed_candle_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id,symbol,timeframe)
);
create table if not exists nexus.quant_ict_schedule_config (
  timeframe text primary key check (timeframe in ('M5','M15','H1','H4','D1','W1')),
  timeframe_seconds integer not null check (timeframe_seconds in (300,900,3600,14400,86400,604800)),
  enabled boolean not null default false,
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

create index if not exists quant_ict_scan_results_timeframe_status_idx
  on nexus.quant_ict_scan_results(timeframe,status,confluence_score desc,created_at desc);
create index if not exists quant_ict_scan_results_symbol_idx
  on nexus.quant_ict_scan_results(symbol,timeframe,created_at desc);

alter table nexus.quant_ict_scan_results enable row level security;
alter table nexus.quant_ict_scan_results force row level security;
alter table nexus.quant_ict_schedule_config enable row level security;
alter table nexus.quant_ict_schedule_config force row level security;
revoke all on nexus.quant_ict_scan_results,nexus.quant_ict_schedule_config from public,anon,authenticated,service_role;
grant select,insert,update,delete on nexus.quant_ict_scan_results to service_role;
grant usage,select on sequence nexus.quant_ict_scan_results_id_seq to service_role;

create index if not exists quant_universe_scans_scanned_at_idx
  on nexus.quant_universe_scans(scanned_at desc);
create index if not exists quant_universe_candidates_symbol_idx
  on nexus.quant_universe_scan_candidates(symbol, created_at desc);

alter table nexus.quant_universe_scans enable row level security;
alter table nexus.quant_universe_scans force row level security;
alter table nexus.quant_universe_scan_candidates enable row level security;
alter table nexus.quant_universe_scan_candidates force row level security;
revoke all on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates from public, anon, authenticated;
grant select, insert, update, delete on nexus.quant_universe_scans, nexus.quant_universe_scan_candidates to service_role;
grant usage, select on sequence nexus.quant_universe_scan_candidates_id_seq to service_role;

create or replace function public.nexus_enqueue_task(
 p_task_type text, p_requested_by text, p_idempotency_key text,
 p_input_ref text default null, p_priority smallint default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
   raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and version='1.0.0'
    and status='approved' and permission_profile_id='quant-proposal-only-v1'
    and capability_manifest->>'read_public_market'='true'
    and capability_manifest->>'run_quant_engine'='true'
    and capability_manifest->>'execute_trade'='false'
    and capability_manifest->>'paper_trade'='false'
    and capability_manifest->>'withdraw'='false'
  limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_task_type='quant.analyze' and (p_input_ref is null or octet_length(p_input_ref)>2048) then
    raise exception 'quant input required or too large';
  end if;
  if p_task_type='quant.universe_scan' and (
    p_input_ref is null or octet_length(p_input_ref)>1024
    or (p_input_ref::jsonb)->>'schema_version' not in ('binance-universe-scan.v1','ict-universe-scan.v1')
  ) then raise exception 'universe scan input invalid'; end if;
 end if;
 insert into nexus.tasks as existing
  (task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values (p_task_type,p_requested_by,v_agent_id,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end;
$fn$;

create or replace function public.nexus_claim_task(p_worker text, p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype;
 v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer) else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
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
       and a.permission_profile_id='quant-proposal-only-v1'
       and a.capability_manifest->>'read_public_market'='true'
       and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false'
       and a.capability_manifest->>'paper_trade'='false'
       and a.capability_manifest->>'withdraw'='false'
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
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end;
$fn$;

create or replace function public.nexus_store_universe_scan(
 p_task_id uuid, p_worker text, p_fencing_token bigint,
 p_candidates jsonb, p_scanned_at timestamptz, p_exchange_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare v_scan_id uuid; v_count integer;
begin
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>50 then
  raise exception 'universe candidates must be an array of at most fifty';
 end if;
 perform 1 from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.universe_scan' and t.autonomy_stage='propose'
   and t.status='running' and t.lease_owner=p_worker and t.fencing_token=p_fencing_token
   and t.lease_expires_at>clock_timestamp() and a.division_code='04'
   and a.status='approved' and a.permission_profile_id='quant-proposal-only-v1'
   and a.capability_manifest->>'execute_trade'='false'
   and a.capability_manifest->>'paper_trade'='false' and a.capability_manifest->>'withdraw'='false'
  for update of t;
 if not found then raise exception 'universe scan task lease or agent invalid'; end if;
 select count(*) into v_count from jsonb_array_elements(p_candidates) c
  where c->>'symbol' !~ '^[A-Z0-9]{2,15}USDT$'
   or coalesce((c->>'quoteVolumeUsd')::numeric,0)<5000000;
 if v_count>0 then raise exception 'universe candidate validation failed'; end if;
 insert into nexus.quant_universe_scans(task_id,scanned_at,candidate_count,metadata)
 values(p_task_id,coalesce(p_scanned_at,clock_timestamp()),jsonb_array_length(p_candidates),coalesce(p_exchange_metadata,'{}'::jsonb))
 returning id into v_scan_id;
 insert into nexus.quant_universe_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
 select v_scan_id,c->>'symbol',(c->>'rank')::smallint,(c->>'quoteVolumeUsd')::numeric
 from jsonb_array_elements(p_candidates) c;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'quant.universe_scan.persisted','quant_universe_scan',v_scan_id::text,'success',
  gen_random_uuid()::text,jsonb_build_object('task_id',p_task_id,'candidate_count',jsonb_array_length(p_candidates),'fencing_token',p_fencing_token));
 return v_scan_id;
end;
$fn$;

revoke all on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_store_universe_scan(uuid,text,bigint,jsonb,timestamptz,jsonb) to service_role;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role, authenticated;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

commit;
