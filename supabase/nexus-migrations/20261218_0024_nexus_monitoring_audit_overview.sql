-- Monitoring & audit closure: reuse the existing private audit_events/tasks tables.
-- No new table, production mutation, runtime permission or trading control is introduced.
begin;

create index if not exists nexus_audit_actor_created_idx
  on nexus.audit_events(actor_id, created_at desc);
create index if not exists nexus_audit_entity_created_idx
  on nexus.audit_events(entity_type, entity_id, created_at desc)
  where entity_id is not null;

-- One scheduled invocation is one durable audit event, even if its writer retries.
create unique index if not exists nexus_audit_worker_invocation_uidx
  on nexus.audit_events(correlation_id)
  where action = 'worker.tick' and entity_type = 'worker_invocation';

-- Protect the existing audit ledger from mutation by application and owner roles.
create or replace function public.nexus_reject_audit_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog
as $fn$
begin
  raise exception 'nexus.audit_events is append-only'
    using errcode = '55000';
end;
$fn$;

drop trigger if exists nexus_audit_events_no_update_delete on nexus.audit_events;
create trigger nexus_audit_events_no_update_delete
  before update or delete on nexus.audit_events
  for each row execute function public.nexus_reject_audit_mutation();

drop trigger if exists nexus_audit_events_no_truncate on nexus.audit_events;
create trigger nexus_audit_events_no_truncate
  before truncate on nexus.audit_events
  for each statement execute function public.nexus_reject_audit_mutation();

revoke all on function public.nexus_reject_audit_mutation() from public, anon, authenticated, service_role;
revoke all on table nexus.audit_events from anon, authenticated, service_role;

create or replace function public.nexus_record_worker_tick(
  p_worker text,
  p_invocation_id text,
  p_outcome text,
  p_task_id uuid default null,
  p_detail text default null
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, nexus
as $fn$
begin
  if p_worker is null or length(trim(p_worker)) not between 1 and 128
     or p_worker !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',
      case when p_detail is null then null
        when p_detail ~ '^[A-Za-z0-9_.:-]{1,96}
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_finish_task(
  p_id uuid,p_worker text,p_fencing_token bigint,p_success boolean,
  p_output_ref text default null,p_error text default null
) returns boolean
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
      else case when p_error in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then p_error else 'EXECUTION_FAILED_DETAILS_REDACTED' end
    end,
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
    gen_random_uuid()::text,jsonb_strip_nulls(jsonb_build_object(
      'status',v_next_status,'attempt_count',v_task.attempt_count,
      'max_attempts',v_task.max_attempts,'fencing_token',p_fencing_token,
      'failure_code',case when not p_success then v_task.output_ref else null end,
      'retry_available_at',case when v_next_status='queued' then v_task.available_at else null end
    )));
  return true;
end
$function$;

