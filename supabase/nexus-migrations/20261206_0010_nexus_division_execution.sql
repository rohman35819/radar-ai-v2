-- NEXUS division execution: durable results, escalation, health, multi-division routing and safe routines.
begin;

-- Durable structured results; one result per task (first-wins).
create table nexus.task_results (
 task_id uuid primary key references nexus.tasks(id) on delete cascade,
 division_code text not null check(division_code ~ '^0[1-8]$'),
 status text not null check(status in ('EXECUTED_PROPOSAL','INSUFFICIENT_DATA','EXECUTION_FAILED')),
 summary text not null check(char_length(summary) between 1 and 1200),
 result jsonb not null check(jsonb_typeof(result)='object' and octet_length(result::text)<=32768),
 created_at timestamptz not null default now(),
 check(result::text !~* '(api[_ -]?key\s*[:=]\s*\S+|password\s*[:=]\s*\S+|secret\s*[:=]\s*\S+|authorization\s*[:=]\s*bearer\s+\S+|private[_ -]?key\s*[:=]\s*\S+|mnemonic\s*[:=]\s*\S+)')
);
alter table nexus.task_results enable row level security;
alter table nexus.task_results force row level security;
revoke all on table nexus.task_results from public,anon,authenticated;
create index task_results_division_created_idx on nexus.task_results(division_code,created_at desc);

-- Escalations to BOS when a worker needs a decision or detects insufficient data.
create table nexus.escalations (
 id uuid primary key default gen_random_uuid(),
 task_id uuid not null references nexus.tasks(id) on delete restrict,
 division_code text not null check(division_code ~ '^0[1-8]$'),
 severity text not null check(severity in ('info','warning','critical')),
 reason text not null check(char_length(reason) between 1 and 1200),
 status text not null default 'pending' check(status in ('pending','resolved','dismissed')),
 created_at timestamptz not null default now(),
 resolved_at timestamptz,
 resolution text,
 check((status='pending')=(resolved_at is null))
);
alter table nexus.escalations enable row level security;
alter table nexus.escalations force row level security;
revoke all on table nexus.escalations from public,anon,authenticated;
create index escalations_pending_idx on nexus.escalations(status,created_at desc) where status='pending';

-- Optional owner-controlled routines for offline operation. Disabled by default.
create table nexus.routine_schedules (
 schedule_key text primary key check(schedule_key ~ '^[a-z][a-z0-9-]{1,63}$'),
 enabled boolean not null default false,
 interval_minutes integer not null default 60 check(interval_minutes between 15 and 1440),
 last_run_at timestamptz,
 updated_at timestamptz not null default now()
);
alter table nexus.routine_schedules enable row level security;
alter table nexus.routine_schedules force row level security;
revoke all on table nexus.routine_schedules from public,anon,authenticated;
insert into nexus.routine_schedules(schedule_key) values('division-health') on conflict do nothing;

create or replace function public.nexus_save_task_result(
 p_task_id uuid,p_worker text,p_fencing_token bigint,p_division_code text,
 p_status text,p_summary text,p_result jsonb
) returns boolean language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_task nexus.tasks%rowtype;
begin
 if p_worker is null or length(p_worker) not between 1 and 128
  or p_division_code is null or p_division_code !~ '^0[1-8]$'
  or p_status not in ('EXECUTED_PROPOSAL','INSUFFICIENT_DATA','EXECUTION_FAILED')
  or p_summary is null or char_length(p_summary) not between 1 and 1200
  or jsonb_typeof(p_result) is distinct from 'object' or octet_length(p_result::text)>32768 then
  raise exception 'invalid task result';
 end if;
 select * into v_task from nexus.tasks
 where id=p_task_id and status in ('claimed','running') and lease_owner=p_worker
  and fencing_token=p_fencing_token and lease_expires_at>clock_timestamp() for update;
 if not found then return false; end if;
 insert into nexus.task_results(task_id,division_code,status,summary,result)
 values(p_task_id,p_division_code,p_status,p_summary,p_result)
 on conflict(task_id) do nothing;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('agent',p_worker,'task.result_saved','task',p_task_id::text,'success',gen_random_uuid()::text,
  jsonb_build_object('division_code',p_division_code,'status',p_status,'fencing_token',p_fencing_token));
 return true;
