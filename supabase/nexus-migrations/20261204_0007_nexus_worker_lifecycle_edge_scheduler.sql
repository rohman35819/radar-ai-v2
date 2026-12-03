-- NEXUS canonical Edge Worker lifecycle and pg_cron scheduler.
-- One execution path only: pg_cron -> nexus-scheduled-worker -> nexus-agent-runtime.
-- The SQL worker candidate is explicitly unscheduled. Runtime controls remain the gate.
begin;

-- A durable effect ledger makes retried Stage 1 proposal tasks idempotent.
create table if not exists nexus.task_effects (
  task_id uuid primary key references nexus.tasks(id) on delete restrict,
  effect_type text not null,
  result_ref text not null,
  created_at timestamptz not null default now()
);
alter table nexus.task_effects enable row level security;
alter table nexus.task_effects force row level security;
revoke all on table nexus.task_effects from public,anon,authenticated,service_role;
comment on table nexus.task_effects is 'Private idempotency ledger for durable task side effects.';

create or replace function public.nexus_claim_task(p_worker text,p_lease_seconds integer default 90)
returns setof nexus.tasks
language plpgsql security definer
set search_path=pg_catalog,nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype;
  v_expired nexus.tasks%rowtype;
  v_claimed nexus.tasks%rowtype;
  v_active integer;
begin
  if p_worker is null or length(trim(p_worker)) not between 1 and 128 then
    raise exception 'invalid worker id';
  end if;

  select * into v_controls from nexus.runtime_controls where id=true for update;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric
     or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage not in (0,1) then
    return;
  end if;

  for v_expired in
    update nexus.tasks
       set status=case
           when attempt_count < max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued'
           else 'dead_letter' end,
           available_at=case
             when attempt_count < max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
             then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer)
             else available_at end,
           output_ref=case when attempt_count < max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
           lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
     where status in ('claimed','running') and lease_expires_at<=clock_timestamp()
     returning *
  loop
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
      case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
      jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,
        'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
  end loop;

  update nexus.tasks set status='dead_letter',output_ref='task_deadline_expired',
    lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
   where status='queued' and deadline_at is not null and deadline_at<=clock_timestamp();
  get diagnostics v_active = row_count;
  if v_active>0 then
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    values('worker',left(p_worker,128),'task.deadline_expired','task',null,'failure',gen_random_uuid()::text,
      jsonb_build_object('count',v_active));
  end if;

  select count(*) into v_active from nexus.tasks
   where status in ('claimed','running') and lease_expires_at>clock_timestamp();
  if v_active>=v_controls.max_concurrency then return; end if;

  with picked as (
    select t.id from nexus.tasks t
     where t.status='queued' and t.available_at<=clock_timestamp()
       and t.attempt_count<t.max_attempts
       and (t.deadline_at is null or t.deadline_at>clock_timestamp())
       and (
         (v_controls.autonomy_stage=0 and t.task_type='system.healthcheck' and t.autonomy_stage='observe')
         or (v_controls.autonomy_stage=1 and t.task_type in ('system.healthcheck','knowledge.ingest')
             and t.autonomy_stage in ('observe','propose'))
       )
     order by t.priority desc,t.available_at,t.created_at
     for update skip locked limit 1
  ), claimed as (
    update nexus.tasks t
       set status='claimed',lease_owner=left(p_worker,128),
           lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
           fencing_token=t.fencing_token+1,attempt_count=t.attempt_count+1,updated_at=clock_timestamp()
      from picked where t.id=picked.id
    returning t.*
  ), audited as (
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    select 'worker',left(p_worker,128),'task.claim','task',c.id::text,'success',gen_random_uuid()::text,
      jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,
        'lease_expires_at',c.lease_expires_at)
    from claimed c returning entity_id
  )
  select c.* into v_claimed from claimed c;
  if found then return next v_claimed; end if;
  return;
end
$function$;

create or replace function public.nexus_start_task(p_id uuid,p_worker text,p_fencing_token bigint,p_lease_seconds integer default 90)
returns boolean
language plpgsql security definer
set search_path=pg_catalog,nexus
as $function$
declare
  v_task nexus.tasks%rowtype;
  v_controls nexus.runtime_controls%rowtype;
begin
  if p_id is null or p_worker is null or length(trim(p_worker)) not between 1 and 128 then return false; end if;
  select * into v_controls from nexus.runtime_controls where id=true for share;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric
     or v_controls.max_concurrency<>1 or v_controls.autonomy_stage not in (0,1) then
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    values('worker',left(p_worker,128),'task.start.denied','task',p_id::text,'denied',gen_random_uuid()::text,
      jsonb_build_object('reason','runtime_controls_denied'));
    return false;
  end if;
  update nexus.tasks set status='running',
    lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
    updated_at=clock_timestamp()
   where id=p_id and lease_owner=p_worker and fencing_token=p_fencing_token
     and status='claimed' and lease_expires_at>clock_timestamp()
     and (deadline_at is null or deadline_at>clock_timestamp())
   returning * into v_task;
  if not found then
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    values('worker',left(coalesce(p_worker,'unknown'),128),'task.start.denied','task',coalesce(p_id::text,'unknown'),
      'denied',gen_random_uuid()::text,jsonb_build_object('reason','lease_or_fence_invalid'));
    return false;
  end if;
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.start','task',p_id::text,'success',gen_random_uuid()::text,
    jsonb_build_object('fencing_token',p_fencing_token,'lease_expires_at',v_task.lease_expires_at));
  return true;
