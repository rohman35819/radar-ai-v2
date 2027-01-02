-- DISPOSABLE STAGE 0 PROOF — Divisi 06 / Issue #243.
-- Never apply to production. Run only against a disposable PostgreSQL instance
-- after canonical NEXUS migrations 0001..0007.
--
-- Proves, with real RPC calls and persisted audit evidence:
--   1. Stage 0 admission gate: only system.healthcheck, observe, concurrency 1, Rp0.
--   2. Three observed enqueue -> claim -> start -> heartbeat -> finalize cycles.
--   3. Enqueue idempotency and duplicate/concurrent claim fencing.
--   4. Lease expiry -> dead-letter (max_attempts=1) and lease expiry -> recovery
--      with a higher fencing token (max_attempts=2); stale worker writes denied.
--   5. Kill switch, worker pause, and post-kill-switch start denial/recovery.
--
-- No LLM call, no external fetch, no side effect beyond nexus.tasks / audit_events.

-- Disposable-DB isolation: park unrelated queued tasks (for example fixture rows
-- from the owner-scoped overview smoke) so assertions about empty claims remain
-- deterministic. Never run this file outside a disposable test database.
update nexus.tasks set available_at = clock_timestamp() + interval '1 day'
 where status = 'queued' and requested_by not like 'div06-stage0-%';

do $stage0_controls$
declare v_controls nexus.runtime_controls%rowtype;
begin
  perform public.nexus_set_runtime_controls(
    true, false, false, 0::smallint, 1::smallint, 0::numeric,
    'div06-stage0-proof', 'Stage 0 read-only healthcheck proof');
  select * into v_controls from nexus.runtime_controls where id=true;
  if not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.autonomy_stage <> 0 or v_controls.max_concurrency <> 1
     or v_controls.daily_budget_usd is distinct from 0::numeric then
    raise exception 'Stage 0 controls mismatch';
  end if;
end
$stage0_controls$;

do $three_cycles$
declare
  v_id uuid;
  v_id_dup uuid;
  v_task nexus.tasks%rowtype;
  v_dup nexus.tasks%rowtype;
  v_cycle integer;
  v_result boolean;
  v_audit_count integer;
  v_tick_count integer;
  v_final_status text;
  v_final_output text;
  v_final_attempts integer;
  v_final_owner text;
  v_final_expiry timestamptz;