end $function$;
revoke all on function public.nexus_save_task_result(uuid,text,bigint,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_save_task_result(uuid,text,bigint,text,text,text,jsonb) to service_role;

create or replace function public.nexus_get_task_result(p_owner_subject text,p_task_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_result jsonb;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select jsonb_build_object('task_id',r.task_id,'division_code',r.division_code,'status',r.status,
  'summary',r.summary,'result',r.result,'created_at',r.created_at,
  'task_status',t.status,'task_type',t.task_type) into v_result
 from nexus.task_results r join nexus.tasks t on t.id=r.task_id where r.task_id=p_task_id;
 return v_result;
end $function$;
revoke all on function public.nexus_get_task_result(text,uuid) from public,anon,authenticated;
grant execute on function public.nexus_get_task_result(text,uuid) to service_role;

create or replace function public.nexus_escalate(
 p_task_id uuid,p_worker text,p_fencing_token bigint,p_reason text,p_severity text default 'warning'
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_task nexus.tasks%rowtype; v_id uuid;
begin
 if p_reason is null or char_length(p_reason) not between 1 and 1200
  or p_severity not in ('info','warning','critical') then raise exception 'invalid escalation'; end if;
 select * into v_task from nexus.tasks
 where id=p_task_id and status in ('claimed','running') and lease_owner=p_worker
  and fencing_token=p_fencing_token and lease_expires_at>clock_timestamp() for update;
 if not found then return null; end if;
 insert into nexus.escalations(task_id,division_code,severity,reason)
 values(p_task_id,coalesce((v_task.input_ref::jsonb->>'division_code'),'06'),p_severity,left(p_reason,1200))
 returning id into v_id;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('agent',p_worker,'task.escalated','escalation',v_id::text,'success',gen_random_uuid()::text,
  jsonb_build_object('task_id',p_task_id,'severity',p_severity));
 return v_id;
end $function$;
revoke all on function public.nexus_escalate(uuid,text,bigint,text,text) from public,anon,authenticated;
grant execute on function public.nexus_escalate(uuid,text,bigint,text,text) to service_role;

create or replace function public.nexus_escalations(p_owner_subject text,p_limit integer default 50)
returns table(id uuid,task_id uuid,division_code text,severity text,reason text,status text,created_at timestamptz,resolution text)
language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 return query select e.id,e.task_id,e.division_code,e.severity,e.reason,e.status,e.created_at,e.resolution
 from nexus.escalations e order by e.created_at desc
 limit greatest(1,least(coalesce(p_limit,50),100));
end $function$;
revoke all on function public.nexus_escalations(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_escalations(text,integer) to service_role;

create or replace function public.nexus_escalation_resolve(
 p_owner_subject text,p_id uuid,p_resolution text
) returns boolean language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_success boolean;
begin
 if p_resolution is null or char_length(p_resolution) not between 1 and 1200 then raise exception 'invalid resolution'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 update nexus.escalations set status='resolved',resolved_at=now(),resolution=left(p_resolution,1200)
 where id=p_id and status='pending';
 v_success:=found;
 if v_success then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('owner',left(p_owner_subject,96),'escalation.resolved','escalation',p_id::text,'success',
   gen_random_uuid()::text,jsonb_build_object('resolution',left(p_resolution,256)));
 end if;
 return v_success;
end $function$;
revoke all on function public.nexus_escalation_resolve(text,uuid,text) from public,anon,authenticated;
grant execute on function public.nexus_escalation_resolve(text,uuid,text) to service_role;

-- Live health from registry, tasks, results and messages (no fabricated uptime claims).
create or replace function public.nexus_division_health(p_owner_subject text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_health jsonb;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select coalesce(jsonb_agg(jsonb_build_object(
  'division_code',d.code,
  'agents',(select count(*) from nexus.agents a where a.division_code=d.code and a.status='approved'),
  'agent_status',coalesce((select a.status from nexus.agents a where a.division_code=d.code and a.status='approved'
    order by a.version desc,a.created_at desc limit 1),'none'),
  'last_task_status',(select t.status from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
    where a.division_code=d.code order by t.created_at desc limit 1),
  'last_result_at',(select r.created_at from nexus.task_results r where r.division_code=d.code
    order by r.created_at desc limit 1),
  'failed_tasks_24h',(select count(*) from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
    where a.division_code=d.code and t.status in ('failed','dead_letter') and t.updated_at>now()-interval '24 hours'),
  'pending_escalations',(select count(*) from nexus.escalations e where e.division_code=d.code and e.status='pending'),
  'messages_24h',(select count(*) from nexus.agent_messages m where m.from_division_code=d.code and m.created_at>now()-interval '24 hours')
 ) order by d.code),'[]'::jsonb) into v_health
 from (values ('01'),('02'),('03'),('04'),('05'),('06'),('07'),('08')) as d(code);
 return jsonb_build_object('status','VERIFIED','source','nexus','generated_at',now(),'divisions',v_health,
  'runtime',coalesce((select jsonb_build_object('worker_enabled',worker_enabled,'paused',paused,'kill_switch',kill_switch,
   'daily_budget_usd',daily_budget_usd,'max_concurrency',max_concurrency,'autonomy_stage',autonomy_stage)
   from nexus.runtime_controls where id=true),'{}'::jsonb));
end $function$;
revoke all on function public.nexus_division_health(text) from public,anon,authenticated;
grant execute on function public.nexus_division_health(text) to service_role;

-- Worker-side view uses the single verified owner; no owner id is ever injected by a task.
create or replace function public.nexus_division_health_internal()
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner text; v_owner_count bigint;
begin
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is null then
  return jsonb_build_object('status',case when v_owner_count=0 then 'NO_OWNER' else 'OWNER_SCOPE_AMBIGUOUS' end,
   'divisions','[]'::jsonb,'runtime',null);
 end if;
 return public.nexus_division_health(v_owner);
end $function$;
revoke all on function public.nexus_division_health_internal() from public,anon,authenticated;
grant execute on function public.nexus_division_health_internal() to service_role;

-- Memory scope statistics for the Division 07 executor (counts only, no content exposure).
create or replace function public.nexus_memory_stats()
returns jsonb language sql stable security definer set search_path=pg_catalog,nexus as $function$
 select jsonb_build_object(
  'approved',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and approval_status='approved'),
  'proposed',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and approval_status='proposed'),
  'division_records',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and scope='division'),
  'shared',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and scope='division' and scope_id='shared'),
  'stale',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and approval_status='approved'
    and ((valid_until is not null and valid_until<=now()) or (retention_until is not null and retention_until<=now()))),
  'missing_source_ref',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and coalesce(trim(source_ref),'')=''),
  'missing_source_revision',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and coalesce(trim(source_revision),'')=''),
  'missing_provenance',(select count(*) from nexus.memory_records where owner_subject='project:radar-ai-v2' and provenance='{}'::jsonb)
 )