end
$function$;

create or replace function public.nexus_heartbeat_task(p_id uuid,p_worker text,p_fencing_token bigint,p_lease_seconds integer default 90)
returns boolean
language plpgsql security definer
set search_path=pg_catalog,nexus
as $function$
declare v_task nexus.tasks%rowtype;
begin
  if p_id is null or p_worker is null or length(trim(p_worker)) not between 1 and 128 then return false; end if;
  update nexus.tasks set lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
    updated_at=clock_timestamp()
   where id=p_id and lease_owner=p_worker and fencing_token=p_fencing_token
     and status='running' and lease_expires_at>clock_timestamp()
     and (deadline_at is null or deadline_at>clock_timestamp())
   returning * into v_task;
  if not found then
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    values('worker',left(coalesce(p_worker,'unknown'),128),'task.heartbeat.denied','task',coalesce(p_id::text,'unknown'),
      'denied',gen_random_uuid()::text,jsonb_build_object('reason','lease_or_fence_invalid'));
    return false;
  end if;
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.heartbeat','task',p_id::text,'success',gen_random_uuid()::text,
    jsonb_build_object('fencing_token',p_fencing_token,'lease_expires_at',v_task.lease_expires_at));
  return true;
end
$function$;

create or replace function public.nexus_finish_task(p_id uuid,p_worker text,p_fencing_token bigint,p_success boolean,p_output_ref text default null,p_error text default null)
returns boolean
language plpgsql security definer
set search_path=pg_catalog,nexus
as $function$
declare
  v_task nexus.tasks%rowtype;
  v_next_status text;
  v_retry_seconds integer;
begin
  if p_id is null or p_worker is null or p_success is null then return false; end if;
  v_retry_seconds:=least(900,15*power(2,least(greatest((select attempt_count-1 from nexus.tasks where id=p_id),0),6))::integer)
    +floor(random()*6)::integer;
  update nexus.tasks set
    status=case when p_success then 'succeeded'
      when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp()) then 'queued'
      else 'dead_letter' end,
    available_at=case when not p_success and attempt_count<max_attempts
      and (deadline_at is null or deadline_at>clock_timestamp())
      then clock_timestamp()+make_interval(secs=>v_retry_seconds) else available_at end,
    output_ref=case when p_success then left(coalesce(p_output_ref,'completed'),2000)
      else left(coalesce(p_error,'worker failed'),2000) end,
    lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
   where id=p_id and lease_owner=p_worker and fencing_token=p_fencing_token
     and status in ('claimed','running') and lease_expires_at>clock_timestamp()
     and (deadline_at is null or deadline_at>clock_timestamp())
   returning * into v_task;
  if not found then
    insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
    values('worker',left(p_worker,128),'task.finish.denied','task',p_id::text,'denied',gen_random_uuid()::text,
      jsonb_build_object('reason','lease_expired_or_fence_mismatch','fencing_token',p_fencing_token));
    return false;
  end if;
  v_next_status:=v_task.status;
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.finish','task',p_id::text,
    case when p_success then 'success' when v_next_status='dead_letter' then 'failure' else 'success' end,
    gen_random_uuid()::text,jsonb_build_object('status',v_next_status,'attempt_count',v_task.attempt_count,
      'max_attempts',v_task.max_attempts,'fencing_token',p_fencing_token,'retry_available_at',
      case when v_next_status='queued' then v_task.available_at else null end));
  return true;
end
$function$;

create or replace function public.nexus_ingest_knowledge_task(
  p_task_id uuid,p_worker text,p_fencing_token bigint,
  p_namespace text,p_title text,p_body text,p_source_uri text,
  p_source_revision text default null,p_provenance jsonb default '{}'::jsonb,
  p_sensitivity text default 'internal'
) returns uuid
language plpgsql security definer
set search_path=pg_catalog,nexus
as $function$
declare
  v_existing nexus.task_effects%rowtype;
  v_document_id uuid;
