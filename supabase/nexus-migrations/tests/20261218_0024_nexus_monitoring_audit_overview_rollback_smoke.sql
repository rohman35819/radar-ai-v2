do $$
begin
  if to_regprocedure('public.nexus_owner_audit_feed(text,integer)') is not null then
    raise exception 'owner audit feed should be absent after rollback';
  end if;
  if exists (select 1 from pg_trigger where tgrelid='nexus.audit_events'::regclass
      and tgname in ('nexus_audit_events_no_update_delete','nexus_audit_events_no_truncate')
      and not tgisinternal) then
    raise exception 'append-only triggers should be removed after rollback';
  end if;
  if exists (select 1 from pg_trigger where tgrelid='nexus.audit_events'::regclass
      and tgname='nexus_audit_events_sanitize_insert' and not tgisinternal) then
    raise exception 'audit metadata sanitizer trigger should be removed after rollback';
  end if;
  if to_regprocedure('public.nexus_sanitize_audit_event_insert()') is not null
     or to_regprocedure('public.nexus_redact_audit_json(jsonb,text)') is not null then
    raise exception 'audit metadata sanitizer functions should be removed after rollback';
  end if;
  if to_regclass('nexus.nexus_audit_worker_invocation_uidx') is null then
    raise exception 'idempotent worker invocation index must remain for the hardened writer';
  end if;
  if (select count(*) from nexus.audit_events where correlation_id='monitoring-restart-proof') <> 1 then
    raise exception 'rollback must preserve all existing audit history';
  end if;
  if (select count(*) from nexus.tasks where id='00000000-0000-4000-8000-000000009495'
      and attempt_count=2 and output_ref='lease_expired_retry') <> 1
     or (select count(*) from nexus.audit_events where correlation_id='monitoring-restart-task-finish') <> 1 then
    raise exception 'rollback must preserve task retry and audit history';
  end if;
end;
$$;