begin
  for v_cycle in 1..3 loop
    v_id := public.nexus_enqueue_task(
      'system.healthcheck', 'div06-stage0-proof', 'stage0-proof-cycle-' || v_cycle, '{}', 50::smallint);
    if v_id is null then raise exception 'cycle %: enqueue failed', v_cycle; end if;

    -- Idempotent enqueue: same requester + key must return the same durable task.
    v_id_dup := public.nexus_enqueue_task(
      'system.healthcheck', 'div06-stage0-proof', 'stage0-proof-cycle-' || v_cycle, '{}', 50::smallint);
    if v_id_dup is distinct from v_id then raise exception 'cycle %: enqueue not idempotent', v_cycle; end if;

    select * into v_task from public.nexus_claim_task('stage0-proof-worker', 90);
    if not found or v_task.id <> v_id or v_task.task_type <> 'system.healthcheck'
       or v_task.autonomy_stage <> 'observe' or v_task.status <> 'claimed'
       or v_task.attempt_count <> 1 or v_task.fencing_token < 1 then
      raise exception 'cycle %: claim/fencing invalid', v_cycle;
    end if;

    -- While one worker holds the only concurrency slot, a second claim must be empty.
    select * into v_dup from public.nexus_claim_task('stage0-proof-worker-2', 90);
    if found then raise exception 'cycle %: duplicate claim bypassed concurrency=1', v_cycle; end if;

    if not public.nexus_start_task(v_task.id, 'stage0-proof-worker', v_task.fencing_token, 90) then
      raise exception 'cycle %: start failed', v_cycle;
    end if;
    if not public.nexus_heartbeat_task(v_task.id, 'stage0-proof-worker', v_task.fencing_token, 90) then
      raise exception 'cycle %: heartbeat failed', v_cycle;
    end if;

    -- Deterministic read-only Stage 0 "execution": mirrors the Edge worker's
    -- system.healthcheck branch (no LLM, no network, no external side effect).
    if (select count(*) from nexus.tasks where id = v_task.id and status = 'running') <> 1 then
      raise exception 'cycle %: task not running before finalize', v_cycle;
    end if;

    if not public.nexus_finish_task(
      v_task.id, 'stage0-proof-worker', v_task.fencing_token, true,
      'stage0-healthcheck-ok-cycle-' || v_cycle, null) then
      raise exception 'cycle %: finalize failed', v_cycle;
    end if;

    select status, output_ref, attempt_count, lease_owner, lease_expires_at
      into v_final_status, v_final_output, v_final_attempts, v_final_owner, v_final_expiry
      from nexus.tasks where id = v_id;
    if v_final_status <> 'succeeded'
       or v_final_output <> 'stage0-healthcheck-ok-cycle-' || v_cycle
       or v_final_attempts <> 1
       or v_final_owner is not null or v_final_expiry is not null then
      raise exception 'cycle %: final state invalid', v_cycle;
    end if;

    select count(*) into v_audit_count from nexus.audit_events
     where entity_type = 'task' and entity_id = v_id::text and outcome = 'success'
       and action in ('task.claim', 'task.start', 'task.heartbeat', 'task.finish');
    if v_audit_count <> 4 then
      raise exception 'cycle %: incomplete audit chain (%)', v_cycle, v_audit_count;
    end if;

    if not public.nexus_record_worker_tick(
      'stage0-proof-scheduler', 'stage0-cycle-' || v_cycle, 'succeeded', v_id,
      'stage0-healthcheck-ok-cycle-' || v_cycle) then
      raise exception 'cycle %: worker tick audit failed', v_cycle;
    end if;
  end loop;

  select count(*) into v_tick_count from nexus.audit_events
   where action = 'worker.tick' and entity_id in ('stage0-cycle-1', 'stage0-cycle-2', 'stage0-cycle-3')
     and outcome = 'success';
  if v_tick_count <> 3 then
    raise exception 'expected 3 observed successful cycles, got %', v_tick_count;
  end if;
end
$three_cycles$;

do $lease_expiry_dead_letter$
declare
  v_id uuid;
  v_task nexus.tasks%rowtype;
  v_dup nexus.tasks%rowtype;
begin
  v_id := public.nexus_enqueue_task(
    'system.healthcheck', 'div06-stage0-proof', 'stage0-proof-expired-once', '{}', 50::smallint);
  select * into v_task from public.nexus_claim_task('stage0-stale-worker', 90);
  if not found or v_task.id <> v_id then raise exception 'expired-once task not claimed'; end if;
  if not public.nexus_start_task(v_id, 'stage0-stale-worker', v_task.fencing_token, 90) then
    raise exception 'expired-once task did not start';
  end if;

  update nexus.tasks set lease_expires_at = clock_timestamp() - interval '1 second' where id = v_id;
  if public.nexus_finish_task(v_id, 'stage0-stale-worker', v_task.fencing_token, true, 'stale-must-not-win', null) then
    raise exception 'expired lease finalized by stale worker';
  end if;

  select * into v_dup from public.nexus_claim_task('stage0-recovery-worker', 90);
  if found then raise exception 'dead-lettered task was claimed again'; end if;
  if (select status from nexus.tasks where id = v_id) <> 'dead_letter' then
    raise exception 'max_attempts=1 expired lease was not dead-lettered';
  end if;
  if (select count(*) from nexus.audit_events
       where entity_id = v_id::text and action = 'task.lease_expired') <> 1 then
    raise exception 'lease expiry was not audited';
  end if;
end
$lease_expiry_dead_letter$;

do $lease_recovery_and_fencing$
declare
  v_id uuid;
  v_first nexus.tasks%rowtype;
  v_second nexus.tasks%rowtype;
