-- Disposable PostgreSQL proof for owner-scoped audit history and safe failure reasons.
begin;

do $privileges$
declare v_denied boolean := false;
begin
  set local role anon;
  begin
    perform public.nexus_owner_audit_feed('audit-feed-owner-A', 20);
  exception when insufficient_privilege then v_denied := true;
  end;
  reset role;
  if not v_denied then raise exception 'anon must not execute owner audit feed'; end if;

  v_denied := false;
  set local role authenticated;
  begin
    perform public.nexus_owner_audit_feed('audit-feed-owner-A', 20);
  exception when insufficient_privilege then v_denied := true;
  end;
  reset role;
  if not v_denied then raise exception 'authenticated must not execute owner audit feed'; end if;
end;
$privileges$;

insert into nexus.tasks(id,task_type,requested_by,status,output_ref,idempotency_key,attempt_count,max_attempts)
values
 ('00000000-0000-4000-8000-000000009301','quant.analyze','audit-feed-owner-A','dead_letter','quant_agent_execution_failed','audit-feed-a-1',3,3),
 ('00000000-0000-4000-8000-000000009302','quant.analyze','audit-feed-owner-B','dead_letter','private_owner_b_failure','audit-feed-b-1',3,3),
 ('00000000-0000-4000-8000-000000009303','quant.analyze','audit-feed-owner-A','succeeded','{"raw":"must_not_leak"}','audit-feed-a-2',1,3),
 ('00000000-0000-4000-8000-000000009304','quant.analyze','audit-feed-owner-A','failed','{"raw":"must_not_leak"}','audit-feed-a-3',1,3)
on conflict(id) do nothing;

insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values
 ('worker','worker-a','task.finish','task','00000000-0000-4000-8000-000000009301','failure','audit-feed-corr-a',
  '{"reason":"risk_filter_rejected","status":"dead_letter","attempt_count":3,"raw_payload":"must_not_leak"}'),
 ('worker','worker-b','task.finish','task','00000000-0000-4000-8000-000000009302','failure','audit-feed-corr-b',
  '{"reason":"private_owner_b_failure"}'),
 ('worker','nexus-edge-worker','worker.tick','worker_invocation','audit-feed-invocation-a','failure','audit-feed-invocation-a',
  '{"outcome":"failed","task_id":"00000000-0000-4000-8000-000000009301","detail":"quant_agent_execution_failed"}'),
 ('worker','nexus-edge-worker','worker.tick','worker_invocation','audit-feed-invocation-idle','success','audit-feed-invocation-idle',
  '{"outcome":"idle","task_id":null,"detail":"queue_empty_or_runtime_controls_denied"}'),
 ('user','audit-feed-owner-A','audit.view','task','00000000-0000-4000-8000-000000009303','success','audit-feed-view-a','{}');

do $scope$
declare v_a jsonb; v_b jsonb; v_empty jsonb; v_text text;
begin
  set local role service_role;
  v_a := public.nexus_owner_audit_feed('audit-feed-owner-A', 20);
  v_b := public.nexus_owner_audit_feed('audit-feed-owner-B', 20);
  v_empty := public.nexus_owner_audit_feed('audit-feed-owner-C', 20);
  reset role;

  if v_a->>'scope' <> 'OWNER_ONLY' or v_a->>'data_boundary' <> 'CURRENT_OWNER_TASKS_AND_EVENTS_ONLY' then
    raise exception 'audit feed scope envelope is invalid';
  end if;
  v_text := v_a::text;
  if v_text like '%owner-B%' or v_text like '%private_owner_b_failure%' or v_text like '%must_not_leak%' then
    raise exception 'other-owner or raw payload data leaked';
  end if;
  if v_text not like '%risk_filter_rejected%' then
    raise exception 'task audit reason was not surfaced: %', v_a;
  end if;
  if v_text not like '%quant_agent_execution_failed%' then
    raise exception 'task failure reason was not surfaced';
  end if;
  if v_text not like '%EXECUTION_FAILED_DETAILS_REDACTED%' then
    raise exception 'non-code failure details must be redacted';
  end if;
  if v_text not like '%worker_detail_code%' and v_text not like '%quant_agent_execution_failed%' then
    raise exception 'task-linked worker tick evidence must be visible';
  end if;
  if v_text not like '%GLOBAL_SANITIZED_WORKER_HEALTH%' or v_text not like '%idle%' then
    raise exception 'sanitized global worker health must be visible';
  end if;
  if v_text like '%audit-feed-invocation-idle%' or v_text like '%queue_empty_or_runtime_controls_denied%' then
    raise exception 'worker invocation IDs and raw detail must not be exposed';
  end if;
  if jsonb_array_length(v_empty->'events') <> 0 or jsonb_array_length(v_empty->'tasks') <> 0 then
    raise exception 'unknown owner must receive no owner-scoped events or tasks';
  end if;
  if v_empty->'worker_activity'->>'scope' <> 'GLOBAL_SANITIZED_WORKER_HEALTH' then
    raise exception 'global worker summary must remain explicitly separated from owner data';
  end if;
  if (select count(*) from jsonb_array_elements(v_b->'tasks')) <> 1 then
    raise exception 'owner-B task feed should contain only owner-B task';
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