$function$;
revoke all on function public.nexus_memory_stats() from public,anon,authenticated;
grant execute on function public.nexus_memory_stats() to service_role;

-- Multi-division fan-out with one shared correlation id for consolidated reporting.
create or replace function public.nexus_orchestrate_multi(
 p_owner_subject text,p_goal text,p_division_codes text[],p_priority smallint default 0,
 p_correlation_id text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_code text; v_agent uuid; v_task uuid;
 v_corr text; v_tasks jsonb:='[]'::jsonb; v_bucket bigint; v_key text; v_orchestrator uuid;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 if p_goal is null or char_length(trim(p_goal))<3 or char_length(p_goal)>4000 then raise exception 'invalid goal'; end if;
 if p_division_codes is null or cardinality(p_division_codes)<1 or cardinality(p_division_codes)>4 then
  raise exception 'one to four division codes required';
 end if;
 if exists(select 1 from unnest(p_division_codes) c where c !~ '^0[1-8]$')
   or (select count(distinct c) from unnest(p_division_codes) c)<>cardinality(p_division_codes) then
  raise exception 'invalid or duplicate division code';
 end if;
 if lower(p_goal) ~ '(withdraw|penarikan dana|tarik dana|live trading|order nyata|api key|secret|kunci api|pembayaran|bayar|paid)' then
  return jsonb_build_object('status','BLOCKED_OWNER_APPROVAL_REQUIRED','note','NOT DISPATCHED; BOS approval required.');
 end if;
 v_corr:=coalesce(nullif(left(coalesce(p_correlation_id,''),128),''),gen_random_uuid()::text);
 v_bucket:=floor(extract(epoch from clock_timestamp())/300)::bigint;
 v_orchestrator:=public.nexus_orchestrator_agent_id();
 foreach v_code in array p_division_codes loop
  select a.id into v_agent from nexus.agents a where a.division_code=v_code and a.status='approved'
   and a.capability_manifest->>'merge_code' is distinct from 'true'
   and a.capability_manifest->>'execute_trade' is distinct from 'true'
   and a.capability_manifest->>'withdraw' is distinct from 'true'
  order by a.version desc,a.created_at desc limit 1;
  if v_agent is null then continue; end if;
  v_key:='multi-'||md5(p_owner_subject||'|'||v_corr||'|'||v_code||'|'||v_bucket);
  v_task:=public.nexus_enqueue_task('division.audit',p_owner_subject,v_key,
   jsonb_build_object('division_code',v_code,'goal',left(p_goal,2000),'correlation_id',v_corr,
    'orchestrated_by','nexus-multi','mode','OBSERVE_PROPOSE_ONLY')::text,
   (greatest(-100,least(100,coalesce(p_priority,0))))::smallint);
  if v_orchestrator is not null and v_orchestrator<>v_agent then
   perform public.nexus_agent_message_send(v_orchestrator,v_agent,v_task,'handoff',
    jsonb_build_object('goal',left(p_goal,2000),'correlation_id',v_corr,'mode','OBSERVE_PROPOSE_ONLY'),v_corr);
  end if;
  v_tasks:=v_tasks||jsonb_build_array(jsonb_build_object('division_code',v_code,'task_id',v_task,'agent_id',v_agent));
 end loop;
 if jsonb_array_length(v_tasks)=0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('service','nexus-orchestrator','orchestration.no_approved_agents','correlation',v_corr,'denied',v_corr,
   jsonb_build_object('requested_divisions',p_division_codes,'goal',left(p_goal,500)));
  return jsonb_build_object('status','NO_APPROVED_AGENTS','correlation_id',v_corr,'tasks',v_tasks,
   'execution_mode','OBSERVE_PROPOSE_ONLY');
 end if;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('service','nexus-orchestrator','orchestration.fanout','correlation',v_corr,'success',v_corr,
  jsonb_build_object('tasks',jsonb_array_length(v_tasks),'goal',left(p_goal,500)));
 return jsonb_build_object('status','FANNED_OUT','correlation_id',v_corr,'tasks',v_tasks,
  'execution_mode','OBSERVE_PROPOSE_ONLY');
end $function$;
revoke all on function public.nexus_orchestrate_multi(text,text,text[],smallint,text) from public,anon,authenticated;
grant execute on function public.nexus_orchestrate_multi(text,text,text[],smallint,text) to service_role;

create or replace function public.nexus_orchestration_report_by_correlation(
 p_owner_subject text,p_correlation_id text
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_tasks jsonb; v_results jsonb; v_messages jsonb; v_escalations jsonb;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('task_id',t.id,'type',t.task_type,'status',t.status,
  'agent_id',t.assigned_agent_id,'division_code',t.input_ref::jsonb->>'division_code',
  'output_ref',t.output_ref,'updated_at',t.updated_at) order by t.created_at),'[]'::jsonb) into v_tasks
 from nexus.tasks t where t.input_ref::jsonb->>'correlation_id'=p_correlation_id;
 select coalesce(jsonb_agg(jsonb_build_object('task_id',r.task_id,'division_code',r.division_code,
  'status',r.status,'summary',r.summary,'result',r.result,'created_at',r.created_at)
  order by r.created_at),'[]'::jsonb) into v_results
 from nexus.task_results r join nexus.tasks t on t.id=r.task_id
 where t.input_ref::jsonb->>'correlation_id'=p_correlation_id;
 select coalesce(jsonb_agg(jsonb_build_object('from_division',m.from_division_code,'to_division',m.to_division_code,
  'type',m.message_type,'payload',m.payload,'status',m.status,'created_at',m.created_at)
  order by m.created_at),'[]'::jsonb) into v_messages
 from nexus.agent_messages m join nexus.tasks t on t.id=m.task_id
 where t.input_ref::jsonb->>'correlation_id'=p_correlation_id;
 select coalesce(jsonb_agg(jsonb_build_object('severity',e.severity,'reason',e.reason,'status',e.status,
  'created_at',e.created_at)),'[]'::jsonb) into v_escalations
 from nexus.escalations e join nexus.tasks t on t.id=e.task_id
 where t.input_ref::jsonb->>'correlation_id'=p_correlation_id;
 return jsonb_build_object('status','CONSOLIDATED','correlation_id',p_correlation_id,
  'tasks',v_tasks,'results',v_results,'messages',v_messages,'escalations',v_escalations,
  'execution_mode','OBSERVE_PROPOSE_ONLY');
