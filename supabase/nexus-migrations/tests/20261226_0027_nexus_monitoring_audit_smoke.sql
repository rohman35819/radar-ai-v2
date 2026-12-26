-- DISPOSABLE smoke: Hambatan 9 Monitoring & Audit (additive 0027).
-- Never apply to production.
begin;

do $privileges$
declare v_denied boolean := false;
begin
  if has_function_privilege('anon','public.nexus_enqueue_task(text,text,text,text,smallint)','EXECUTE')
     or has_function_privilege('authenticated','public.nexus_owner_scoped_platform_overview(text)','EXECUTE')
     or not has_function_privilege('service_role','public.nexus_owner_scoped_platform_overview(text)','EXECUTE') then
    raise exception 'monitoring RPC grants are not least-privilege';
  end if;
  set local role anon;
  begin
    perform public.nexus_owner_scoped_platform_overview('h9-owner-a');
  exception when insufficient_privilege then v_denied := true;
  end;
  reset role;
  if not v_denied then raise exception 'anon executed owner-scoped overview'; end if;
end
$privileges$;

do $monitoring_audit$
declare
  v_id uuid;
  v_dup uuid;
  v_fail_id uuid;
  v_task nexus.tasks%rowtype;
  v_overview jsonb;
  v_other jsonb;
  v_expected_observed boolean;
  v_enqueue_audits integer;
  v_enqueue_signature text[] := array['task.enqueue:success','task.claim:success','task.start:success','task.finish:success'];
  v_sig text;
begin
  perform public.nexus_set_runtime_controls(
    true, false, false, 0::smallint, 1::smallint, 0::numeric,
    'h9-monitoring-smoke', 'Hambatan 9 monitoring smoke');

  v_id := public.nexus_enqueue_task('system.healthcheck','h9-owner-a','h9-enqueue-audit','{}',90::smallint);
  v_dup := public.nexus_enqueue_task('system.healthcheck','h9-owner-a','h9-enqueue-audit','{}',90::smallint);
  if v_id is distinct from v_dup then raise exception 'idempotent enqueue returned different task'; end if;
  select count(*) into v_enqueue_audits from nexus.audit_events
   where entity_type='task' and entity_id=v_id::text and action='task.enqueue' and outcome='success';
  if v_enqueue_audits <> 1 then raise exception 'task.enqueue audit missing or duplicated'; end if;

  select * into v_task from public.nexus_claim_task('h9-worker',90);
  if not found or v_task.id <> v_id then raise exception 'h9 task not claimed'; end if;
  if not public.nexus_start_task(v_id,'h9-worker',v_task.fencing_token,90)
     or not public.nexus_heartbeat_task(v_id,'h9-worker',v_task.fencing_token,90)
     or not public.nexus_finish_task(v_id,'h9-worker',v_task.fencing_token,true,'healthcheck-ok',null) then
    raise exception 'h9 lifecycle failed';
  end if;

  -- Failure evidence: bounded error stored in tasks.output_ref, surfaced in owner overview.
  v_fail_id := public.nexus_enqueue_task('system.healthcheck','h9-owner-a','h9-failure-audit','{}',80::smallint);
  select * into v_task from public.nexus_claim_task('h9-worker',90);
  if not found or v_task.id <> v_fail_id then raise exception 'h9 failure fixture not claimed'; end if;
  if not public.nexus_start_task(v_fail_id,'h9-worker',v_task.fencing_token,90)
     or not public.nexus_finish_task(v_fail_id,'h9-worker',v_task.fencing_token,false,null,repeat('E',3000)) then
    raise exception 'h9 failure fixture did not dead-letter';
  end if;

  -- Monitoring must derive worker_observed ONLY from recent worker.tick audit
  -- plus worker_enabled; never from runtime flags alone.
  v_expected_observed := exists (
    select 1 from nexus.audit_events
     where action='worker.tick' and outcome='success'
       and created_at >= clock_timestamp() - interval '5 minutes'
  );
  v_overview := public.nexus_owner_scoped_platform_overview('h9-owner-a');
  if v_overview->>'scope' <> 'owner'
     or v_overview->>'data_boundary' <> 'OWNER_SCOPED_ONLY_NO_CROSS_OWNER_DATA' then
    raise exception 'owner scope envelope changed';
  end if;
  if (v_overview->>'task_count')::integer <> 2
     or (v_overview->>'task_audit_count')::integer < 8 then
    raise exception 'owner task/audit counts incomplete';
  end if;
  if (v_overview->'failure_summary'->>'dead_letter_tasks')::integer < 1
     or (v_overview->'recent_errors')::jsonb = '[]'::jsonb then
    raise exception 'failure summary or recent_errors missing';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(v_overview->'tasks') t
    where (t->>'id') = v_fail_id::text and (t->>'error_ref') like 'E%'
      and octet_length(t->>'error_ref') <= 500
  ) then
    raise exception 'bounded error_ref not surfaced for failed task';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(v_overview->'tasks') t
    where (t->>'id') = v_id::text and (t->>'error_ref') is null
  ) then
    raise exception 'succeeded task must not expose error_ref';
  end if;
  if (v_overview->'monitoring'->>'worker_observed')::boolean is distinct from v_expected_observed then
    raise exception 'monitoring did not derive worker_observed from worker.tick audit';
  end if;
  foreach v_sig in array v_enqueue_signature loop
    if (v_overview->'audit_summary'->>v_sig) is null then
      raise exception 'audit summary missing %', v_sig;
    end if;
  end loop;

  -- Owner B must not see owner A's tasks, failures or task-scoped audit.
  v_other := public.nexus_owner_scoped_platform_overview('h9-owner-b');
  if (v_other->>'task_count')::integer <> 0
     or (v_other->>'task_audit_count')::integer <> 0
     or v_other::text like '%h9-failure-audit%' or v_other->'recent_errors' <> '[]'::jsonb then
    raise exception 'cross-owner task/audit leakage in monitoring overview';
  end if;

  -- After a real worker.tick audit, monitoring reports observed activity truthfully.
  if not public.nexus_record_worker_tick('h9-scheduler','h9-tick-1','succeeded',v_id,'h9 smoke tick') then
    raise exception 'worker tick audit failed';
  end if;
  v_overview := public.nexus_owner_scoped_platform_overview('h9-owner-a');
  if (v_overview->'monitoring'->>'worker_observed')::boolean is not true
     or (v_overview->'monitoring'->>'scheduler_observed_from_audit')::boolean is not true
     or (v_overview->'monitoring'->>'worker_tick_count_24h')::integer < 1
     or (v_overview->'monitoring'->>'worker_last_tick_at') is null then
    raise exception 'worker observation did not follow worker.tick audit';
  end if;
  if (v_overview->'monitoring')::text like '%h9 smoke tick%' then
    raise exception 'worker.tick detail payload leaked into overview';
  end if;

  -- Invalid owner scope still rejected with 22023.
  begin
    perform public.nexus_owner_scoped_platform_overview('');
    raise exception 'invalid owner accepted';
  exception when sqlstate '22023' then null;
  end;

  perform public.nexus_set_runtime_controls(
    false, true, true, 0::smallint, 1::smallint, 0::numeric,
    'h9-monitoring-smoke', 'restore fail-closed');
end
$monitoring_audit$;

rollback;
