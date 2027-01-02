-- Additive Monitoring & Audit hardening (Hambatan 9). Disposable CI only;
-- never apply to production without explicit BOS approval.
--
-- Closes verified gaps in canonical nexus monitoring:
--   1. nexus_enqueue_task created tasks with no task.enqueue audit event.
--   2. Owner-scoped overview returned actor-based audit_count only, with no
--      owner-task-scoped audit history, failure summary or error reference.
--   3. Runtime control flags were exposed without distinguishing configuration
--      from observed worker/scheduler execution.
--
-- No new tables, no RLS/grant/permission change, no Kill Switch or autonomy
-- stage change, no secret or private business data access.
begin;

-- 1. Canonical 0018 enqueue + append-only task.enqueue audit on real insert.
create or replace function public.nexus_enqueue_task(
 p_task_type text,p_requested_by text,p_idempotency_key text,p_input_ref text default null,p_priority smallint default 0
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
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
  select id into v_agent_id from nexus.agents where division_code='04' and name='Quant Trading Agent'
   and version='1.0.0' and status='approved' and capability_manifest->>'read_public_market'='true'
   and capability_manifest->>'run_quant_engine'='true' and capability_manifest->>'execute_trade'='false'
   and capability_manifest->>'withdraw'='false' limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_input_ref is null or octet_length(p_input_ref)>2048 then raise exception 'quant input required or too large'; end if;
 end if;
 insert into nexus.tasks as existing(task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values(p_task_type,p_requested_by,v_agent_id,case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 -- Only a newly inserted task emits task.enqueue; idempotent replays stay silent.
 if (select count(*) from nexus.audit_events
      where action='task.enqueue' and entity_type='task' and entity_id=v_id::text) = 0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('service',left(trim(p_requested_by),128),'task.enqueue','task',v_id::text,'success',
   gen_random_uuid()::text,jsonb_build_object('task_type',p_task_type,
    'autonomy_stage',case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
    'priority',greatest(-100,least(100,coalesce(p_priority,0)))));
 end if;
 return v_id;
end $function$;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role;

-- 2. Owner-scoped overview with audit history, failure summary and honest monitoring.
create or replace function public.nexus_owner_scoped_platform_overview(p_owner_subject text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_runtime jsonb;
  v_agents jsonb;
  v_tasks jsonb;
  v_task_count bigint;
  v_audit_count bigint;
  v_task_audit_count bigint;
  v_audit_summary jsonb;
  v_failure_summary jsonb;
  v_recent_errors jsonb;
  v_worker_last_tick_at timestamptz;
  v_worker_tick_count_24h bigint;
  v_worker_observed boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' then
    raise exception 'invalid owner scope' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'worker_enabled', worker_enabled,
    'paused', paused,
    'kill_switch', kill_switch,
    'autonomy_stage', autonomy_stage,
    'max_concurrency', max_concurrency,
    'daily_budget_usd', daily_budget_usd
  ) into v_runtime from nexus.runtime_controls where id = true;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id,
    'division_code', division_code,
    'name', name,
    'version', version,
    'status', status,
    'created_at', created_at,
    'updated_at', updated_at
  ) order by division_code, name), '[]'::jsonb) into v_agents from nexus.agents;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id,
    'agent_id', t.assigned_agent_id,
    'type', t.task_type,
    'status', t.status,
    'priority', t.priority,
    'autonomy_stage', t.autonomy_stage,
    'attempt_count', t.attempt_count,
    'fencing_token', t.fencing_token,
    'error_ref', case when t.status in ('failed','dead_letter') and t.output_ref is not null
      then left(regexp_replace(t.output_ref,'[^[:print:]]',' ','g'),500) else null end,
    'created_at', t.created_at,
    'updated_at', t.updated_at
  ) order by t.created_at desc), '[]'::jsonb), count(*)
  into v_tasks, v_task_count
  from (
    select * from nexus.tasks
    where requested_by = p_owner_subject
    order by created_at desc
    limit 100
  ) t;

  -- Legacy actor-based count kept for backwards compatibility.
  select count(*) into v_audit_count
  from nexus.audit_events
  where actor_id = p_owner_subject;

  -- New: audit events attributed to this owner's tasks (never another owner's tasks).
  with grouped as (
    select e.action, e.outcome, count(*) as cnt
    from nexus.audit_events e
    join nexus.tasks t on t.id::text = e.entity_id
    where e.entity_type = 'task' and t.requested_by = p_owner_subject
    group by e.action, e.outcome
  )
  select coalesce(sum(cnt), 0),
         coalesce(jsonb_object_agg(action || ':' || outcome, cnt), '{}'::jsonb)
  into v_task_audit_count, v_audit_summary
  from grouped;

  select jsonb_build_object(
    'failed_tasks', (select count(*) from nexus.tasks where requested_by=p_owner_subject and status='failed'),
    'dead_letter_tasks', (select count(*) from nexus.tasks where requested_by=p_owner_subject and status='dead_letter'),
    'retry_queued_tasks', (select count(*) from nexus.tasks where requested_by=p_owner_subject and status='queued' and attempt_count>0),
    'denied_audit_events', (select count(*) from nexus.audit_events e join nexus.tasks t on t.id::text=e.entity_id
                            where e.entity_type='task' and t.requested_by=p_owner_subject and e.outcome='denied'),
    'lease_expired_events', (select count(*) from nexus.audit_events e join nexus.tasks t on t.id::text=e.entity_id
                             where e.entity_type='task' and t.requested_by=p_owner_subject and e.action='task.lease_expired')
  ) into v_failure_summary;

  select coalesce(jsonb_agg(jsonb_build_object(
    'task_id', t.id, 'status', t.status, 'attempt_count', t.attempt_count,
    'error_ref', left(regexp_replace(coalesce(t.output_ref,''),'[^[:print:]]',' ','g'),500),
    'updated_at', t.updated_at
  ) order by t.updated_at desc), '[]'::jsonb)
  into v_recent_errors
  from (
    select * from nexus.tasks
     where requested_by=p_owner_subject and status in ('failed','dead_letter')
     order by updated_at desc limit 10
  ) t;

  -- Global non-sensitive worker.tick evidence only (no detail payload exposure).
  select max(created_at), count(*)
  into v_worker_last_tick_at, v_worker_tick_count_24h
  from nexus.audit_events
  where action='worker.tick' and outcome='success' and created_at >= clock_timestamp() - interval '24 hours';

  v_worker_observed := v_worker_last_tick_at is not null
    and v_worker_last_tick_at >= clock_timestamp() - interval '5 minutes'
    and coalesce((v_runtime->>'worker_enabled')::boolean, false);

  return jsonb_build_object(
    'ok', true,
    'source', 'nexus',
    'scope', 'owner',
    'generated_at', now(),
    'runtime', coalesce(v_runtime, '{}'::jsonb),
    'agents', v_agents,
    'tasks', v_tasks,
    'task_count', v_task_count,
    'audit_count', v_audit_count,
    'task_audit_count', v_task_audit_count,
    'audit_summary', v_audit_summary,
    'failure_summary', v_failure_summary,
    'recent_errors', v_recent_errors,
    'monitoring', jsonb_build_object(
      'worker_last_tick_at', v_worker_last_tick_at,
      'worker_tick_count_24h', v_worker_tick_count_24h,
      'worker_observed', v_worker_observed,
      'scheduler_observed_from_audit', v_worker_observed,
      'note', 'Runtime flags are configuration, not proof of execution. Worker/scheduler activity is reported only from observed worker.tick audit events; absence of a recent tick must not be presented as active offline automation.'
    ),
    'data_boundary', 'OWNER_SCOPED_ONLY_NO_CROSS_OWNER_DATA'
  );
end;
$fn$;

revoke all on function public.nexus_owner_scoped_platform_overview(text) from public, anon, authenticated;
grant execute on function public.nexus_owner_scoped_platform_overview(text) to service_role;

comment on function public.nexus_enqueue_task(text,text,text,text,smallint) is
 'Canonical enqueue with append-only task.enqueue audit on first insert; idempotent replays do not duplicate audit.';
comment on function public.nexus_owner_scoped_platform_overview(text) is
 'Owner-scoped platform overview with task-scoped audit summary, bounded failure evidence and audit-derived worker observation.';
commit;