begin
  -- max_attempts=2 is inserted directly to exercise retry recovery deterministically;
  -- nexus_enqueue_task intentionally caps system.healthcheck at one attempt.
  insert into nexus.tasks(task_type, requested_by, autonomy_stage, idempotency_key, max_attempts, priority)
  values('system.healthcheck', 'div06-stage0-proof', 'observe', 'stage0-proof-lease-recovery', 2, 50)
  returning id into v_id;

  select * into v_first from public.nexus_claim_task('stage0-worker-a', 90);
  if not found or v_first.id <> v_id then raise exception 'recovery task not claimed'; end if;
  if not public.nexus_start_task(v_id, 'stage0-worker-a', v_first.fencing_token, 90) then
    raise exception 'recovery task did not start';
  end if;
  update nexus.tasks set lease_expires_at = clock_timestamp() - interval '1 second' where id = v_id;

  -- Claim recovers the abandoned lease into queued with backoff and audits it.
  perform public.nexus_claim_task('stage0-worker-b', 90);
  if (select status from nexus.tasks where id = v_id) <> 'queued' then
    raise exception 'expired lease was not requeued';
  end if;
  update nexus.tasks set available_at = clock_timestamp() where id = v_id;

  select * into v_second from public.nexus_claim_task('stage0-worker-b', 90);
  if not found or v_second.id <> v_id or v_second.fencing_token <= v_first.fencing_token
     or v_second.attempt_count <> 2 then
    raise exception 'expired lease not reclaimed with higher fencing token';
  end if;

  if public.nexus_start_task(v_id, 'stage0-worker-a', v_first.fencing_token, 90)
     or public.nexus_heartbeat_task(v_id, 'stage0-worker-a', v_first.fencing_token, 90)
     or public.nexus_finish_task(v_id, 'stage0-worker-a', v_first.fencing_token, true, 'stale-must-not-win', null) then
    raise exception 'stale fencing token was accepted after reclaim';
  end if;
  if (select count(*) from nexus.audit_events
       where entity_id = v_id::text and action in ('task.start.denied', 'task.heartbeat.denied', 'task.finish.denied')) < 2 then
    raise exception 'stale fencing denials were not audited';
  end if;

  if not public.nexus_start_task(v_id, 'stage0-worker-b', v_second.fencing_token, 90)
     or not public.nexus_heartbeat_task(v_id, 'stage0-worker-b', v_second.fencing_token, 90)
     or not public.nexus_finish_task(v_id, 'stage0-worker-b', v_second.fencing_token, true, 'recovered-healthcheck-ok', null) then
    raise exception 'current worker could not finalize recovered task';
  end if;
  if (select status from nexus.tasks where id = v_id) <> 'succeeded' then
    raise exception 'recovered task did not succeed';
  end if;
end
$lease_recovery_and_fencing$;

do $kill_switch_and_pause$
declare
  v_deny_id uuid;
  v_race_id uuid;
  v_task nexus.tasks%rowtype;
