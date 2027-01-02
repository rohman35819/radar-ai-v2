-- Durable audit restart probe for disposable PostgreSQL only.
insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values('test','monitoring-restart','monitoring.restart.probe','runtime',null,'success',
       'monitoring-restart-proof','{"purpose":"durability-proof"}')
on conflict do nothing;

-- Persist a retryable owner task and its correlated failure event as well.
insert into nexus.tasks(id,task_type,requested_by,status,output_ref,idempotency_key,attempt_count,max_attempts)
values('00000000-0000-4000-8000-000000009495','quant.analyze','monitoring-restart-owner','queued',
       'lease_expired_retry','monitoring-restart-task',2,3)
on conflict(id) do nothing;

insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values('worker','nexus-cron-worker','task.finish','task','00000000-0000-4000-8000-000000009495','failure',
       'monitoring-restart-task-finish','{"failure_code":"lease_expired_retry","attempt_count":2,"status":"queued"}'::jsonb)
on conflict do nothing;