end $function$;
revoke all on function public.nexus_orchestration_report_by_correlation(text,text) from public,anon,authenticated;
grant execute on function public.nexus_orchestration_report_by_correlation(text,text) to service_role;

-- Owner-controlled routine schedule and idempotent safe health task creation.
create or replace function public.nexus_set_routine_schedule(
 p_owner_subject text,p_schedule_key text,p_enabled boolean,p_interval_minutes integer
) returns boolean language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_success boolean;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 or p_enabled is null
  or p_interval_minutes is null or p_interval_minutes not between 15 and 1440 then
  raise exception 'invalid routine schedule request'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 update nexus.routine_schedules set enabled=p_enabled,interval_minutes=p_interval_minutes,updated_at=now()
 where schedule_key=p_schedule_key;
 v_success:=found;
 if v_success then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('owner',left(p_owner_subject,96),'routine.schedule_changed','routine',p_schedule_key,
   'success',gen_random_uuid()::text,
   jsonb_build_object('enabled',p_enabled,'interval_minutes',p_interval_minutes));
 end if;
 return v_success;
end $function$;
revoke all on function public.nexus_set_routine_schedule(text,text,boolean,integer) from public,anon,authenticated;
grant execute on function public.nexus_set_routine_schedule(text,text,boolean,integer) to service_role;

