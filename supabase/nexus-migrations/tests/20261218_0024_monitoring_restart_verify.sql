do $$
begin
  if (select count(*) from nexus.audit_events where correlation_id='monitoring-restart-proof'
      and action='monitoring.restart.probe' and outcome='success') <> 1 then
    raise exception 'audit event did not survive PostgreSQL restart';
  end if;
  if (select count(*) from nexus.tasks where id='00000000-0000-4000-8000-000000009495'
      and requested_by='monitoring-restart-owner' and status='queued'
      and attempt_count=2 and output_ref='lease_expired_retry') <> 1 then
    raise exception 'retryable task state did not survive PostgreSQL restart';
  end if;
  if (select count(*) from nexus.audit_events where correlation_id='monitoring-restart-task-finish'
      and entity_id='00000000-0000-4000-8000-000000009495' and outcome='failure') <> 1 then
    raise exception 'task retry/failure audit event did not survive PostgreSQL restart';
  end if;
end;
$;
