begin;

create table if not exists nexus.quant_universe_scans (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null unique references nexus.tasks(id) on delete restrict,
  source text not null default 'binance_usdm_public',
  scanned_at timestamptz not null default clock_timestamp(),
  candidate_count integer not null check (candidate_count between 0 and 5),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create table if not exists nexus.quant_universe_scan_candidates (
  id bigint generated always as identity primary key,
  scan_id uuid not null references nexus.quant_universe_scans(id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT$'),
  rank smallint not null check (rank between 1 and 5),
  quote_volume_usd numeric(30,8) not null check (quote_volume_usd >= 5000000),
  created_at timestamptz not null default clock_timestamp(),
  unique(scan_id, symbol),
  unique(scan_id, rank)
);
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
    or (p_input_ref::jsonb)->>'schema_version' is distinct from 'binance-universe-scan.v1'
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
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>5 then
  raise exception 'universe candidates must be an array of at most five';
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