create or replace function public.nexus_enqueue_routine_health(p_worker text)
returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_controls nexus.runtime_controls%rowtype; v_schedule nexus.routine_schedules%rowtype;
 v_task uuid; v_bucket text;
begin
 if p_worker is null or length(p_worker) not between 1 and 128 then raise exception 'invalid worker'; end if;
 select * into v_controls from nexus.runtime_controls where id=true;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage<>1 then return null; end if;
 select * into v_schedule from nexus.routine_schedules where schedule_key='division-health' for update;
 if not found or not v_schedule.enabled then return null; end if;
 if v_schedule.last_run_at is not null and v_schedule.last_run_at+make_interval(mins=>v_schedule.interval_minutes)>clock_timestamp() then
  return null; end if;
 update nexus.routine_schedules set last_run_at=clock_timestamp(),updated_at=clock_timestamp()
 where schedule_key='division-health';
 v_bucket:=floor(extract(epoch from clock_timestamp())/(v_schedule.interval_minutes*60))::bigint;
 v_task:=public.nexus_enqueue_task('division.audit',p_worker,
  'routine-health-'||v_bucket,
  jsonb_build_object('division_code','06','goal','Scheduled NEXUS health audit','routine',true,
   'correlation_id','routine-health-'||v_bucket,'mode','OBSERVE_PROPOSE_ONLY')::text,10::smallint);
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('worker',left(p_worker,128),'routine.enqueued','task',v_task::text,'success','routine-health-'||v_bucket,
  jsonb_build_object('schedule_key','division-health','interval_minutes',v_schedule.interval_minutes));
 return v_task;
end $function$;
revoke all on function public.nexus_enqueue_routine_health(text) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_routine_health(text) to service_role;

commit;
