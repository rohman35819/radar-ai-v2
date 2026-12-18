-- Disposable PostgreSQL proof for Monitoring & Audit.
begin;

-- The baseline runtime-controls migration deliberately defaults to disabled,
-- paused and kill-switched. Enable only this disposable smoke transaction so
-- the worker health assertions exercise active/failed heartbeat states.
set local role service_role;
select public.nexus_set_runtime_controls(
  true, false, false, 0::smallint, 1::smallint, 0::numeric,
  'monitoring-smoke', 'disposable Monitoring & Audit fixture only'
);
reset role;

do $privileges$
begin
  if has_table_privilege('anon','nexus.audit_events','SELECT')
     or has_table_privilege('authenticated','nexus.audit_events','SELECT')
     or has_table_privilege('service_role','nexus.audit_events','SELECT')
     or has_table_privilege('anon','nexus.audit_events','INSERT')
     or has_table_privilege('authenticated','nexus.audit_events','INSERT')
     or has_table_privilege('service_role','nexus.audit_events','INSERT') then
    raise exception 'application roles must not directly access the private audit table';
  end if;
  if not (select relrowsecurity and relforcerowsecurity from pg_class where oid='nexus.audit_events'::regclass) then
    raise exception 'audit_events must retain forced RLS';
  end if;
  if has_function_privilege('anon','public.nexus_owner_audit_feed(text,integer)','EXECUTE')
     or has_function_privilege('authenticated','public.nexus_owner_audit_feed(text,integer)','EXECUTE')
     or not has_function_privilege('service_role','public.nexus_owner_audit_feed(text,integer)','EXECUTE') then
    raise exception 'owner audit feed privilege boundary is invalid';
  end if;
end;
$privileges$;

insert into nexus.tasks(id,task_type,requested_by,status,output_ref,idempotency_key,attempt_count,max_attempts)
values
 ('00000000-0000-4000-8000-000000009401','quant.analyze','audit-feed-owner-A','dead_letter','quant_agent_execution_failed','audit-feed-a-1',3,3),
 ('00000000-0000-4000-8000-000000009402','quant.analyze','audit-feed-owner-B','dead_letter','private_owner_b_failure','audit-feed-b-1',3,3),
 ('00000000-0000-4000-8000-000000009403','quant.analyze','audit-feed-owner-A','succeeded','quant.analyze:{"signal_state":"NO_SIGNAL"}','audit-feed-a-2',1,3),
 ('00000000-0000-4000-8000-000000009404','quant.analyze','audit-feed-owner-A','failed','{"raw":"must_not_leak","api_key":"must_not_leak"}','audit-feed-a-3',1,3),
 ('00000000-0000-4000-8000-000000009405','quant.analyze','audit-feed-owner-A','queued','lease_expired_retry','audit-feed-a-4',2,3),
 ('00000000-0000-4000-8000-000000009407','quant.analyze','audit-feed-owner-A','queued','', 'audit-feed-finish-reason',3,3),
 ('00000000-0000-4000-8000-000000009408','quant.analyze','audit-feed-owner-A','queued','', 'audit-feed-finish-redact',3,3),
 ('00000000-0000-4000-8000-000000009409','quant.analyze','audit-feed-owner-A','queued','', 'audit-feed-owner-running',1,3)
on conflict(id) do nothing;

update nexus.tasks set status='running',lease_owner='nexus-cron-worker',fencing_token=1,lease_expires_at=now()+interval '5 minutes'
where id in ('00000000-0000-4000-8000-000000009407','00000000-0000-4000-8000-000000009408','00000000-0000-4000-8000-000000009409');

insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values('user','audit-feed-owner-A','audit.redaction.test','task','00000000-0000-4000-8000-000000009401','success',
  'audit-feed-redaction',
  '{"api_key":"test-key","authorization":"Bearer secret-value-1234567890","goal":"private orchestration goal","reason":"risk_filter_rejected","detail":"raw error secret-value","task_type":"quant.analyze","status":"succeeded","nested":{"access_token":"nested-secret"}}'::jsonb);

