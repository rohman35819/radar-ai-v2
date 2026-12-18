-- Durable audit restart probe for disposable PostgreSQL only.
insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values('test','monitoring-restart','monitoring.restart.probe','runtime',null,'success',
       'monitoring-restart-proof','{"purpose":"durability-proof"}')
on conflict do nothing;
