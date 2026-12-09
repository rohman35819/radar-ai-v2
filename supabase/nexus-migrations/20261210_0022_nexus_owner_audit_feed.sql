-- Owner-scoped, read-only NEXUS audit feed.
-- Exposes sanitized task lifecycle evidence without exposing raw payloads or other owners.
begin;

create index if not exists nexus_audit_actor_created_idx
  on nexus.audit_events(actor_id, created_at desc);
create index if not exists nexus_audit_entity_created_idx
  on nexus.audit_events(entity_type, entity_id, created_at desc)
  where entity_id is not null;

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
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid owner audit scope' using errcode = '22023';
  end if;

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
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
       or (e.entity_type = 'worker_invocation' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.metadata->>'task_id' and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'last_tick_at', (select max(created_at) from nexus.audit_events where action = 'worker.tick'),
    'outcomes', coalesce((
      select jsonb_object_agg(outcome, total)
      from (
        select metadata->>'outcome' as outcome, count(*) as total
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        group by metadata->>'outcome'
      ) counts
    ), '{}'::jsonb),
    'latest', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', actor_id,
        'outcome', metadata->>'outcome',
        'created_at', created_at
      ) order by created_at desc)
      from (
        select actor_id, metadata, created_at
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        order by created_at desc
        limit 10
      ) recent_ticks
    ), '[]'::jsonb)
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
       or (e.entity_type = 'worker_invocation' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.metadata->>'task_id' and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'last_tick_at', (select max(created_at) from nexus.audit_events where action = 'worker.tick'),
    'outcomes', coalesce((
      select jsonb_object_agg(outcome, total)
      from (
        select metadata->>'outcome' as outcome, count(*) as total
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        group by metadata->>'outcome'
      ) counts
    ), '{}'::jsonb),
    'latest', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', actor_id,
        'outcome', metadata->>'outcome',
        'created_at', created_at
      ) order by created_at desc)
      from (
        select actor_id, metadata, created_at
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        order by created_at desc
        limit 10
      ) recent_ticks
    ), '[]'::jsonb)
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
       or (e.entity_type = 'worker_invocation' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.metadata->>'task_id' and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'last_tick_at', (select max(created_at) from nexus.audit_events where action = 'worker.tick'),
    'outcomes', coalesce((
      select jsonb_object_agg(outcome, total)
      from (
        select metadata->>'outcome' as outcome, count(*) as total
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        group by metadata->>'outcome'
      ) counts
    ), '{}'::jsonb),
    'latest', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', actor_id,
        'outcome', metadata->>'outcome',
        'created_at', created_at
      ) order by created_at desc)
      from (
        select actor_id, metadata, created_at
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        order by created_at desc
        limit 10
      ) recent_ticks
    ), '[]'::jsonb)
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
       or (e.entity_type = 'worker_invocation' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.metadata->>'task_id' and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'last_tick_at', (select max(created_at) from nexus.audit_events where action = 'worker.tick'),
    'outcomes', coalesce((
      select jsonb_object_agg(outcome, total)
      from (
        select metadata->>'outcome' as outcome, count(*) as total
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        group by metadata->>'outcome'
      ) counts
    ), '{}'::jsonb),
    'latest', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', actor_id,
        'outcome', metadata->>'outcome',
        'created_at', created_at
      ) order by created_at desc)
      from (
        select actor_id, metadata, created_at
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        order by created_at desc
        limit 10
      ) recent_ticks
    ), '[]'::jsonb)
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
       or (e.entity_type = 'worker_invocation' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.metadata->>'task_id' and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'last_tick_at', (select max(created_at) from nexus.audit_events where action = 'worker.tick'),
    'outcomes', coalesce((
      select jsonb_object_agg(outcome, total)
      from (
        select metadata->>'outcome' as outcome, count(*) as total
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        group by metadata->>'outcome'
      ) counts
    ), '{}'::jsonb),
    'latest', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', actor_id,
        'outcome', metadata->>'outcome',
        'created_at', created_at
      ) order by created_at desc)
      from (
        select actor_id, metadata, created_at
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        order by created_at desc
        limit 10
      ) recent_ticks
    ), '[]'::jsonb)
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
       or (e.entity_type = 'worker_invocation' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.metadata->>'task_id' and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  select jsonb_build_object(
    'scope', 'GLOBAL_SANITIZED_WORKER_HEALTH',
    'last_tick_at', (select max(created_at) from nexus.audit_events where action = 'worker.tick'),
    'outcomes', coalesce((
      select jsonb_object_agg(outcome, total)
      from (
        select metadata->>'outcome' as outcome, count(*) as total
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        group by metadata->>'outcome'
      ) counts
    ), '{}'::jsonb),
    'latest', coalesce((
      select jsonb_agg(jsonb_build_object(
        'worker', actor_id,
        'outcome', metadata->>'outcome',
        'created_at', created_at
      ) order by created_at desc)
      from (
        select actor_id, metadata, created_at
        from nexus.audit_events
        where action = 'worker.tick'
          and metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled')
        order by created_at desc
        limit 10
      ) recent_ticks
    ), '[]'::jsonb)
  ) into v_worker_activity;

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks,
    'worker_activity', v_worker_activity
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'decision' end,
          'worker_outcome', case when e.metadata->>'outcome' in ('idle','succeeded','failed','lease_lost','disabled') then e.metadata->>'outcome' end,
          'worker_detail_code', case when e.metadata->>'detail' ~ '^[A-Za-z0-9_.:-]{1,96}        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
 then e.metadata->>'detail' end
        ))
      ) as item
    from nexus.audit_events e
    where e.actor_id = p_owner_subject
       or (e.entity_type = 'task' and exists (
         select 1 from nexus.tasks t
         where t.id::text = e.entity_id and t.requested_by = p_owner_subject
       ))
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
            when t.output_ref ~ '^[A-Za-z0-9_.:-]{1,96}$' then t.output_ref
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

  return jsonb_build_object(
    'ok', true,
    'scope', 'OWNER_ONLY',
    'data_boundary', 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY',
    'generated_at', clock_timestamp(),
    'events', v_events,
    'tasks', v_tasks
  );
end;
$fn$;

revoke all on function public.nexus_owner_audit_feed(text, integer) from public, anon, authenticated;
grant execute on function public.nexus_owner_audit_feed(text, integer) to service_role;

commit;
