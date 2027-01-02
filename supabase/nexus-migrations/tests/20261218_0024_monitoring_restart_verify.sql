do $restart_verify$
declare v_feed jsonb;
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
  set local role service_role;
  v_feed := public.nexus_owner_audit_feed('monitoring-restart-owner',20);
  reset role;
  if not exists (
    select 1 from jsonb_array_elements(v_feed->'tasks') as t(item)
    where coalesce(t.item->>'task_id', t.item->>'id')='00000000-0000-4000-8000-000000009495'
      and t.item->>'failure_reason'='lease_expired_retry'
  ) then
    raise exception 'owner audit feed did not read durable retry task after restart';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(v_feed->'events') as e(item)
    where e.item->>'correlation_id'='monitoring-restart-task-finish'
  ) then
    raise exception 'owner audit feed did not read durable task audit event after restart';
  end if;
end;
$restart_verify$;