begin
  v_deny_id := public.nexus_enqueue_task(
    'system.healthcheck', 'div06-stage0-proof', 'stage0-proof-kill-deny', '{}', 50::smallint);

  perform public.nexus_set_runtime_controls(
    false, false, true, 0::smallint, 1::smallint, 0::numeric,
    'div06-stage0-proof', 'kill switch deny');
  select * into v_task from public.nexus_claim_task('stage0-kill-worker', 90);
  if found then raise exception 'kill switch allowed claim'; end if;
  if (select status from nexus.tasks where id = v_deny_id) <> 'queued' then
    raise exception 'kill switch mutated queued task';
  end if;

  perform public.nexus_set_runtime_controls(
    false, true, false, 0::smallint, 1::smallint, 0::numeric,
    'div06-stage0-proof', 'worker pause deny');
  select * into v_task from public.nexus_claim_task('stage0-kill-worker', 90);
  if found then raise exception 'pause allowed claim'; end if;

  -- Claim under open controls, then flip kill switch before start (race).
  perform public.nexus_set_runtime_controls(
    true, false, false, 0::smallint, 1::smallint, 0::numeric,
    'div06-stage0-proof', 'prepare start race');
  v_race_id := public.nexus_enqueue_task(
    'system.healthcheck', 'div06-stage0-proof', 'stage0-proof-start-race', '{}', 60::smallint);
  select * into v_task from public.nexus_claim_task('stage0-race-worker', 90);
  if not found or v_task.id <> v_race_id then raise exception 'start-race task not claimed'; end if;

  perform public.nexus_set_runtime_controls(
    false, false, true, 0::smallint, 1::smallint, 0::numeric,
    'div06-stage0-proof', 'kill switch during claim/start race');
  if public.nexus_start_task(v_race_id, 'stage0-race-worker', v_task.fencing_token, 90) then
    raise exception 'kill switch did not deny start after claim';
  end if;
  if (select count(*) from nexus.audit_events
       where entity_id = v_race_id::text and action = 'task.start.denied' and outcome = 'denied') <> 1 then
    raise exception 'start denial was not audited';
  end if;

  -- Restore Stage 0 and prove the queued/claimed work resumes safely.
  perform public.nexus_set_runtime_controls(
    true, false, false, 0::smallint, 1::smallint, 0::numeric,
    'div06-stage0-proof', 'restore Stage 0 after kill-switch test');
  if not public.nexus_start_task(v_race_id, 'stage0-race-worker', v_task.fencing_token, 90)
     or not public.nexus_heartbeat_task(v_race_id, 'stage0-race-worker', v_task.fencing_token, 90)
     or not public.nexus_finish_task(v_race_id, 'stage0-race-worker', v_task.fencing_token, true, 'resumed-after-kill-switch', null) then
    raise exception 'task did not resume after kill switch lifted';
  end if;

  -- Deny a non-healthcheck task at Stage 0 (admission allowlist).
  insert into nexus.tasks(task_type, requested_by, autonomy_stage, idempotency_key, priority)
  values('knowledge.ingest', 'div06-stage0-proof', 'propose', 'stage0-proof-wrong-type', 100);
  select * into v_task from public.nexus_claim_task('stage0-race-worker', 90);
  if found then
    if v_task.task_type <> 'system.healthcheck' then
      raise exception 'Stage 0 claimed a non-healthcheck task';
    end if;
    if not public.nexus_start_task(v_task.id, 'stage0-race-worker', v_task.fencing_token, 90)
       or not public.nexus_finish_task(v_task.id, 'stage0-race-worker', v_task.fencing_token,
            true, 'stage0-healthcheck-ok-after-kill-test', null) then
      raise exception 'could not finalize healthcheck after kill-switch test';
    end if;
  end if;
  if (select status from nexus.tasks where idempotency_key = 'stage0-proof-wrong-type') <> 'queued' then
    raise exception 'Stage 0 admitted a non-healthcheck task';
  end if;
end
$kill_switch_and_pause$;

do $restart_crash_fixture$
declare v_id uuid; v_task nexus.tasks%rowtype;
begin
  -- Intentionally leave one running lease with a stale fencing token in the
  -- database when this session ends. The separate restart-recovery script runs
  -- in a NEW database connection (optionally after a real PostgreSQL restart)
  -- to prove durable recovery with no duplicated work.
  insert into nexus.tasks(task_type, requested_by, autonomy_stage, idempotency_key, max_attempts, priority)
  values('system.healthcheck', 'div06-stage0-proof', 'observe', 'stage0-proof-restart-recovery', 2, 40)
  returning id into v_id;

  select * into v_task from public.nexus_claim_task('stage0-crashed-worker', 90);
  if not found or v_task.id <> v_id then raise exception 'restart fixture not claimed'; end if;
  if not public.nexus_start_task(v_id, 'stage0-crashed-worker', v_task.fencing_token, 90) then
    raise exception 'restart fixture did not start';
  end if;
  update nexus.tasks set lease_expires_at = clock_timestamp() - interval '1 second' where id = v_id;
end
$restart_crash_fixture$;
