-- DISPOSABLE STAGE 0 RESTART RECOVERY PROOF — Divisi 06 / Issue #243.
-- Never apply to production. Must run in a NEW database session after
-- 20261223_stage0_healthcheck_proof.sql (optionally after a real PostgreSQL
-- restart), proving that task state, fencing tokens and audit events survive.

do $restart_recovery$
declare
  v_id uuid;
  v_task nexus.tasks%rowtype;
  v_deadline_ok boolean;
begin
  select id, fencing_token into v_id, v_task.fencing_token
    from nexus.tasks where idempotency_key = 'stage0-proof-restart-recovery';
  if v_id is null then raise exception 'crashed task not found after restart'; end if;
  if (select count(*) from nexus.audit_events where entity_id = v_id::text and action = 'task.start') <> 1 then
    raise exception 'pre-restart audit evidence was lost';
  end if;

  -- First recovery claim sees the expired lease, requeues it with backoff and audits it.
  perform public.nexus_claim_task('stage0-restart-worker', 90);
  if (select status from nexus.tasks where id = v_id) <> 'queued' then
    raise exception 'expired lease was not recovered after restart';
  end if;
  update nexus.tasks set available_at = clock_timestamp() where id = v_id;

  select * into v_task from public.nexus_claim_task('stage0-restart-worker', 90);
  if not found or v_task.id <> v_id or v_task.fencing_token <= 1 or v_task.attempt_count <> 2 then
    raise exception 'restart recovery did not issue a higher fencing token';
  end if;

  -- The crashed worker (old fencing token, old lease) cannot finalize or heartbeat.
  if public.nexus_heartbeat_task(v_id, 'stage0-crashed-worker', 1, 90)
     or public.nexus_finish_task(v_id, 'stage0-crashed-worker', 1, true, 'crashed-worker-must-not-win', null) then
    raise exception 'crashed worker write accepted after restart';
  end if;

  if not public.nexus_start_task(v_id, 'stage0-restart-worker', v_task.fencing_token, 90)
     or not public.nexus_heartbeat_task(v_id, 'stage0-restart-worker', v_task.fencing_token, 90)
     or not public.nexus_finish_task(v_id, 'stage0-restart-worker', v_task.fencing_token, true,
          'stage0-restart-recovery-ok', null) then
    raise exception 'restart-recovered task could not finalize';
  end if;

  select status = 'succeeded' into v_deadline_ok from nexus.tasks where id = v_id;
  if not v_deadline_ok then raise exception 'restart-recovered task is not succeeded'; end if;

  -- Final Stage 0 assertions: exactly 4 completed healthcheck cycles
  -- (3 normal + 1 restart-recovered), no other task type succeeded, Rp0 intact.
  if (select count(*) from nexus.tasks
       where requested_by = 'div06-stage0-proof' and task_type = 'system.healthcheck'
         and status = 'succeeded'
         and output_ref in ('stage0-healthcheck-ok-cycle-1', 'stage0-healthcheck-ok-cycle-2',
                            'stage0-healthcheck-ok-cycle-3', 'stage0-restart-recovery-ok')) <> 4 then
    raise exception 'expected 3 completed cycles plus 1 restart-recovered cycle';
  end if;
  if exists (select 1 from nexus.tasks where requested_by = 'div06-stage0-proof'
              and task_type <> 'system.healthcheck' and status = 'succeeded') then
    raise exception 'Stage 0 executed a non-healthcheck task';
  end if;
  if (select daily_budget_usd from nexus.runtime_controls where id = true) is distinct from 0::numeric then
    raise exception 'Stage 0 budget is not Rp0';
  end if;
  if (select autonomy_stage from nexus.runtime_controls where id = true) <> 0 then
    raise exception 'Stage 0 autonomy stage changed';
  end if;

  -- Restore fail-closed controls so the disposable DB is left safe.
  perform public.nexus_set_runtime_controls(
    false, true, true, 0::smallint, 1::smallint, 0::numeric,
    'div06-stage0-proof', 'restore fail-closed state after proof');
end
$restart_recovery$;