revoke all on function public.nexus_finish_task(uuid,text,bigint,boolean,text,text) from public,anon,authenticated;
grant execute on function public.nexus_finish_task(uuid,text,bigint,boolean,text,text) to service_role;
comment on function public.nexus_finish_task(uuid,text,bigint,boolean,text,text)
  is 'Fenced task finalization with bounded retry, safe failure codes and atomic audit evidence.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then p_detail
        else 'redacted_error_detail' end)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'reason' end,
          'failure_code', case when e.metadata->>'failure_code' in ('quant_agent_execution_failed','task_type_not_allowed','quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid','exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed','quant_result_too_large','quant_agent_not_assigned','invalid_division_code','orchestration_goal_missing','division_result_persist_failed','task_evaluation_persist_failed','task_evaluation_not_recorded','orchestrator_not_available','orchestrator_self_message','division_result_message_failed','task_deadline_expired','lease_expired_retry','lease_expired_attempts_exhausted','EXECUTION_FAILED_DETAILS_REDACTED') then e.metadata->>'failure_code' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then p_detail
        else 'redacted_error_detail' end)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'reason'
        when e.metadata->>'failure_code' in ('quant_agent_execution_failed','task_type_not_allowed','quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid','exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed','quant_result_too_large','quant_agent_not_assigned','invalid_division_code','orchestration_goal_missing','division_result_persist_failed','task_evaluation_persist_failed','task_evaluation_not_recorded','orchestrator_not_available','orchestrator_self_message','division_result_message_failed','task_deadline_expired','lease_expired_retry','lease_expired_attempts_exhausted','EXECUTION_FAILED_DETAILS_REDACTED') then e.metadata->>'failure_code'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then p_detail
        else 'redacted_error_detail' end)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'reason' end,
          'failure_code', case when e.metadata->>'failure_code' in ('quant_agent_execution_failed','task_type_not_allowed','quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid','exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed','quant_result_too_large','quant_agent_not_assigned','invalid_division_code','orchestration_goal_missing','division_result_persist_failed','task_evaluation_persist_failed','task_evaluation_not_recorded','orchestrator_not_available','orchestrator_self_message','division_result_message_failed','task_deadline_expired','lease_expired_retry','lease_expired_attempts_exhausted','EXECUTION_FAILED_DETAILS_REDACTED') then e.metadata->>'failure_code' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then p_detail
        else 'redacted_error_detail' end)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_invocation_id is null or length(trim(p_invocation_id)) not between 1 and 128
     or p_invocation_id !~ '^[A-Za-z0-9_.:-]{1,128}
     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;

     or p_outcome is null or p_outcome not in ('idle','succeeded','failed','lease_lost','disabled')
     or (p_detail is not null and length(p_detail)>500) then
    raise exception 'invalid worker tick event';
  end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id,
    outcome, correlation_id, metadata
  )
  values(
    'worker', left(p_worker,128), 'worker.tick', 'worker_invocation',
    left(p_invocation_id,128),
    case when p_outcome in ('failed','lease_lost') then 'failure' else 'success' end,
    left(p_invocation_id,128),
    jsonb_build_object('outcome',p_outcome,'task_id',p_task_id,'detail',p_detail)
  )
  on conflict (correlation_id)
    where action = 'worker.tick' and entity_type = 'worker_invocation'
  do nothing;

  return true;
end;
$fn$;