do $redaction$
declare v_meta jsonb;
begin
  select metadata into v_meta from nexus.audit_events where correlation_id='audit-feed-redaction';
  if v_meta->>'api_key' is distinct from '[REDACTED]'
     or v_meta->>'authorization' is distinct from '[REDACTED]'
     or v_meta->>'goal' is distinct from '[REDACTED_FREEFORM]'
     or v_meta->>'detail' is distinct from 'redacted_error_detail'
     or v_meta->>'reason' is distinct from 'risk_filter_rejected'
     or v_meta->>'task_type' is distinct from 'quant.analyze'
     or v_meta->'nested'->>'access_token' is distinct from '[REDACTED]'
     or v_meta::text like '%secret-value%' then
    raise exception 'audit insert sanitizer failed to redact secret/freeform metadata';
  end if;
end;
$redaction$;

insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values
 ('worker','worker-a','task.finish','task','00000000-0000-4000-8000-000000009401','failure','audit-feed-corr-a',
  '{"reason":"risk_filter_rejected","status":"dead_letter","attempt_count":3,"raw_payload":"must_not_leak","api_key":"must_not_leak"}'),
 ('worker','worker-b','task.finish','task','00000000-0000-4000-8000-000000009402','failure','audit-feed-corr-b',
  '{"reason":"private_owner_b_failure"}'),
 ('user','audit-feed-owner-A','audit.view','task','00000000-0000-4000-8000-000000009403','success','audit-feed-view-a','{}'),
 ('worker','nexus-quant-scheduler','quant.scheduler.tick','scheduler',null,'success','audit-feed-quant-scheduler','{"outcome":"success"}');

set local role service_role;
select public.nexus_finish_task('00000000-0000-4000-8000-000000009407','nexus-cron-worker',1,false,null,'quant_agent_execution_failed');
select public.nexus_finish_task('00000000-0000-4000-8000-000000009408','nexus-cron-worker',1,false,null,'Authorization Bearer secret-value');
select public.nexus_record_worker_tick('nexus-cron-worker','00000000-0000-4000-8000-000000009497','succeeded',null,'quant.analyze|api_key=secret-value');
select public.nexus_record_worker_tick('nexus-cron-worker','00000000-0000-4000-8000-000000009498','failed',null,'Authorization Bearer secret-value');
select public.nexus_record_worker_tick('nexus-cron-worker','00000000-0000-4000-8000-000000009499','failed',null,'quant_agent_execution_failed');
select public.nexus_record_worker_tick('nexus-cron-worker','00000000-0000-4000-8000-000000009499','failed',null,'quant_agent_execution_failed');
reset role;

do $failure_reason$
begin
  if (select metadata->>'failure_code' from nexus.audit_events
      where action='task.finish' and entity_id='00000000-0000-4000-8000-000000009407') is distinct from 'quant_agent_execution_failed' then
    raise exception 'task finish audit must preserve the safe failure reason';
  end if;
  if (select metadata->>'failure_code' from nexus.audit_events
      where action='task.finish' and entity_id='00000000-0000-4000-8000-000000009408') is distinct from 'EXECUTION_FAILED_DETAILS_REDACTED' then
    raise exception 'task finish audit must redact unrecognized error detail';
  end if;
end;
$failure_reason$;

do $idempotency$
begin
  if (select count(*) from nexus.audit_events
      where action='worker.tick' and entity_type='worker_invocation'
        and correlation_id='00000000-0000-4000-8000-000000009499') <> 1 then
    raise exception 'worker invocation audit event was duplicated';
  end if;
  if (select metadata->>'detail' from nexus.audit_events
      where correlation_id='00000000-0000-4000-8000-000000009498') is distinct from 'redacted_error_detail' then
    raise exception 'worker log detail was not sanitized';
  end if;
  if (select metadata->>'detail' from nexus.audit_events
      where correlation_id='00000000-0000-4000-8000-000000009497') is distinct from 'task_completed' then
    raise exception 'successful worker summaries must be replaced with task_completed';
  end if;
end;
$idempotency$;

do $trigger_count$
declare v_count integer;
begin
  select count(*) into v_count from pg_trigger
  where tgrelid='nexus.audit_events'::regclass and not tgisinternal
    and tgname in ('audit_events_immutable','nexus_audit_events_no_update_delete');
  if v_count <> 1 then
    raise exception 'exactly one append-only update/delete trigger must exist, found %',v_count;
  end if;
end;
$trigger_count$;

