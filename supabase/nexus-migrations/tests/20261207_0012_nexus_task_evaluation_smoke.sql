-- Disposable PostgreSQL smoke test for the additive evaluation layer.
-- Verifies worker fencing, verdict constraints, owner scoping and least privilege.
begin;

do $privileges$
declare v_ok boolean := false;
begin
  set local role anon;
  begin
    perform public.nexus_task_evaluations('owner-A', '00000000-0000-4000-8000-000000000301');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'anon must not read evaluations'; end if;

  v_ok := false;
  set local role authenticated;
  begin
    perform public.nexus_evaluation_report_by_correlation('owner-A', 'eval-smoke');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'authenticated must not read evaluation reports'; end if;
end;
$privileges$;

insert into nexus.tasks
  (id, task_type, requested_by, status, idempotency_key, lease_owner, lease_expires_at,
   fencing_token, input_ref)
values
  ('00000000-0000-4000-8000-000000000301', 'division.observe', 'owner-A', 'running',
   'eval-smoke-a-1', 'worker-eval', clock_timestamp() + interval '10 minutes', 7,
   '{"correlation_id":"eval-smoke","division_code":"01"}'),
  ('00000000-0000-4000-8000-000000000302', 'division.observe', 'owner-B', 'running',
   'eval-smoke-b-1', 'worker-eval-b', clock_timestamp() + interval '10 minutes', 3,
   '{"correlation_id":"eval-smoke","division_code":"02"}')
on conflict (id) do nothing;

insert into nexus.task_results (task_id, division_code, status, summary, result)
values
  ('00000000-0000-4000-8000-000000000301', '01', 'EXECUTED_PROPOSAL', 'verified observation',
   '{"findings":1,"blockers":[],"evidence":[]}'::jsonb),
  ('00000000-0000-4000-8000-000000000302', '02', 'INSUFFICIENT_DATA', 'missing context',
   '{"findings":[],"blockers":["NO_DATA"],"evidence":[]}'::jsonb)
on conflict (task_id) do nothing;

do $record$
declare v_ok boolean; v_list jsonb; v_other jsonb; v_report jsonb;
begin
  set local role service_role;
  v_ok := public.nexus_record_task_evaluation(
    '00000000-0000-4000-8000-000000000301', 'worker-eval', 7,
    'division-worker-v1', 'division-execution-v1',
    '{"observation_coverage":0.125,"evidence_coverage":0,"blocker_free":1}'::jsonb,
    'pass', 'eval-smoke|00000000-0000-4000-8000-000000000301');
  v_list := public.nexus_task_evaluations('owner-A', '00000000-0000-4000-8000-000000000301');
  v_other := public.nexus_task_evaluations('owner-B', '00000000-0000-4000-8000-000000000301');
  v_report := public.nexus_evaluation_report_by_correlation('owner-A', 'eval-smoke');
  reset role;

  if v_ok is distinct from true then raise exception 'evaluation was not recorded'; end if;
  if jsonb_array_length(v_list) <> 1
     or (v_list->0->>'verdict') <> 'pass'
     or (v_list->0->>'evaluator') <> 'division-worker-v1'
     or (v_list->0->'score'->>'blocker_free') <> '1' then
    raise exception 'owner-scoped evaluation read is incorrect';
  end if;
  if jsonb_array_length(v_other) <> 0 then
    raise exception 'cross-owner evaluation read leaked data';
  end if;
  if jsonb_array_length(v_report->'evaluations') <> 1
     or v_report->>'scope' <> 'OWNER_ONLY'
     or (v_report->'evaluations'->0->>'task_id') <> '00000000-0000-4000-8000-000000000301' then
    raise exception 'owner-scoped correlation report is incorrect';
  end if;
end;
$record$;

do $reject$
declare v_rejected boolean := false; v_fenced boolean := true;
begin
  set local role service_role;
  begin
    perform public.nexus_record_task_evaluation(
      '00000000-0000-4000-8000-000000000302', 'worker-eval-b', 3,
      'division-worker-v1', 'division-execution-v1', '{}'::jsonb, 'pass', 'bad-verdict');
  exception when sqlstate '23514' then v_rejected := true;
  end;
  if not v_rejected then raise exception 'verdict must match persisted result status'; end if;

  v_rejected := false;
  begin
    perform public.nexus_record_task_evaluation(
      '00000000-0000-4000-8000-000000000301', 'worker-eval', 7,
      'self-promoted-reviewer', 'division-execution-v1', '{}'::jsonb, 'pass', 'bad-evaluator');
  exception when sqlstate '22023' then v_rejected := true;
  end;
  if not v_rejected then raise exception 'unapproved evaluator must be rejected'; end if;

  v_fenced := public.nexus_record_task_evaluation(
    '00000000-0000-4000-8000-000000000301', 'worker-eval', 8,
    'division-worker-v1', 'division-execution-v1', '{}'::jsonb, 'pass', 'wrong-fence');
  reset role;
  if v_fenced is distinct from false then raise exception 'stale fencing token must not record evaluation'; end if;
end;
$reject$;

commit;
