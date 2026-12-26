-- DISPOSABLE smoke test: cancellation, fencing, error sanitization,
-- idempotency conflict and least privilege. Never apply to production.
begin;

do $privileges$
declare v_denied boolean := false;
begin
  if has_function_privilege('anon', 'public.nexus_cancel_task(uuid,text,text,bigint)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.nexus_cancel_task(uuid,text,text,bigint)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.nexus_cancel_task(uuid,text,text,bigint)', 'EXECUTE') then
    raise exception 'cancellation RPC grants are not least-privilege';
  end if;
  set local role anon;
  begin
    perform public.nexus_cancel_task(gen_random_uuid(), 'intruder', null, null);
  exception when insufficient_privilege then v_denied := true;
  end;
  reset role;
  if not v_denied then raise exception 'anon executed cancellation'; end if;
end
$privileges$;

do $cancellation$
declare
  v_id uuid;
  v_task nexus.tasks%rowtype;
  v_queued_id uuid;
  v_cancel boolean;
  v_audit_count integer;
begin
  perform public.nexus_set_runtime_controls(
    true, false, false, 0::smallint, 1::smallint, 0::numeric,
    'cancel-smoke', 'Stage 0 cancellation smoke');

  -- Cancel a queued task; duplicate cancel and subsequent claim must fail.
  v_queued_id := public.nexus_enqueue_task(
    'system.healthcheck', 'cancel-smoke', 'cancel-queued-task', '{}', 50::smallint);
  if not public.nexus_cancel_task(v_queued_id, 'operator:div06', 'operator stop' || chr(10) || 'line2', null) then
    raise exception 'queued task could not be cancelled';
  end if;
  if public.nexus_cancel_task(v_queued_id, 'operator:div06', 'repeat', null) then
    raise exception 'duplicate cancellation was accepted';
  end if;
  if (select status from nexus.tasks where id = v_queued_id) <> 'cancelled' then
    raise exception 'cancelled task status invalid';
  end if;
  if (select count(*) from nexus.audit_events
       where entity_id = v_queued_id::text and action = 'task.cancel' and outcome = 'success') <> 1 then
    raise exception 'cancellation audit missing or duplicated';
  end if;
  if exists (select 1 from nexus.audit_events
              where entity_id = v_queued_id::text and metadata->>'reason' like E'%\n%') then
    raise exception 'cancellation reason was not sanitized';
  end if;

  -- Claim + start, then cancel with stale fencing token must be rejected;
  -- current fencing token cancels and frees the concurrency slot.
  insert into nexus.tasks(task_type, requested_by, autonomy_stage, idempotency_key, priority)
  values('system.healthcheck', 'cancel-smoke', 'observe', 'cancel-running-task', 60)
  returning id into v_id;
  select * into v_task from public.nexus_claim_task('cancel-worker-a', 90);
  if not found or v_task.id <> v_id then raise exception 'running-cancel fixture not claimed'; end if;
  if not public.nexus_start_task(v_id, 'cancel-worker-a', v_task.fencing_token, 90) then
    raise exception 'running-cancel fixture did not start';
  end if;

  if public.nexus_cancel_task(v_id, 'operator:div06', 'stale', v_task.fencing_token - 1) then
    raise exception 'stale fencing token cancelled active task';
  end if;
  if not public.nexus_cancel_task(v_id, 'operator:div06', 'kill active work', v_task.fencing_token) then
    raise exception 'fenced cancellation failed';
  end if;
  if public.nexus_heartbeat_task(v_id, 'cancel-worker-a', v_task.fencing_token, 90)
     or public.nexus_finish_task(v_id, 'cancel-worker-a', v_task.fencing_token, true, 'must-not-win', null) then
    raise exception 'cancelled task was finalized or heartbeat renewed';
  end if;
  if (select lease_owner is not null or lease_expires_at is not null from nexus.tasks where id = v_id) then
    raise exception 'cancelled task retained lease fields';
  end if;
  if (select count(*) from nexus.audit_events
       where entity_id = v_id::text and action = 'task.cancel'
         and metadata->>'previous_status' = 'running') <> 1 then
    raise exception 'cancellation audit did not capture previous_status';
  end if;

  -- Cancellation works even while Kill Switch is active (operator safety).
  perform public.nexus_set_runtime_controls(
    false, false, true, 0::smallint, 1::smallint, 0::numeric,
    'cancel-smoke', 'kill switch active during cancellation');
  v_id := public.nexus_enqueue_task(
    'system.healthcheck', 'cancel-smoke', 'cancel-under-kill-switch', '{}', 50::smallint);
  if not public.nexus_cancel_task(v_id, 'operator:div06', 'stop under kill switch', null) then
    raise exception 'cancellation failed under kill switch';
  end if;

  perform public.nexus_set_runtime_controls(
    false, true, true, 0::smallint, 1::smallint, 0::numeric,
    'cancel-smoke', 'restore fail-closed');
end
$cancellation$;

do $error_sanitization$
declare
  v_id uuid;
  v_task nexus.tasks%rowtype;
  v_overflow text;
  v_conflict boolean := false;
begin
  perform public.nexus_set_runtime_controls(
    true, false, false, 0::smallint, 1::smallint, 0::numeric,
    'cancel-smoke', 'Stage 0 error sanitization smoke');

  v_id := public.nexus_enqueue_task(
    'system.healthcheck', 'cancel-smoke', 'error-bound-check', '{}', 70::smallint);
  begin
    perform public.nexus_enqueue_task('system.healthcheck', 'cancel-smoke', 'error-bound-check', '{"different":true}', 70::smallint);
  exception when sqlstate 'P0001' then v_conflict := true;
  end;
  if not v_conflict then raise exception 'idempotency conflict did not fail closed'; end if;
  select * into v_task from public.nexus_claim_task('error-smoke-worker', 90);
  if not found or v_task.id <> v_id then raise exception 'error-bound task not claimed'; end if;
  if not public.nexus_start_task(v_id, 'error-smoke-worker', v_task.fencing_token, 90) then
    raise exception 'error-bound task did not start';
  end if;

  v_overflow := repeat('X', 3000);
  if not public.nexus_finish_task(v_id, 'error-smoke-worker', v_task.fencing_token, false, null, v_overflow) then
    raise exception 'error-bound task did not finalize';
  end if;
  if (select octet_length(output_ref) from nexus.tasks where id = v_id) > 2000 then
    raise exception 'worker error output_ref was not bounded';
  end if;
  if exists (select 1 from nexus.audit_events
              where entity_id = v_id::text and action = 'task.finish' and metadata::text like '%XXXX%') then
    raise exception 'raw worker error leaked into audit metadata';
  end if;
  if (select status from nexus.tasks where id = v_id) <> 'dead_letter' then
    raise exception 'failed max_attempts=1 task did not dead-letter';
  end if;

  perform public.nexus_set_runtime_controls(
    false, true, true, 0::smallint, 1::smallint, 0::numeric,
    'cancel-smoke', 'restore fail-closed');
end
$error_sanitization$;

rollback;