do $append_only$
declare v_blocked boolean;
begin
  v_blocked := false;
  begin
    update nexus.audit_events set outcome='success' where correlation_id='audit-feed-corr-a';
  exception when sqlstate '55000' or sqlstate '23514' then v_blocked := true;
  end;
  if not v_blocked then raise exception 'audit UPDATE must be rejected'; end if;

  v_blocked := false;
  begin
    delete from nexus.audit_events where correlation_id='audit-feed-corr-a';
  exception when sqlstate '55000' or sqlstate '23514' then v_blocked := true;
  end;
  if not v_blocked then raise exception 'audit DELETE must be rejected'; end if;

  v_blocked := false;
  begin
    execute 'truncate table nexus.audit_events';
  exception when sqlstate '55000' or sqlstate '23514' then v_blocked := true;
  end;
  if not v_blocked then raise exception 'audit TRUNCATE must be rejected'; end if;
end;
$append_only$;

do $scope$
declare v_a jsonb; v_b jsonb; v_empty jsonb; v_a_busy jsonb; v_b_busy jsonb; v_text text; v_worker jsonb;
begin
  set local role service_role;
  v_a := public.nexus_owner_audit_feed('audit-feed-owner-A', 20);
  v_b := public.nexus_owner_audit_feed('audit-feed-owner-B', 20);
  v_empty := public.nexus_owner_audit_feed('audit-feed-owner-C', 20);
  reset role;

  if v_a->>'scope' <> 'OWNER_ONLY'
     or v_a->>'data_boundary' <> 'OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_WORKER_HEALTH' then
    raise exception 'audit feed scope envelope is invalid';
  end if;
  v_text := v_a::text;
  if not exists (
    select 1 from jsonb_array_elements(v_a->'events') as e(item)
    where e.item->>'actor_id'='worker-a'
      and e.item->>'entity_id'='00000000-0000-4000-8000-000000009401'
      and e.item->>'correlation_id'='audit-feed-corr-a'
  ) then
    raise exception 'owner audit event must retain task/component/correlation identity';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(v_a->'worker_activity'->'recent_events') as e(item)
    where e.item->>'actor_id'='nexus-cron-worker'
      and not (e.item ? 'entity_id')
  ) then
    raise exception 'global worker events must identify the component without leaking owner task IDs';
  end if;
  if v_text like '%owner-B%' or v_text like '%private_owner_b_failure%'
     or v_text like '%must_not_leak%' or v_text like '%api_key%' or v_text like '%secret-value%' then
    raise exception 'other-owner or secret/raw payload data leaked';
  end if;
  if v_text not like '%risk_filter_rejected%' then
    raise exception 'owner task audit reason was not surfaced';
  end if;
  if v_text not like '%quant_agent_execution_failed%' then
    raise exception 'worker failure reason was not surfaced';
  end if;
  if v_text not like '%EXECUTION_FAILED_DETAILS_REDACTED%' then
    raise exception 'unrecognized failure detail must be redacted';
  end if;
  if v_text not like '%NO_SIGNAL%' then
    raise exception 'NO_SIGNAL must be represented as a non-system-failure outcome';
  end if;
  if v_text not like '%lease_expired_retry%' then
    raise exception 'retry reason was not surfaced';
  end if;
  if v_text not like '%GLOBAL_SANITIZED_WORKER_HEALTH%' then
    raise exception 'global worker summary must be explicitly labeled';
  end if;
  if v_text not like '%audit-feed-corr-a%' then
    raise exception 'owner-scoped correlation ID must be retained';
  end if;
  if v_text not like '%00000000-0000-4000-8000-000000009499%' then
    raise exception 'worker invocation correlation ID must be retained for traceability';
  end if;

  select w.item into v_worker
  from jsonb_array_elements(v_a->'worker_activity'->'workers') as w(item)
  where w.item->>'worker'='nexus-cron-worker';
  if v_worker->>'status' is distinct from 'failed' then
    raise exception 'latest failed worker invocation must be reported as failed';
  end if;
  select w.item into v_worker
  from jsonb_array_elements(v_a->'worker_activity'->'workers') as w(item)
  where w.item->>'worker'='nexus-quant-scheduler';
  if v_worker->>'status' is distinct from 'active' then
    raise exception 'recent successful scheduler tick must be reported active';
  end if;
  select w.item into v_worker
  from jsonb_array_elements(v_a->'worker_activity'->'workers') as w(item)
  where w.item->>'worker'='nexus-ict-scheduler';
  if v_worker->>'status' is distinct from 'stopped' then
    raise exception 'worker with no recent heartbeat must be reported stopped';
  end if;
  if v_a->'worker_activity'->>'task_counts_scope' is distinct from 'CURRENT_OWNER_ONLY' then
    raise exception 'task counts must be labelled current-owner-only';
  end if;
  if (v_a->'worker_activity'->'task_counts'->>'running')::bigint < 1 then
    raise exception 'owner-scoped task queue must include running tasks';
  end if;
  if v_a->'worker_activity'->>'recent_events_scope' is distinct from 'GLOBAL_WORKER_TICKS_ONLY' then
    raise exception 'cross-owner task lifecycle events must not be exposed';
  end if;
  if (v_a->'worker_activity'->'recent_events')::text like '%task.finish%' then
    raise exception 'global worker activity must not expose other owners task lifecycle events';
  end if;
  set local role service_role;
  perform public.nexus_record_worker_tick('nexus-cron-worker','00000000-0000-4000-8000-000000009496','succeeded',null,'quant.analyze|summary api_key=secret-value');
  v_a_busy := public.nexus_owner_audit_feed('audit-feed-owner-A',20);
  v_b_busy := public.nexus_owner_audit_feed('audit-feed-owner-B',20);
  reset role;
  select w.item into v_worker
  from jsonb_array_elements(v_a_busy->'worker_activity'->'workers') as w(item)
  where w.item->>'worker'='nexus-cron-worker';
  if v_worker->>'status' is distinct from 'busy' then
    raise exception 'worker must show busy only for the current owner running task';
  end if;
  select w.item into v_worker
  from jsonb_array_elements(v_b_busy->'worker_activity'->'workers') as w(item)
  where w.item->>'worker'='nexus-cron-worker';
  if v_worker->>'status' is distinct from 'active' then
    raise exception 'other owner must not influence current-owner busy hint';
  end if;
  if (select metadata->>'detail' from nexus.audit_events
      where correlation_id='00000000-0000-4000-8000-000000009496') is distinct from 'task_completed' then
    raise exception 'successful worker summary must be redacted to a fixed code';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(v_a->'worker_activity'->'stage_counts_24h') s
    where s->>'task_type'='quant.analyze' and s->>'status'='dead_letter'
  ) then raise exception 'automation stage status counts are missing'; end if;
  if not exists (
    select 1 from jsonb_array_elements(v_a->'worker_activity'->'failure_codes_24h') f
    where f->>'reason_code'='quant_agent_execution_failed'
  ) then raise exception 'failure reason aggregation is missing'; end if;
  if not exists (
    select 1 from jsonb_array_elements(v_a->'worker_activity'->'quant_outcomes_24h') q
    where q->>'signal_state'='NO_SIGNAL'
  ) then raise exception 'NO_SIGNAL must be distinguished from system failure'; end if;
  if jsonb_array_length(v_empty->'events') <> 0 or jsonb_array_length(v_empty->'tasks') <> 0 then
    raise exception 'unknown owner must receive no owner-scoped events or tasks';
  end if;
  if v_empty->'worker_activity'->>'scope' <> 'GLOBAL_SANITIZED_WORKER_HEALTH' then
    raise exception 'global worker summary must remain explicitly separated from owner data';
  end if;
  if (select count(*) from jsonb_array_elements(v_b->'tasks')) <> 1 then
    raise exception 'owner-B task feed should contain only owner-B task';
  end if;
  if v_a::text like '%00000000-0000-4000-8000-000000009402%' then
    raise exception 'owner A feed leaked owner B task ID';
  end if;
  if (v_b->'worker_activity'->'task_counts'->>'dead_letter')::bigint <> 1 then
    raise exception 'owner B aggregate must include only owner B dead-letter task';
  end if;
  if (v_empty->'worker_activity'->'task_counts'->>'dead_letter') is not null then
    raise exception 'empty owner must not receive another owner task counts';
  end if;
end;
$scope$;

do $validation$
declare v_rejected boolean := false;
begin
  set local role service_role;
  begin perform public.nexus_owner_audit_feed('', 20);
  exception when sqlstate '22023' then v_rejected := true; end;
  begin perform public.nexus_owner_audit_feed('audit-feed-owner-A', 101);
  exception when sqlstate '22023' then v_rejected := true; end;
  reset role;
  if not v_rejected then raise exception 'invalid scope and unbounded limit must be rejected'; end if;
end;
$validation$;

rollback;