revoke all on function public.nexus_record_worker_tick(text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.nexus_record_worker_tick(text,text,text,uuid,text) to service_role;
comment on function public.nexus_record_worker_tick(text,text,text,uuid,text)
  is 'Idempotent append-only evidence for each scheduled worker invocation.';

create or replace function public.nexus_owner_audit_feed(
  p_owner_subject text,
  p_limit integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_events jsonb;
  v_tasks jsonb;
  v_worker_activity jsonb;
  v_queue_counts jsonb;
  v_stage_counts jsonb;
  v_failure_codes jsonb;
  v_quant_outcomes jsonb;
  v_recent_system_events jsonb;
  v_running_count bigint;
  v_worker_enabled boolean;
  v_paused boolean;
  v_kill_switch boolean;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

  select worker_enabled, paused, kill_switch
    into v_worker_enabled, v_paused, v_kill_switch
  from nexus.runtime_controls where id = true;

  select count(*) into v_running_count
  from nexus.tasks where status = 'running';

  -- Detailed events and tasks are strictly scoped to the authenticated owner.
  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_events
  from (
    select
      e.created_at,
      jsonb_build_object(
        'id', e.id,
        'action', e.action,
        'entity_type', e.entity_type,
        'entity_id', e.entity_id,
        'outcome', e.outcome,
        'correlation_id', e.correlation_id,
        'created_at', e.created_at,
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'reason', case when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason' end,
          'status', case when e.metadata->>'status' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'status' end,
          'task_type', case when e.metadata->>'task_type' ~ '^[A-Za-z0-9_.:-]{1,64}$' then e.metadata->>'task_type' end,
          'attempt_count', case when e.metadata->>'attempt_count' ~ '^[0-9]{1,3}$' then e.metadata->>'attempt_count' end,
          'max_attempts', case when e.metadata->>'max_attempts' ~ '^[0-9]{1,3}$' then e.metadata->>'max_attempts' end,
          'blocker_code', case when e.metadata->>'blocker_code' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'blocker_code' end,
          'decision', case when e.metadata->>'decision' ~ '^[A-Za-z0-9_.:-]{1,48}$' then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or exists (
         select 1 from nexus.tasks t
         where t.requested_by = p_owner_subject
           and (t.id::text = e.entity_id or t.id::text = e.metadata->>'task_id')
       )
    order by e.created_at desc
    limit p_limit
  ) recent;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
  from (
    select
      t.created_at,
      jsonb_build_object(
        'task_id', t.id,
        'task_type', t.task_type,
        'status', t.status,
        'attempt_count', t.attempt_count,
        'max_attempts', t.max_attempts,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'failure_reason', case
          when t.status in ('failed','dead_letter')
            or (t.status = 'queued' and t.attempt_count > 0)
          then case
            when t.output_ref in (
              'quant_agent_execution_failed',
              'task_type_not_allowed',
              'quant_symbol_missing_or_invalid',
              'quant_timeframe_missing_or_invalid',
              'exchange_adapter_status_unavailable',
              'exchange_adapter_safety_contract_failed',
              'quant_result_too_large',
              'quant_agent_not_assigned',
              'invalid_division_code',
              'orchestration_goal_missing',
              'division_result_persist_failed',
              'task_evaluation_persist_failed',
              'task_evaluation_not_recorded',
              'orchestrator_not_available',
              'orchestrator_self_message',
              'division_result_message_failed',
              'task_deadline_expired',
              'lease_expired_retry',
              'lease_expired_attempts_exhausted'
            ) then t.output_ref
            else 'EXECUTION_FAILED_DETAILS_REDACTED'
          end
          else null
        end
      ) as item
    from nexus.tasks t
    where t.requested_by = p_owner_subject
    order by t.created_at desc
    limit 50
  ) recent;

  -- Platform-wide information below is deliberately aggregate-only. No task IDs,
  -- raw inputs/outputs, owner IDs, worker invocation IDs or credentials are returned.
  select coalesce(jsonb_object_agg(status, total), '{}'::jsonb)
    into v_queue_counts
  from (
    select status, count(*)::bigint as total
    from nexus.tasks
    group by status
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'count', total
    ) order by task_type, status), '[]'::jsonb)
    into v_stage_counts
  from (
    select task_type, status, count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
    group by task_type, status
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
      'task_type', task_type, 'status', status, 'reason_code', reason_code, 'count', total
    ) order by total desc, task_type), '[]'::jsonb)
    into v_failure_codes
  from (
    select task_type, status,
      case when output_ref in (
        'quant_agent_execution_failed','task_type_not_allowed',
        'quant_symbol_missing_or_invalid','quant_timeframe_missing_or_invalid',
        'exchange_adapter_status_unavailable','exchange_adapter_safety_contract_failed',
        'quant_result_too_large','quant_agent_not_assigned','invalid_division_code',
        'orchestration_goal_missing','division_result_persist_failed',
        'task_evaluation_persist_failed','task_evaluation_not_recorded',
        'orchestrator_not_available','orchestrator_self_message',
        'division_result_message_failed','task_deadline_expired',
        'lease_expired_retry','lease_expired_attempts_exhausted',
        'binance_public_market_unavailable','ict_scan_contract_invalid',
        'quant_ict_result_id_invalid','quant_ict_decision_persist_failed'
      ) then output_ref else 'EXECUTION_FAILED_DETAILS_REDACTED' end as reason_code,
      count(*)::bigint as total
    from nexus.tasks
    where created_at >= now() - interval '24 hours'
      and (status in ('failed','dead_letter') or (status='queued' and attempt_count>0))
    group by task_type, status, reason_code
  ) f;

  select coalesce(jsonb_agg(jsonb_build_object('signal_state', signal_state, 'count', total)
      order by signal_state), '[]'::jsonb)
    into v_quant_outcomes
  from (
    select
      case
        when substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
          in ('NO_SIGNAL','SIGNAL_READY','SIGNAL_CONFIRMED','RISK_REJECTED')
        then substring(output_ref from '"signal_state"[[:space:]]*:[[:space:]]*"([^"]+)"')
        else 'UNCLASSIFIED'
      end as signal_state,
      count(*)::bigint as total
    from nexus.tasks
    where task_type='quant.analyze' and status='succeeded'
      and created_at >= now() - interval '24 hours'
    group by 1
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
      'action', action, 'entity_type', entity_type, 'outcome', outcome,
      'correlation_id', correlation_id, 'created_at', created_at,
      'reason_code', reason_code
    ) order by created_at desc), '[]'::jsonb)
    into v_recent_system_events
  from (
    select e.action, e.entity_type, e.outcome, e.correlation_id, e.created_at,
      case
        when e.metadata->>'detail' in (
          'quant_agent_execution_failed','task_type_not_allowed','task_deadline_expired',
          'lease_expired_retry','lease_expired_attempts_exhausted',
          'binance_public_market_unavailable','ict_scan_contract_invalid',
          'quant_ict_decision_persist_failed'
        ) then e.metadata->>'detail'
        when e.metadata->>'reason' ~ '^[A-Za-z0-9_.:-]{1,96}$' then e.metadata->>'reason'
        else null
      end as reason_code
    from nexus.audit_events e
    where e.actor_id in ('nexus-cron-worker','nexus-quant-scheduler','nexus-ict-scheduler')
      and e.created_at >= now() - interval '24 hours'
      and e.action in (
        'worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick',
        'task.finish','task.deadline_expired','task.start.denied','task.heartbeat.denied','task.finish.denied','task.enqueue.denied','quant.ict_scan.persisted'
      )
    order by e.created_at desc
    limit 30
  ) recent;

  with worker_sources(worker, action) as (
    values
      ('nexus-cron-worker','worker.tick'),
      ('nexus-quant-scheduler','quant.scheduler.tick'),
      ('nexus-ict-scheduler','quant.ict_scheduler.tick')
  )
  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'generated_at', now(),
    'last_tick_at', (select max(created_at) from nexus.audit_events
      where action='worker.tick' and actor_id='nexus-cron-worker'),
    'workers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', worker,
        'status', case
          when last_run_at is null or last_run_at < now() - interval '3 minutes' then 'stopped'
          when not coalesce(v_worker_enabled,false) or coalesce(v_paused,false) or coalesce(v_kill_switch,false) then 'stopped'
          when last_outcome in ('failure','denied') or worker_outcome in ('failed','lease_lost') then 'failed'
          when worker='nexus-cron-worker' and v_running_count>0 then 'busy'
          else 'active'
        end,
        'last_run_at', last_run_at,
        'last_outcome', coalesce(worker_outcome,last_outcome),
        'runs_24h', runs_24h,
        'failures_24h', failures_24h,
        'last_error_code', last_error_code
      ) order by worker)
      from (
        select w.worker, latest.created_at as last_run_at, latest.outcome as last_outcome,
          latest.metadata->>'outcome' as worker_outcome,
          stats.runs_24h, stats.failures_24h,
          case when latest.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}$'
            then latest.metadata->>'detail' else null end as last_error_code
        from worker_sources w
        left join lateral (
          select e.created_at,e.outcome,e.metadata
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
          order by e.created_at desc limit 1
        ) latest on true
        left join lateral (
          select count(*) filter(where e.created_at>=now()-interval '24 hours')::bigint as runs_24h,
            count(*) filter(where e.created_at>=now()-interval '24 hours'
              and (e.outcome in ('failure','denied') or e.metadata->>'outcome' in ('failed','lease_lost')))::bigint as failures_24h
          from nexus.audit_events e
          where e.actor_id=w.worker and e.action=w.action
        ) stats on true
      ) worker_rows
    ), '[]'::jsonb),
    'task_counts', coalesce(v_queue_counts,'{}'::jsonb),
    'stage_counts_24h', coalesce(v_stage_counts,'[]'::jsonb),
    'failure_codes_24h', coalesce(v_failure_codes,'[]'::jsonb),
    'quant_outcomes_24h', coalesce(v_quant_outcomes,'[]'::jsonb),
    'recent_events', coalesce(v_recent_system_events,'[]'::jsonb),
    'retry_count', (select count(*)::bigint from nexus.tasks
      where created_at>=now()-interval '24 hours' and status='queued' and attempt_count>0),
    'audit_events_24h', (select count(*)::bigint from nexus.audit_events
      where created_at>=now()-interval '24 hours')
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES',
    'generated_at', now(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