begin
  if p_task_id is null or p_worker is null or p_fencing_token is null then
    raise exception 'task effect lease arguments required';
  end if;
  perform 1 from nexus.tasks
   where id=p_task_id and task_type='knowledge.ingest' and autonomy_stage='propose'
     and lease_owner=p_worker and fencing_token=p_fencing_token
     and status='running' and lease_expires_at>clock_timestamp()
   for update;
  if not found then raise exception 'task lease is not current'; end if;

  select * into v_existing from nexus.task_effects where task_id=p_task_id;
  if found then
    if v_existing.effect_type<>'knowledge.ingest' then raise exception 'task effect type mismatch'; end if;
    return v_existing.result_ref::uuid;
  end if;

  v_document_id:=public.nexus_ingest_knowledge(
    p_namespace=>p_namespace,p_title=>p_title,p_body=>p_body,p_source_uri=>p_source_uri,
    p_source_revision=>p_source_revision,p_provenance=>coalesce(p_provenance,'{}'::jsonb),
    p_sensitivity=>coalesce(p_sensitivity,'internal')
  );
  insert into nexus.task_effects(task_id,effect_type,result_ref)
  values(p_task_id,'knowledge.ingest',v_document_id::text);
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.effect.created','task',p_task_id::text,'success',gen_random_uuid()::text,
    jsonb_build_object('effect_type','knowledge.ingest','result_ref',v_document_id));
  return v_document_id;
end
$function$;

create or replace function public.nexus_record_worker_tick(p_worker text,p_invocation_id text,p_outcome text,p_task_id uuid default null,p_detail text default null)
returns boolean
language plpgsql security definer
set search_path=pg_catalog,nexus
as $function$
begin
  if p_worker is null or length(trim(p_worker)) not between 1 and 128
     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'worker.tick','worker_invocation',left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail));
  return true;
end
$function$;

revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
revoke all on function public.nexus_start_task(uuid,text,bigint,integer) from public,anon,authenticated;
revoke all on function public.nexus_heartbeat_task(uuid,text,bigint,integer) from public,anon,authenticated;
revoke all on function public.nexus_finish_task(uuid,text,bigint,boolean,text,text) from public,anon,authenticated;
revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public,anon,authenticated;
revoke all on function public.nexus_ingest_knowledge_task(uuid,text,bigint,text,text,text,text,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;
grant execute on function public.nexus_start_task(uuid,text,bigint,integer) to service_role;
grant execute on function public.nexus_heartbeat_task(uuid,text,bigint,integer) to service_role;
grant execute on function public.nexus_finish_task(uuid,text,bigint,boolean,text,text) to service_role;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
grant execute on function public.nexus_ingest_knowledge_task(uuid,text,bigint,text,text,text,text,text,jsonb,text) to service_role;

comment on function public.nexus_claim_task(text,integer) is 'Canonical Edge worker claim: runtime controls, one concurrency, bounded lease, fencing, expiry recovery, retry and audit.';
comment on function public.nexus_start_task(uuid,text,bigint,integer) is 'Atomically transitions a current unexpired claimed lease to running.';
comment on function public.nexus_heartbeat_task(uuid,text,bigint,integer) is 'Renews only a current unexpired running lease owned by the same worker/fence.';
comment on function public.nexus_finish_task(uuid,text,bigint,boolean,text,text) is 'Finalizes only a current unexpired lease; retry backoff and dead-letter are atomic with audit.';
comment on function public.nexus_ingest_knowledge_task(uuid,text,bigint,text,text,text,text,text,jsonb,text) is 'Creates one proposal-only knowledge effect per task ID, atomically with its idempotency record.';
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text) is 'Append-only audit evidence for every scheduled worker invocation.';

-- Retire the competing SQL scheduler if it was installed by an older migration.
do $scheduler$
declare v_job_id bigint; v_project_url text; v_worker_token text;
begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    if exists(select 1 from pg_extension where extname='pg_net') then
      if to_regclass('vault.decrypted_secrets') is null then
        raise exception 'Supabase Vault is required for the canonical worker scheduler';
      end if;
      select decrypted_secret into v_project_url from vault.decrypted_secrets where name='nexus_project_url';
      select decrypted_secret into v_worker_token from vault.decrypted_secrets where name='nexus_worker_token';
      if coalesce(v_project_url,'') not like 'https://%.supabase.co'
         or coalesce(v_worker_token,'') !~ '^[0-9a-f]{64}$' then
        raise exception 'canonical worker scheduler Vault secrets are missing or invalid';
      end if;
    else
      raise exception 'pg_net is required for the canonical Edge worker scheduler';
    end if;

    select jobid into v_job_id from cron.job where jobname='nexus-sql-worker-tick' limit 1;
    if v_job_id is not null then perform cron.unschedule(v_job_id); end if;

    perform cron.schedule(
      'nexus-edge-worker-tick','* * * * *',
      $command$
        select net.http_post(
          url:=(select decrypted_secret from vault.decrypted_secrets where name='nexus_project_url')
            || '/functions/v1/nexus-scheduled-worker',
          headers:=jsonb_build_object(
            'Content-Type','application/json',
            'x-nexus-worker-token',(select decrypted_secret from vault.decrypted_secrets where name='nexus_worker_token')
          ),
          body:=jsonb_build_object('source','pg_cron','scheduled_at',clock_timestamp()),
          timeout_milliseconds:=10000
        );
      $command$
    );
  end if;
end
$scheduler$;

commit;
